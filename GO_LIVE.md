# Relofted go-live runbook

How to take Relofted from the private preview to a live site that takes real money. Work top to bottom. Each step says who does it: **[J]** Jonny, **[D]** developer (Claude).

Nothing here has been done yet. The current preview, database and Stripe sandbox stay as the test environment throughout and afterwards.

## Before you start

- [ ] [J] Trading entity (company) and a business bank account exist.
- [ ] [J] Domain bought (suggested: `relofted.co.uk`, with `relofted.com` redirected to it).
- [ ] [J] Terms, privacy notice and buyer-protection page reviewed by a legal adviser, and the [bracketed] gaps filled in. Drafts are in `public/terms.html`, `public/privacy.html`, `public/buyer-protection.html`.
- [ ] [J] Decisions settled: delivery price(s), support email address, who the Support administrators are.
- [ ] [D] `npm test`, `npm run build`, `npm run test:smoke`, `npm run test:orders:live` and `npm run test:orders:browser` all pass on the commit being released.
- [ ] [J]/[D] `payments` branch merged into `main`.

## 1. Production database (Supabase)

- [ ] [J] Create a **new** Supabase project for production (paid plan, so it has daily backups and never pauses). Region: London or the nearest EU region.
- [ ] [J] Connect → Session pooler: copy the connection string and put the database password in it. Give it to the developer privately (it is a secret).
- [ ] [D] `SUPABASE_DB_URL=<that string> npm run db:push -- --production` builds the whole database from the migration files and records each one as applied. `npm run db:status -- --production` should then show every migration on both sides. (Fallback without the tool: paste `supabase/production-setup.sql` into the SQL Editor once.)
- [ ] [J] Authentication → URL Configuration: set Site URL to `https://<your domain>` and add `https://<your domain>/**` to the redirect list.
- [ ] [J] Authentication → Emails: set up custom SMTP with the email provider (step 4) and update the email templates to say Relofted (wording in `docs/launch/sign-up-email-wording.md`).
- [ ] [J] Project Settings → API keys: copy the project URL, the `sb_publishable_…` key and a new `sb_secret_…` key for the server.

## 2. Stripe live mode

