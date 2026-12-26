import { parcelSizes, type ParcelSize } from '../shared/parcel-sizes.js';

/** A postage service a buyer can choose at checkout. `pence` is the full cost to Relofted, VAT included. */
export type PostageOption = { code: string; carrier: string; name: string; pence: number };

type RawOption = {
  code?: string;
  name?: string;
  carrier?: { code?: string; name?: string };
  product?: { name?: string };
  functionalities?: { first_mile?: string; last_mile?: string } & Record<string, unknown>;
  max_dimensions?: { length?: string | number; unit?: string };
  requirements?: { is_service_point_required?: boolean };
  quotes?: { price?: { total?: { value?: string | number; currency?: string } } }[];
};

/**
 * The services worth offering for a parcel: home delivery the seller can drop off (or have collected),
 * long enough for the box, with a price in pounds; no age checks, timed or cash-on-delivery extras.
 * The cheapest service of each carrier is kept, cheapest first, at most three.
 */
export function choosePostage(options: RawOption[], size: ParcelSize, vatBps: number): PostageOption[] {
  const box = parcelSizes[size];
  const best = new Map<string, PostageOption>();
  for (const option of options) {
    const code = option.code || '';
    const carrier = option.carrier?.code || '';
    if (!code || !carrier || ['test_carrier', 'sendcloud'].includes(carrier)) continue;
    if (/agecheck|delivery_before|signature|saturday|sunday|_cod\b/i.test(code)) continue;
    const firstMile = option.functionalities?.first_mile || '';
    if (!['dropoff', 'pickup_dropoff'].includes(firstMile)) continue;
    if ((option.functionalities?.last_mile || 'home_delivery') !== 'home_delivery') continue;
    if (option.requirements?.is_service_point_required) continue;
    const longest = Number(option.max_dimensions?.length) * (option.max_dimensions?.unit === 'mm' ? 0.1 : 1);
    if (!(longest >= box.lengthCm)) continue;
    const total = option.quotes?.[0]?.price?.total;
    if (!total || (total.currency && total.currency !== 'GBP')) continue;
    const cost = Math.round(Number(total.value) * 100);
    if (!Number.isFinite(cost) || cost <= 0) continue;
    const pence = Math.ceil((cost * (10_000 + vatBps)) / 10_000);
    // Most product names already begin with the carrier ("FedEx Domestic"): the carrier is not said twice.
    const carrierName = option.carrier?.name || carrier;
    const product = (option.product?.name || option.name || '').trim();
    const sameStart = product.split(' ')[0].toLowerCase() === carrierName.split(' ')[0].toLowerCase();
    const name = sameStart ? product : `${carrierName} ${product}`.trim();
    const current = best.get(carrier);
    if (!current || pence < current.pence) best.set(carrier, { code, carrier, name, pence });
  }
  return [...best.values()].sort((a, b) => a.pence - b.pence).slice(0, 3);
}

export type Sendcloud = ReturnType<typeof sendcloudClient>;

/**
 * Sendcloud prices postage and, in later plan tasks, makes the labels. API v3, authenticated with the
 * integration's public and secret keys.
 */
export function sendcloudClient(
  settings: { publicKey: string; secretKey: string; webhookSecret: string; testLabels: boolean; vatBps: number },
  fetcher: typeof fetch = fetch,
) {
  const auth = 'Basic ' + Buffer.from(`${settings.publicKey}:${settings.secretKey}`).toString('base64');
  async function call(method: string, path: string, body?: unknown) {
    const response = await fetcher('https://panel.sendcloud.sc/api/v3' + path, {
      method,
      headers: { Authorization: auth, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    return response;
  }
  const parcelOf = (size: ParcelSize) => {
    const box = parcelSizes[size];
    return {
      dimensions: {
        length: String(box.lengthCm),
        width: String(box.widthCm),
        height: String(box.heightCm),
        unit: 'cm',
      },
      weight: { value: String(box.weightKg), unit: 'kg' },
    };
  };
  const cache = new Map<string, { until: number; value: Promise<PostageOption[]> }>();

  return {
    testLabels: settings.testLabels,

    /** Services and prices for a parcel from the seller's postcode to anywhere in Great Britain. Cached for 10 minutes. */
    options(size: ParcelSize, fromPostcode: string) {
      const key = `${size}:${fromPostcode}`;
      const hit = cache.get(key);
      if (hit && hit.until > Date.now()) return hit.value;
      const value = (async () => {
        const response = await call('POST', '/shipping-options', {
          from_address: { country_code: 'GB', postal_code: fromPostcode },
          to_address: { country_code: 'GB' },
          parcels: [parcelOf(size)],
          calculate_quotes: true,
        });
        if (!response.ok) throw new Error(`Postage prices unavailable (${response.status})`);
        const data = ((await response.json()) as { data?: RawOption[] }).data || [];
        return choosePostage(data, size, settings.vatBps);
      })();
      cache.set(key, { until: Date.now() + 10 * 60_000, value });
      value.catch(() => cache.delete(key));
      return value;
    },
  };
}
