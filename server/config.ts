export type AppConfig = {
  supabaseUrl: string;
  publishableKey: string;
  secretKey: string;
  origin: string;
  port: number;
  host: string;
  trustProxyHops: number;
  previewPassword: string;
  stripeSecretKey: string;
  stripeWebhookSecret: string;
  stripeConnectWebhookSecret: string;
  adminEmails: string[];
  emailApiKey: string;
  emailFrom: string;
  /**
   * Postage labels through Sendcloud. Off until both keys are set. `testLabels` makes every label
   * with Sendcloud's free test carrier while buyers still see real prices: on whenever Stripe is in test mode.
   * `vatBps` is added to Sendcloud's prices (which exclude VAT) because Relofted cannot reclaim VAT.
   */
  sendcloud: {
    publicKey: string;
    secretKey: string;
    webhookSecret: string;
    testLabels: boolean;
    vatBps: number;
  } | null;
  /** Trading disclosures shown in the site footer: name, and once set, company number and registered office. */
  company: { name: string; number: string; office: string };
};

export function readConfig(env: NodeJS.ProcessEnv): AppConfig {
  const onRender = env.RENDER === 'true';
  const previewPassword = env.PREVIEW_ACCESS_PASSWORD || '';
  // A hosted site is private unless it is deliberately opened: a missing password never opens it.
  const sitePublic = env.SITE_PUBLIC?.trim() || 'false';
  if (!['true', 'false'].includes(sitePublic)) throw new Error('SITE_PUBLIC must be true or false.');
  if (sitePublic === 'true' && previewPassword)
    throw new Error(
      'The site cannot be both public and behind a password: remove PREVIEW_ACCESS_PASSWORD or SITE_PUBLIC.',
    );
  if (onRender && sitePublic !== 'true' && previewPassword.length < 24)
    throw new Error(
      'Set PREVIEW_ACCESS_PASSWORD to at least 24 characters for a private site, or SITE_PUBLIC=true to open the site to everyone.',
    );
  const supabaseUrl = env.SUPABASE_URL?.trim() || '';
  const publishableKey = env.SUPABASE_PUBLISHABLE_KEY?.trim() || '';
  // The server-only key that bypasses row-level security: payments, support, account deletion, emails and photo
  // storage all use it. SUPABASE_STORAGE_SECRET is its earlier name and is still accepted.
  const secretKey = (env.SUPABASE_SECRET_KEY || env.SUPABASE_STORAGE_SECRET)?.trim() || '';
  if (secretKey && (!supabaseUrl || !/^sb_secret_[A-Za-z0-9_-]+$/.test(secretKey))) {
    throw new Error('SUPABASE_SECRET_KEY requires a configured project and an sb_secret_ key. Keep it server-only.');
  }
  if (Boolean(supabaseUrl) !== Boolean(publishableKey)) {
    throw new Error('Set both SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY in .env.');
  }
  if (onRender && !supabaseUrl) {
    throw new Error('Render requires SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY before deployment.');
  }
  if (supabaseUrl && !/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(supabaseUrl)) {
    throw new Error('SUPABASE_URL must be your hosted Supabase project HTTPS URL.');
  }
  // Only modern public keys are accepted: this value is sent to the browser.
  if (publishableKey && !/^sb_publishable_[A-Za-z0-9_-]+$/.test(publishableKey)) {
    throw new Error('Use the sb_publishable_ key, never a secret or service_role key.');
  }
  const port = Number(env.PORT || (onRender ? 10000 : 3000));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT.');
  const originValue = env.APP_ORIGIN?.trim() || (onRender ? env.RENDER_EXTERNAL_URL : '') || `http://localhost:${port}`;
  const url = new URL(originValue);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('APP_ORIGIN must be an HTTP(S) origin without a path, query, or credentials.');
  }
  if (onRender && (url.protocol !== 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new Error('Render requires a public HTTPS APP_ORIGIN or RENDER_EXTERNAL_URL.');
  }
  const host = onRender ? '0.0.0.0' : '127.0.0.1';
  // Render puts three proxies in front of a service (measured on the test site with `npm run test:proxy:live`).
  const trustProxyHops = Number(env.TRUST_PROXY_HOPS || (onRender ? 3 : 0));
  if (!Number.isInteger(trustProxyHops) || trustProxyHops < 0 || trustProxyHops > 5) {
    throw new Error('TRUST_PROXY_HOPS must be an integer from 0 to 5.');
  }
  const stripeSecretKey = env.STRIPE_SECRET_KEY?.trim() || '';
  const stripeWebhookSecret = env.STRIPE_WEBHOOK_SECRET?.trim() || '';
  if (Boolean(stripeSecretKey) !== Boolean(stripeWebhookSecret))
    throw new Error('Set both STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET, or neither.');
  // Stripe signs connected-account events (seller payout status) with a second destination's secret.
  const stripeConnectWebhookSecret = env.STRIPE_CONNECT_WEBHOOK_SECRET?.trim() || '';
  if (stripeConnectWebhookSecret && (!stripeSecretKey || !/^whsec_[A-Za-z0-9]+$/.test(stripeConnectWebhookSecret)))
    throw new Error(
      'STRIPE_CONNECT_WEBHOOK_SECRET must be a whsec_ signing secret and requires the other Stripe settings.',
    );
  if (stripeSecretKey) {
    if (!/^(sk|rk)_(test|live)_[A-Za-z0-9]+$/.test(stripeSecretKey))
      throw new Error('STRIPE_SECRET_KEY must be a Stripe secret or restricted key. Keep it server-only.');
    if (!/^whsec_[A-Za-z0-9]+$/.test(stripeWebhookSecret))
      throw new Error('STRIPE_WEBHOOK_SECRET must be the whsec_ signing secret of the webhook endpoint.');
    // Orders are confirmed and settled with the server-only database key.
    if (!secretKey) throw new Error('Payments require SUPABASE_SECRET_KEY (the server-only sb_secret_ key).');
    // Real money needs a deliberate second switch, so a pasted live key cannot take payments by accident.
    if (/^(sk|rk)_live_/.test(stripeSecretKey) && env.ALLOW_LIVE_PAYMENTS !== 'true')
      throw new Error('Live Stripe keys require ALLOW_LIVE_PAYMENTS=true. Use test keys until the launch checks pass.');
  }
  // Accounts allowed to use the support screen. Compared case-insensitively against confirmed sign-in emails.
  const adminEmails = (env.ADMIN_EMAILS || '')
    .split(',')
    .map(value => value.trim().toLowerCase())
    .filter(Boolean);
  if (adminEmails.some(value => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)))
    throw new Error('ADMIN_EMAILS must be a comma-separated list of email addresses.');
  if (adminEmails.length && !secretKey)
    throw new Error('ADMIN_EMAILS requires SUPABASE_SECRET_KEY (the server-only sb_secret_ key).');
  // Transactional email. Both are set once the sending domain is verified with the email provider.
  const emailApiKey = env.EMAIL_API_KEY?.trim() || '';
  const emailFrom = env.EMAIL_FROM?.trim() || '';
  if (Boolean(emailApiKey) !== Boolean(emailFrom))
    throw new Error('Set both EMAIL_API_KEY and EMAIL_FROM, or neither.');
  if (emailFrom && !/^[^<>]*<[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+>$|^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(emailFrom))
    throw new Error('EMAIL_FROM must look like "Relofted <orders@example.co.uk>".');
  if (emailApiKey && !secretKey)
    throw new Error('Email requires SUPABASE_SECRET_KEY (the server-only sb_secret_ key).');
  const sendcloudPublic = env.SENDCLOUD_PUBLIC_KEY?.trim() || '';
  const sendcloudSecret = env.SENDCLOUD_SECRET_KEY?.trim() || '';
  const sendcloudWebhook = env.SENDCLOUD_WEBHOOK_SECRET?.trim() || '';
  if (Boolean(sendcloudPublic) !== Boolean(sendcloudSecret))
    throw new Error('Set both SENDCLOUD_PUBLIC_KEY and SENDCLOUD_SECRET_KEY, or neither.');
  if (sendcloudPublic && (!secretKey || !stripeSecretKey))
    throw new Error('Postage labels require payments and SUPABASE_SECRET_KEY.');
  if (sendcloudPublic && sendcloudWebhook.length < 16)
    throw new Error('Set SENDCLOUD_WEBHOOK_SECRET (at least 16 characters) to the webhook key entered in Sendcloud.');
  // A buyer who pays real money for postage must get a real label: never a test label on live payments.
  const realLabels = env.SENDCLOUD_REAL_LABELS === 'true';
  if (sendcloudPublic && /^(sk|rk)_live_/.test(stripeSecretKey) && !realLabels)
    throw new Error(
      'With live payments, set SENDCLOUD_REAL_LABELS=true or remove the Sendcloud keys: a test label cannot carry a real parcel.',
    );
  const vatBps = Number(env.SENDCLOUD_PRICE_VAT_BPS ?? 2000);
  if (!Number.isInteger(vatBps) || vatBps < 0 || vatBps > 5000)
    throw new Error('SENDCLOUD_PRICE_VAT_BPS must be a whole number of basis points from 0 to 5000.');
  const sendcloud = sendcloudPublic
    ? {
        publicKey: sendcloudPublic,
        secretKey: sendcloudSecret,
        webhookSecret: sendcloudWebhook,
        // Real labels only with live payments and an explicit switch, never from the preview.
        testLabels: !(/^(sk|rk)_live_/.test(stripeSecretKey) && realLabels),
        vatBps,
      }
    : null;
  return {
    supabaseUrl,
    publishableKey,
    secretKey,
    origin: url.origin,
    port,
    host,
    trustProxyHops,
    previewPassword,
    stripeSecretKey,
    stripeWebhookSecret,
    stripeConnectWebhookSecret,
    adminEmails,
    emailApiKey,
    emailFrom,
    sendcloud,
    company: {
      name: env.COMPANY_NAME?.trim() || 'Relofted Ltd',
      number: env.COMPANY_NUMBER?.trim() || '',
      office: env.REGISTERED_OFFICE?.trim() || '',
    },
  };
}
