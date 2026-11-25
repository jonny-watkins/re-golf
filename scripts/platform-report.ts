// Yearly HMRC digital platform report (Platform Operators (Due Diligence and Reporting
// Requirements) Regulations 2023). Works out which sellers must be reported for a calendar year,
// writes the figures to private-reports/ (never committed: it holds tax references), lists any
// reportable seller whose tax details are missing, and with --send-copies emails each reported
// seller the information about them, which the law requires by 31 January.
//
//   npx tsx scripts/platform-report.ts 2027 --eur-per-gbp=1.17
//   npx tsx scripts/platform-report.ts 2027 --eur-per-gbp=1.17 --send-copies
//
// The report itself is submitted through HMRC's reporting service, which needs Relofted to be
// registered with HMRC as a reporting platform operator first. Check the exchange rate HMRC
// expects for the year before relying on the euro limit.
import dotenv from 'dotenv';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { readConfig } from '../server/config.js';
import { resendSender } from '../server/email.js';

type Row = {
  seller_id: string;
  legal_name: string | null;
  date_of_birth: string | null;
  address: string | null;
  tax_id_type: string | null;
  tax_id: string | null;
  sales: number;
  pence: number;
  [quarter: `q${number}_${'sales' | 'pence'}`]: number;
};

const args = process.argv.slice(2);
const year = Number(args.find(arg => /^\d{4}$/.test(arg)));
const rate = Number(args.find(arg => arg.startsWith('--eur-per-gbp='))?.split('=')[1]);
const sendCopies = args.includes('--send-copies');
if (!year || !rate)
  throw new Error('Usage: npx tsx scripts/platform-report.ts <year> --eur-per-gbp=<rate> [--send-copies]');

const config = readConfig(existsSync('.env') ? (dotenv.parse(readFileSync('.env')) as NodeJS.ProcessEnv) : process.env);
if (!config.secretKey) throw new Error('Set SUPABASE_SECRET_KEY in .env first.');
const admin = createClient(config.supabaseUrl, config.secretKey, { auth: { persistSession: false } });

const { data, error } = await admin.rpc('platform_report', { p_year: year });
if (error) throw new Error(`Report figures could not be read (${error.code})`);
const rows = (data || []) as Row[];
// Sellers of goods are excluded if they made fewer than 30 sales and received no more than 2,000 euros.
const reportable = rows.filter(row => row.sales >= 30 || (Number(row.pence) / 100) * rate > 2000);

const pounds = (pence: number) => (Number(pence) / 100).toFixed(2);
const csv = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;
const emails = new Map<string, string>();
for (const row of reportable) {
  const user = await admin.auth.admin.getUserById(row.seller_id);
  emails.set(row.seller_id, user.data.user?.email || '');
}
const header = [
  'seller_id',
  'legal_name',
  'date_of_birth',
  'address',
  'tax_id_type',
  'tax_id',
  'email',
  'sales',
  'gbp',
  ...[1, 2, 3, 4].flatMap(q => [`q${q}_sales`, `q${q}_gbp`]),
];
const lines = reportable.map(row =>
  [
    row.seller_id,
    row.legal_name,
    row.date_of_birth,
    row.address,
    row.tax_id_type,
    row.tax_id,
    emails.get(row.seller_id),
    row.sales,
    pounds(row.pence),
    ...[1, 2, 3, 4].flatMap(q => [row[`q${q}_sales`], pounds(row[`q${q}_pence`])]),
  ]
    .map(csv)
    .join(','),
);
mkdirSync('private-reports', { recursive: true });
const file = `private-reports/platform-report-${year}.csv`;
writeFileSync(file, [header.join(','), ...lines].join('\n') + '\n');

const missingDetails = reportable.filter(row => !row.tax_id);
console.log(`${year}: ${rows.length} sellers paid, ${reportable.length} must be reported. Written to ${file}.`);
if (missingDetails.length)
  console.log(
    `Missing tax details for ${missingDetails.length} reportable seller(s): ${missingDetails.map(row => row.seller_id).join(', ')}. ` +
      'Ask them for the details (the law requires two reminders) before submitting.',
  );

if (sendCopies) {
  if (!config.emailApiKey || !config.emailFrom) throw new Error('Set EMAIL_API_KEY and EMAIL_FROM to send copies.');
  const send = resendSender(config.emailApiKey, config.emailFrom);
  for (const row of reportable) {
    const to = emails.get(row.seller_id);
    if (!to) continue;
    await send({
      to,
      subject: `Your Relofted sales for ${year}, reported to HMRC`,
      text: [
        `Hello ${row.legal_name || ''},`,
        '',
        `The law requires online marketplaces to report sellers' details and sales to HM Revenue and Customs. This is a copy of what Relofted is reporting about you for ${year}.`,
        '',
        'Being reported does not mean you owe tax. HMRC does not tax people selling their own personal items, such as used golf equipment sold for less than it cost. See gov.uk/guidance/selling-goods-or-services-on-a-digital-platform for details.',
        '',
        `Name: ${row.legal_name || 'not provided'}`,
        `Date of birth: ${row.date_of_birth || 'not provided'}`,
        `Address: ${row.address || 'not provided'}`,
        `${row.tax_id_type === 'utr' ? 'UTR' : 'National Insurance number'}: ${row.tax_id ? `ending ${row.tax_id.slice(-4)}` : 'not provided'}`,
        `Sales: ${row.sales}, total received £${pounds(row.pence)}`,
        ...[1, 2, 3, 4].map(q => `Quarter ${q}: ${row[`q${q}_sales`]} sales, £${pounds(row[`q${q}_pence`])}`),
        '',
        'If anything here is wrong, reply to this email or contact support@relofted.co.uk.',
        '',
        'Relofted',
      ].join('\n'),
    });
    console.log(`Copy sent to seller ${row.seller_id}.`);
  }
}