- [ ] [J] In Stripe, complete business verification ("Get your live account") and enable Connect in live mode with the same choices as the sandbox: *you collect payments and pay recipients*.
- [ ] [J] Set the public business name to Relofted (it appears on the payment page and card statements).
- [ ] [J] Live mode → Developers → Webhooks: create **two** destinations pointing at `https://<your domain>/api/stripe/webhook`, both with Snapshot payloads:
  - Scope **Your account**, events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.dispute.created`, `charge.dispute.closed`
  - Scope **Connected accounts**, event: `account.updated` (not `account.external_account.updated`)
- [ ] [J] Copy the live secret key (`sk_live_…`) and both signing secrets (`whsec_…`).

## 3. Production web service (Render)

- [ ] [J] Create a new Render web service from the GitHub repository, branch `main`, on a paid always-on plan (the free plan sleeps and delays payments). Build command `npm ci --include=dev && npm run build`, start command `npm start`, health check path `/api/health`.
- [ ] [J] Environment variables:

  | Name | Value |
  |---|---|
  | `NODE_ENV` | `production` |
  | `APP_ORIGIN` | `https://<your domain>` |
  | `SUPABASE_URL` | production project URL |
  | `SUPABASE_PUBLISHABLE_KEY` | production `sb_publishable_…` |
  | `SUPABASE_SECRET_KEY` | production `sb_secret_…` |
  | `STRIPE_SECRET_KEY` | `sk_live_…` |
  | `STRIPE_WEBHOOK_SECRET` | signing secret of the "Your account" destination |
  | `STRIPE_CONNECT_WEBHOOK_SECRET` | signing secret of the "Connected accounts" destination |
  | `ALLOW_LIVE_PAYMENTS` | `true` (the app refuses live keys without it) |
  | `ADMIN_EMAILS` | support administrators' sign-in emails, comma-separated |
  | `EMAIL_API_KEY`, `EMAIL_FROM` | from step 4 |
  | `ERROR_MONITOR_DSN` | the DSN address of a Sentry project made for the live site (a separate project from the test site's, so live alerts stand out) |
  | `PREVIEW_ACCESS_PASSWORD` | a long password (24 characters or more) for now; step 6 replaces it with `SITE_PUBLIC` to open the site |
  | `COMPANY_NUMBER`, `REGISTERED_OFFICE` | shown in the site footer; the law requires both on the website (see LEGAL_REVIEW.md) |

- [ ] [J] Add the custom domain in Render and point the domain's DNS at it as Render instructs. Wait for the HTTPS certificate.

## 4. Email

- [ ] [J] Create an account with the email provider (Resend), add the domain, and add the DNS records it gives you. Wait until it shows as verified.
- [ ] [J] Create an API key. Set `EMAIL_API_KEY` and `EMAIL_FROM` (for example `Relofted <orders@relofted.co.uk>`) on Render.
- [ ] [J] Create the support mailbox and make sure replies to the sending address reach a person.

## 4a. Legal and regulatory

- [ ] [J] Points in `LEGAL_REVIEW.md` section 1 settled with the adviser and Stripe, in particular whether holding buyers' money needs FCA authorisation.
- [ ] [J] Online Safety Act illegal content risk assessment and children's access assessment written and kept. Drafts to correct and sign are in `docs/launch/`.
- [ ] [J] ICO data protection fee paid; registration number in the privacy notice.
- [ ] [J] Registered with HMRC as a reporting platform operator. Each January: `npm run platform:report -- <year> --eur-per-gbp=<rate>`, submit to HMRC, then rerun with `--send-copies`.

## 5. Checks while the site is still private

Buying is off in a new database, and the preview password is still on.

- [ ] [D] Site loads at the domain; sign-up, email confirmation and password reset emails arrive and their links work.
- [ ] [D] List an item with photos; search and filters work; messages work.
- [ ] [J] Sign in as an administrator, open **Support**, turn buying on.
- [ ] [J] One real purchase of a low-value item between two real people, using a real card: pay, post with tracking, confirm delivery, wait for or release the hold, and confirm the money reaches the seller's bank account. Check each email arrives.
- [ ] [J] One real refund: buy, then refund from the Support screen, and confirm the money returns to the card.
- [ ] [J] Invited pilot of 10 to 20 people: at least five completed orders, across more than one buyer and more than one seller, each matching Stripe's records.
- [ ] [D] `npm run orders:reconcile` against production shows no mismatches.
- [ ] [J]/[D] Scheduled money check: in GitHub → Settings → Environments, create `production` with secrets `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `STRIPE_SECRET_KEY` (a restricted read-only live key is enough) and `STRIPE_WEBHOOK_SECRET`. The "Money check" workflow then runs hourly and GitHub emails you if anything is wrong. Run it once by hand from the Actions tab to confirm it passes.
- [ ] [D] Restore test: confirm a Supabase backup exists and can be restored to a scratch project.

## 6. Open

- [ ] [J] Go/no-go decision recorded.
- [ ] [J] On the production service, remove `PREVIEW_ACCESS_PASSWORD` and add `SITE_PUBLIC` with the value `true`, in the same save, then redeploy. The site is now public. (The server refuses to start with both, or with neither, so a slip here stops the deploy instead of opening or closing the site by accident; the previous deploy keeps running.)
- [ ] [D] Confirm the site is reachable without a password and search engines are no longer told to ignore it.
- [ ] [D] Open `https://<your domain>/api/health/proxy`. The two numbers must be equal. If they are not, set `TRUST_PROXY_HOPS` on the production service to the number shown as "forwarded" and redeploy: otherwise the limit on requests per visitor does not work properly. (A custom domain can add or remove a proxy.)

## 7. First two weeks

- [ ] [J] A "Money check failed" email from GitHub means Stripe and the orders disagree or something is stuck. Pause buying from the Support screen first, investigate second.
- [ ] [J] Check the Support screen daily for orders needing a decision and for reports.
- [ ] [J] Watch for sellers who have sold but not set up payouts; their money waits until they do.

## If something goes wrong

- **Wrong charges, duplicate sales, or money that does not reconcile:** Support screen → *Pause all new purchases*. Existing orders, refunds and payouts carry on. Then investigate.
- **The site is down:** Render dashboard → the service → Logs. Roll back to the previous deploy from the Deploys tab. Do not restore an old database over new orders.
- **Private information exposed:** pause purchases, take the affected feature offline, and follow your data-breach procedure (the ICO must be told within 72 hours where required).
