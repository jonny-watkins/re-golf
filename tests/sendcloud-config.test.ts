import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readConfig } from '../server/config';

// Made-up values, built here so that no key-shaped text sits in the repository.
const made = (prefix: string) => prefix + 'madeupvalue'.repeat(2);
const base = {
  SUPABASE_URL: 'https://test.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: made('sb_publishable_'),
  SUPABASE_SECRET_KEY: made('sb_secret_'),
  STRIPE_SECRET_KEY: made(['sk', 'test', ''].join('_')),
  STRIPE_WEBHOOK_SECRET: made('whsec_'),
};
const sendcloud = {
  SENDCLOUD_PUBLIC_KEY: made('public'),
  SENDCLOUD_SECRET_KEY: made('secret'),
  SENDCLOUD_WEBHOOK_SECRET: made('webhook'),
};

test('postage labels are off until both Sendcloud keys are set, and never real outside live payments', () => {
  assert.equal(readConfig(base).sendcloud, null);
  const on = readConfig({ ...base, ...sendcloud }).sendcloud;
  assert.deepEqual(on && [on.testLabels, on.vatBps], [true, 2000], 'test labels, and 20% VAT added to prices');
  // Asking for real labels does nothing while payments are in test mode.
  assert.equal(readConfig({ ...base, ...sendcloud, SENDCLOUD_REAL_LABELS: 'true' }).sendcloud?.testLabels, true);
  const live = { ...base, STRIPE_SECRET_KEY: made(['sk', 'live', ''].join('_')), ALLOW_LIVE_PAYMENTS: 'true' };
  // Rule: ORD-17. With live payments a buyer pays real money for postage, so a test label, which
  // carries nothing, must never be what the seller is given: the site refuses to start half set up.
  assert.throws(() => readConfig({ ...live, ...sendcloud }), /SENDCLOUD_REAL_LABELS=true/);
  assert.throws(
    () => readConfig({ ...live, ...sendcloud, SENDCLOUD_REAL_LABELS: 'false' }),
    /SENDCLOUD_REAL_LABELS=true/,
  );
  assert.equal(readConfig({ ...live, ...sendcloud, SENDCLOUD_REAL_LABELS: 'true' }).sendcloud?.testLabels, false);
  assert.equal(readConfig({ ...base, ...sendcloud, SENDCLOUD_PRICE_VAT_BPS: '0' }).sendcloud?.vatBps, 0);

  assert.throws(() => readConfig({ ...base, SENDCLOUD_PUBLIC_KEY: made('public') }), /both SENDCLOUD_PUBLIC_KEY/);
  assert.throws(
    () =>
      readConfig({
        SUPABASE_URL: base.SUPABASE_URL,
        SUPABASE_PUBLISHABLE_KEY: base.SUPABASE_PUBLISHABLE_KEY,
        ...sendcloud,
      }),
    /Postage labels require payments/,
  );
  assert.throws(
    () => readConfig({ ...base, ...sendcloud, SENDCLOUD_WEBHOOK_SECRET: 'short' }),
    /SENDCLOUD_WEBHOOK_SECRET/,
  );
  assert.throws(() => readConfig({ ...base, ...sendcloud, SENDCLOUD_PRICE_VAT_BPS: '20%' }), /SENDCLOUD_PRICE_VAT_BPS/);
});
