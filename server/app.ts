import express, { type ErrorRequestHandler, type Request } from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { categories, conditions, listingColumns, listingInput, maxPhotoBytes } from '../shared/listings.js';
import { parcelForCategory } from '../shared/parcels.js';
import { normalisePhoto } from './images.js';
import type { AppConfig } from './config.js';
import { socialRoutes } from './social.js';
import { HttpError } from './errors.js';
import { listingSaveError } from './listing-errors.js';
import { reportError } from './error-monitor.js';
import { oneAtATime } from './one-at-a-time.js';
import { forwardedCount } from './proxy-check.js';
import { requestsPerMinute } from './request-limit.js';
import { orderRoutes, paymentWebhook, settleOrders } from './orders.js';
import { sellerLabelRoutes } from './seller-label.js';
import { stripePayments, type Payments } from './payments.js';
import { sendcloudClient, type Sendcloud } from './sendcloud.js';
import { adminRoutes } from './admin.js';
import { searchFilters } from './search.js';
import { accountRoutes } from './account.js';
import { shippingRoutes } from './shipping.js';
import { resendSender, sendPendingEmails, type EmailSender } from './email.js';
import { runRetention } from './retention.js';
import { complianceRoutes, requireGenuine, requirePrivateSeller, withoutDeclaration } from './compliance.js';
import { timingSafeEqual, createHash } from 'node:crypto';

export type ClientFactory = (token?: string) => SupabaseClient;
/** Work the server repeats on a timer. Each is safe to run at any time and more than once. */
export type BackgroundJobs = {
  settleOrders?: () => Promise<Record<string, number>>;
  sendEmails?: () => Promise<{ sent: number; dropped: number; failed: number }>;
  cleanUp?: () => Promise<Record<string, number>>;
};
export function createApp(
  config: AppConfig,
  clientOverride?: ClientFactory,
  storageOverride?: SupabaseClient,
  paymentsOverride?: Payments,
  emailOverride?: EmailSender,
  sendcloudOverride?: Partial<Sendcloud>,
) {
  const app = express();
  const jobs: BackgroundJobs = {};
  app.disable('x-powered-by');
  // Trust only the configured number of hops, never arbitrary forwarded headers.
  app.set('trust proxy', config.trustProxyHops);
  // Render's health probe is public; all application content requires preview access.
  if (config.previewPassword)
    app.use((req, res, next) => {
      res.set('X-Robots-Tag', 'noindex, nofollow');
      if (req.path === '/api/health' && req.method === 'GET') {
        res.json({ status: 'ok' });
        return;
      }
      // The payment provider cannot supply the preview password; its requests are verified by signature instead.
      if (req.path === '/api/stripe/webhook' && req.method === 'POST') {
        next();
        return;
      }
      // A separate header/cookie is needed for API calls, whose Authorization header carries the Supabase JWT.
      const supplied = req.headers.cookie
        ?.split(';')
        .map(value => value.trim())
        .find(value => value.startsWith('relofted_preview='))
        ?.slice('relofted_preview='.length);
      const expected = createHash('sha256').update(config.previewPassword).digest('hex');
      if (
        supplied &&
        /^[a-f0-9]{64}$/.test(supplied) &&
        timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))
      ) {
        next();
        return;
      }
      const authorization = req.get('authorization') || '';
      const basic = authorization.startsWith('Basic ') ? Buffer.from(authorization.slice(6), 'base64').toString() : '';
      const valid = timingSafeEqual(
        createHash('sha256').update(basic).digest(),
        createHash('sha256').update(`preview:${config.previewPassword}`).digest(),
      );
      if (valid) {
        res.cookie('relofted_preview', expected, {
          httpOnly: true,
          secure: config.origin.startsWith('https:'),
          sameSite: 'lax',
          maxAge: 8 * 60 * 60 * 1000,
          path: '/',
        });
        next();
        return;
      }
      res.set('Cache-Control', 'no-store');
      res.set('WWW-Authenticate', 'Basic realm="Relofted private preview", charset="UTF-8"');
      res
        .status(401)
        .send('Private development preview. Enter the preview access details supplied by the project owner.');
    });
  app.use(
    helmet({
      // Vite development uses inline scripts. Production has a stricter policy below.
      contentSecurityPolicy: false,
      // No other website may show Relofted inside a frame (matches frame-ancestors in the policy).
      frameguard: { action: 'deny' },
      strictTransportSecurity: config.origin.startsWith('https:'),
    }),
  );
  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  const configured = Boolean(config.supabaseUrl && config.publishableKey);
  const storageAdmin =
    storageOverride ||
    (config.secretKey
      ? createClient(config.supabaseUrl, config.secretKey, {
          auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        })
      : null);
  const payments = storageAdmin
    ? paymentsOverride ||
      (config.stripeSecretKey
        ? stripePayments(config.stripeSecretKey, config.stripeWebhookSecret, config.stripeConnectWebhookSecret)
        : null)
    : null;
  // Before the rate limiter and JSON parser: provider retries must not be throttled, and the signature covers the raw body.
  // Postage prices and labels, when the Sendcloud keys are set.
  const sendcloud = (sendcloudOverride ||
    (config.sendcloud ? sendcloudClient(config.sendcloud) : null)) as Sendcloud | null;
  if (payments && storageAdmin) {
    paymentWebhook(app, storageAdmin, payments);
    // Never two at once: the timer and a support decision can both ask for a run.
    jobs.settleOrders = oneAtATime(() =>
      settleOrders(storageAdmin, payments, sendcloud?.createLabel ? sendcloud : null),
    );
  }
  app.use(
    '/api',
    rateLimit({
      windowMs: 60_000,
      limit: requestsPerMinute,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      skip: req => req.path === '/health' || req.path === '/stripe/webhook',
      message: { error: 'Too many requests. Please try again in a minute.' },
    }),
  );
  app.use('/api', express.json({ limit: '16kb' }));
  app.use('/api', (req, res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      if (req.get('origin') && req.get('origin') !== config.origin) {
        res.status(403).json({ error: 'This request came from an unexpected site.' });
        return;
      }
      const photoUpload =
        req.method === 'POST' &&
        /^\/(listings\/[a-f0-9-]+\/photos|orders\/[a-f0-9-]+\/(issue-photos|return-label))$/i.test(req.path);
      if (!req.is('application/json') && !(photoUpload && req.is('application/octet-stream'))) {
        res.status(415).json({ error: 'Send application/json.' });
        return;
      }
    }
    next();
  });
  const client: ClientFactory =
    clientOverride ||
    (token =>
      createClient(config.supabaseUrl, config.publishableKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        global: token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
      }));

  // Keep the foundation preview usable while the additive migration awaits application.
  let schemaCheck: { until: number; ready: Promise<boolean> } | undefined;
  async function detailsReady() {
    if (!configured) return false;
    if (!schemaCheck || schemaCheck.until < Date.now()) {
      schemaCheck = {
        until: Date.now() + 10_000,
        ready: (async () => {
          const { error } = await client()
            .from('listings')
            .select('handedness,shaft_flex,loft,listing_photos(id)')
            .limit(0);
          return !error;
        })(),
      };
    }
    return schemaCheck.ready;
  }
  // Parcel sizes arrive with migration 20261127100000; until then listings save without one.
  let parcelCheck: { until: number; ready: Promise<boolean> } | undefined;
  async function parcelReady() {
    if (!configured) return false;
    if (!parcelCheck || parcelCheck.until < Date.now()) {
      parcelCheck = {
        until: Date.now() + 10_000,
        ready: (async () => !(await client().from('listings').select('parcel_size').limit(0)).error)(),
      };
    }
    return parcelCheck.ready;
  }
  // The time a seller confirmed an item is genuine arrives with migration 20261225110000. Until then
  // the confirmation is still required, but there is nowhere to keep its time.
  let genuineCheck: { until: number; ready: Promise<boolean> } | undefined;
  async function genuineReady() {
    if (!configured) return false;
    if (!genuineCheck || genuineCheck.until < Date.now()) {
      genuineCheck = {
        until: Date.now() + 10_000,
        ready: (async () => !(await client().from('listings').select('genuine_confirmed_at').limit(0)).error)(),
      };
    }
    return genuineCheck.ready;
  }
  const basicColumns =
    'id,seller_id,name,brand,category,condition,price_pence,location,description,status,created_at,updated_at';
  async function columns() {
    if (!(await detailsReady())) return basicColumns;
    return (await parcelReady()) ? listingColumns : listingColumns.replace(',parcel_size', '');
  }
  async function compatibleInput(body: unknown) {
    const { parcel_size, ...parsed } = listingInput.parse(body);
    const input = (await parcelReady())
      ? { ...parsed, parcel_size: parcel_size ?? parcelForCategory(parsed.category) }
      : parsed;
    if (await detailsReady()) return input;
    const { handedness, shaft_flex, loft, ...basic } = input;
    if (handedness !== null || shaft_flex !== null || loft !== null)
      throw new HttpError(503, 'Golf details are awaiting setup. Please try again after the database update.');
    return basic;
  }
  // Buyer fee settings for showing fee-inclusive prices. Null until payments and the settings function exist.
  let pricing: { until: number; value: Promise<Record<string, unknown> | null> } | undefined;
  function buyerPricing() {
    if (!payments || !storageAdmin) return null;
    if (!pricing || pricing.until < Date.now()) {
      pricing = {
        until: Date.now() + 60_000,
        value: (async () => {
          const { data, error } = await storageAdmin.rpc('marketplace_settings');
          if (error || !data) return null;
          const s = data as Record<string, unknown>;
          return {
            checkoutOpen: s.checkout_enabled,
            feeFixedPence: s.fee_fixed_pence,
            feeBps: s.fee_bps,
            // Arrives with a later migration; no minimum until then.
            feeMinPence: s.fee_min_pence ?? 0,
            deliveryPence: s.delivery_pence,
            holdHours: s.hold_hours,
          };
        })(),
      };
    }
    return pricing.value;
  }
  app.get('/api/config', async (_req, res) => {
    const listingDetailsEnabled = await detailsReady();
    res.json({
      configured,
      supabaseUrl: config.supabaseUrl,
      publishableKey: config.publishableKey,
      listingDetailsEnabled,
      photosEnabled: Boolean(storageAdmin) && listingDetailsEnabled,
      paymentsEnabled: Boolean(payments),
      // False only with live payment keys: the real site, which shows no preview notices or example listings.
      testMode: !/^(sk|rk)_live_/.test(config.stripeSecretKey),
      company: config.company,
      pricing: await buyerPricing(),
    });
  });
  app.get('/api/health', (_req, res) => res.json({ status: 'ok', configured }));
  // For checking TRUST_PROXY_HOPS against the proxies really in front of the site. Says nothing about the visitor.
  app.get('/api/health/proxy', (req, res) =>
    res.json({ trusted: config.trustProxyHops, forwarded: forwardedCount(req.headers['x-forwarded-for']) }),
  );
  app.use('/api', (_req, res, next) => {
    if (!configured) {
      res
        .status(503)
        .json({ error: 'Accounts and saved listings are not connected yet. See the README to connect the database.' });
      return;
    }
    next();
  });

  async function authenticated(req: Request) {
    const match = /^Bearer (\S+)$/.exec(req.get('authorization') || '');
    if (!match) throw new HttpError(401, 'Please sign in to continue.');
    const db = client(match[1]);
    const { data, error } = await db.auth.getUser(match[1]);
    if (error || !data.user) throw new HttpError(401, 'Your session has expired. Please sign in again.');
    if (!data.user.email_confirmed_at) throw new HttpError(403, 'Confirm your email before managing listings.');
    return { db, user: data.user };
  }

  const paging = z
    .object({
      page: z.coerce.number().int().min(1).max(10000).default(1),
      q: z.string().trim().max(100).default(''),
      category: z.enum(categories).optional(),
      condition: z.enum(conditions).optional(),
      max_price: z.coerce.number().int().min(1).max(20000).optional(), // whole pounds
    })
    .strict();
  app.get('/api/listings', async (req, res) => {
    const { page, q, category, condition, max_price } = paging.parse(req.query);
    let query = client()
      .from('listings')
      .select(await columns(), { count: 'exact' })
      .eq('status', 'active');
    if (category) query = query.eq('category', category);
    if (condition) query = query.eq('condition', condition);
    if (max_price) query = query.lte('price_pence', max_price * 100);
    for (const filter of searchFilters(q)) query = query.or(filter);
    const { data, error, count } = await query
      .order('created_at', { ascending: false })
      .order('id')
      .range((page - 1) * 24, page * 24 - 1);
    if (error) throw new HttpError(503, 'Listings could not be loaded. Check the database setup or try again.');
    res.json({ listings: data, total: count, page });
  });
  // One listing, for its own page. Visible to anyone while on sale, and to its seller always.
  // `can_buy` is false while the seller has still to finish payout setup (when that rule is on).
  app.get('/api/listings/:id', async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const db = req.get('authorization') ? (await authenticated(req)).db : client();
    const { data, error } = await db
      .from('listings')
      .select(await columns())
      .eq('id', id)
      .maybeSingle();
    if (error) throw new HttpError(503, 'The listing could not be loaded. Please try again.');
    if (!data) throw new HttpError(404, 'This listing is no longer available. It may have been sold or removed.');
    const listing = data as unknown as { seller_id: string };
    let canBuy = true;
    if (payments && storageAdmin) {
      const account = await storageAdmin
        .from('seller_accounts')
        .select('payouts_enabled')
        .eq('seller_id', listing.seller_id)
        .maybeSingle();
      // Only a seller who cannot yet be paid needs the rule looked up, and it is read fresh
      // (not from the cached prices) so that switching it takes effect at once.
      if (!account.data?.payouts_enabled) {
        const settings = await storageAdmin.rpc('marketplace_settings');
        canBuy = !(settings.data as { require_payouts?: boolean } | null)?.require_payouts;
      }
      // A seller close to the HMRC reporting threshold must add tax details before selling more.
      if (canBuy) {
        const tax = await storageAdmin.rpc('tax_details_needed', { p_seller: listing.seller_id });
        if (!tax.error && tax.data === true) canBuy = false;
      }
    }
    res.json({ listing: data, can_buy: canBuy });
  });
  app.get('/api/me/listings', async (req, res) => {
    const { db, user } = await authenticated(req);
    const { page, q, category, condition, max_price } = paging.parse(req.query);
    let query = db
      .from('listings')
      .select(await columns(), { count: 'exact' })
      .eq('seller_id', user.id);
    if (category) query = query.eq('category', category);
    if (condition) query = query.eq('condition', condition);
    if (max_price) query = query.lte('price_pence', max_price * 100);
    for (const filter of searchFilters(q)) query = query.or(filter);
    const { data, error, count } = await query
      .order('created_at', { ascending: false })
      .order('id')
      .range((page - 1) * 24, page * 24 - 1);
    if (error) throw new HttpError(503, 'Your listings could not be loaded. Please try again.');
    res.json({ listings: data, total: count, page });
  });
  app.post('/api/listings', async (req, res) => {
    const { db, user } = await authenticated(req);
    const input = await compatibleInput(withoutDeclaration(req.body));
    const genuineAt = requireGenuine(req.body);
    await requirePrivateSeller(db, user, req.body);
    const { data, error } = await db
      .from('listings')
      .insert({
        ...input,
        seller_id: user.id,
        ...((await genuineReady()) ? { genuine_confirmed_at: genuineAt } : {}),
      })
      .select(await columns())
      .single();
    if (error) throw listingSaveError(error, 'Your listing could not be saved. Please try again.');
    res.status(201).json({ listing: data });
  });
  app.put('/api/listings/:id', async (req, res) => {
    const { db, user } = await authenticated(req);
    const id = z.uuid().parse(req.params.id);
    const input = await compatibleInput(withoutDeclaration(req.body));
    const { data, error } = await db
      .from('listings')
      .update(input)
      .eq('id', id)
      .eq('seller_id', user.id)
      .eq('status', 'active')
      .select(await columns())
      .maybeSingle();
    if (error) throw listingSaveError(error, 'Your listing could not be updated. Please try again.');
    if (!data) throw new HttpError(404, 'This active listing was not found in your account.');
    res.json({ listing: data });
  });
  app.post('/api/listings/:id/archive', async (req, res) => {
    const { db, user } = await authenticated(req);
    const id = z.uuid().parse(req.params.id);
    z.object({}).strict().parse(req.body);
    const { data, error } = await db
      .from('listings')
      .update({ status: 'archived' })
      .eq('id', id)
      .eq('seller_id', user.id)
      .select(await columns())
      .maybeSingle();
    if (error) throw new HttpError(503, 'Your listing could not be archived. Please try again.');
    if (!data) throw new HttpError(404, 'This listing was not found in your account.');
    res.json({ listing: data });
  });

  async function photoOwner(req: Request) {
    const { db, user } = await authenticated(req);
    const id = z.uuid().parse(req.params.id);
    const { data, error } = await db
      .from('listings')
      .select('id')
      .eq('id', id)
      .eq('seller_id', user.id)
      .eq('status', 'active')
      .maybeSingle();
    if (error) throw new HttpError(503, 'Could not check the listing. Please try again.');
    if (!data) throw new HttpError(404, 'This active listing was not found in your account.');
    if (!storageAdmin)
      throw new HttpError(503, 'Photo storage is not connected yet. Your listing details can still be saved.');
    return { id, user };
  }
  async function photoAction(id: string, seller: string, photo: string | null, action: string) {
    const { data, error } = await storageAdmin!.rpc('manage_listing_photo', {
      p_listing: id,
      p_seller: seller,
      p_photo: photo,
      p_action: action,
    });
    if (error) {
      if (error.code === '23514') throw new HttpError(409, 'You can add up to six photos.');
      if (['42501', 'P0002'].includes(error.code))
        throw new HttpError(404, 'This listing or photo is no longer available.');
      throw new HttpError(503, 'The photo could not be saved. Please try again.');
    }
    return data as string;
  }
  const photoLimit = rateLimit({
    windowMs: 60_000,
    limit: 20,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many photo uploads. Please wait a minute.' },
  });
  app.post(
    '/api/listings/:id/photos',
    photoLimit,
    async (req, res, next) => {
      res.locals.owner = await photoOwner(req);
      if (!req.is('application/octet-stream'))
        throw new HttpError(415, 'Send photo bytes as application/octet-stream.');
      next();
    },
    express.raw({ type: 'application/octet-stream', limit: maxPhotoBytes }),
    async (req, res) => {
      const { id, user } = res.locals.owner;
      let bytes: Buffer;
      try {
        bytes = await normalisePhoto(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
      } catch {
        throw new HttpError(400, 'Choose a valid still JPEG, PNG or WebP photo up to 8 MB and 40 megapixels.');
      }
      const photoId = await photoAction(id, user.id, null, 'reserve');
      const path = `${id}/${photoId}.webp`;
      try {
        const { error } = await storageAdmin!.storage
          .from('listing-photos')
          .upload(path, bytes, { contentType: 'image/webp', upsert: false });
        if (error)
          throw new HttpError(503, 'Photo upload failed. Your listing details are saved; try the photo again.');
        await photoAction(id, user.id, photoId, 'complete');
      } catch (error) {
        // A durable pending row remains if compensation fails; the cleanup command retries it.
        try {
          await photoAction(id, user.id, photoId, 'remove');
        } catch {
          /* Pruned after one hour. */
        }
        throw error;
      }
      res.status(201).json({ photo: { id: photoId } });
    },
  );
  for (const action of ['main', 'remove'] as const) {
    app.post(`/api/listings/:id/photos/:photo/${action}`, async (req, res) => {
      const { id, user } = await photoOwner(req);
      const photo = z.uuid().parse(req.params.photo);
      z.object({}).strict().parse(req.body);
      await photoAction(id, user.id, photo, action);
      // Removal becomes invisible immediately; durable cleanup retries storage deletion.
      if (action === 'remove') {
        const path = `${id}/${photo}.webp`;
        const { error } = await storageAdmin!.storage.from('listing-photos').remove([path]);
        if (!error) await storageAdmin!.from('photo_cleanup').delete().eq('path', path);
      }
      res.json({ ok: true });
    });
  }
  app.get('/api/photos/:photo', async (req, res) => {
    const photo = z.uuid().parse(req.params.photo);
    const db = req.get('authorization') ? (await authenticated(req)).db : client();
    const { data, error } = await db
      .from('listing_photos')
      .select('id,listing_id')
      .eq('id', photo)
      .eq('ready', true)
      .maybeSingle();
    if (error) throw new HttpError(503, 'Photos could not be loaded.');
    if (!data) throw new HttpError(404, 'Photo not found.');
    if (!storageAdmin) throw new HttpError(503, 'Photo storage is not connected yet.');
    const result = await storageAdmin.storage.from('listing-photos').download(`${data.listing_id}/${data.id}.webp`);
    if (result.error) throw new HttpError(503, 'Photo could not be loaded. Please try again.');
    res.set('Cache-Control', 'private, max-age=86400');
    res.type('image/webp').send(Buffer.from(await result.data.arrayBuffer()));
  });
  // Public seller reputation. Empty until the reviews migration is applied.
  app.get('/api/sellers/:id/rating', async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const { data, error } = await client()
      .from('reviews')
      .select('rating,comment,created_at')
      .eq('reviewee_id', id)
      .order('created_at', { ascending: false })
      .limit(200);
    if (error || !data) {
      res.json({ count: 0, average: null, recent: [] });
      return;
    }
    const count = data.length;
    res.json({
      count,
      average: count ? Math.round((data.reduce((sum, row) => sum + row.rating, 0) / count) * 10) / 10 : null,
      recent: data.filter(row => row.comment).slice(0, 5),
    });
  });
  socialRoutes(app, authenticated, columns, storageAdmin);
  complianceRoutes(app, authenticated);
  shippingRoutes(app, authenticated);
  if (payments && storageAdmin) orderRoutes(app, authenticated, storageAdmin, payments, config.origin, sendcloud);
  if (storageAdmin && sendcloud?.labelPdf) sellerLabelRoutes(app, authenticated, storageAdmin, sendcloud);
  if (storageAdmin) {
    accountRoutes(app, authenticated, storageAdmin, payments);
    const sender = emailOverride || (config.emailApiKey ? resendSender(config.emailApiKey, config.emailFrom) : null);
    jobs.cleanUp = oneAtATime(() => runRetention(storageAdmin));
    // Never two at once: a slow run that met the next minute's timer would send the same emails twice.
    if (sender) jobs.sendEmails = oneAtATime(() => sendPendingEmails(storageAdmin, sender, config.origin));
  }
  if (storageAdmin && config.adminEmails.length)
    adminRoutes(app, authenticated, storageAdmin, config.adminEmails, jobs.settleOrders);
  app.use('/api', (_req, res) => res.status(404).json({ error: 'API route not found.' }));
  const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof z.ZodError) {
      res.status(400).json({ error: 'Check the submitted fields.', fields: error.flatten() });
      return;
    }
    if (error instanceof HttpError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    if (error.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON.' });
      return;
    }
    if (error.type === 'entity.too.large') {
      res.status(413).json({ error: 'Request is too large.' });
      return;
    }
    // The route as written in the code ("/api/orders/:id"), not the address asked for, which can name a person or item.
    reportError('Request failed', error, { method: _req.method, route: String(_req.route?.path || 'unknown') });
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  };
  app.use(handleError);
  return Object.assign(app, { jobs, publicClient: configured ? () => client() : null });
}
