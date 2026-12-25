# Relofted

A UK marketplace for second-hand golf equipment. Buyers pay through the site; the payment is held until the item has been delivered and checked, then released to the seller.

## Where things stand

- A private preview runs at https://re-golf-development.onrender.com (username `preview`; ask the project owner for the password). It uses the development database and Stripe's test mode, so no real money moves.
- Nothing is live yet. [docs/plan/plan.md](docs/plan/plan.md) is the one plan: what is decided, what is left, and the questions for the owner. [docs/rules-register.md](docs/rules-register.md) lists every business rule the app enforces. [GO_LIVE.md](GO_LIVE.md) is the step-by-step runbook for launch day.

## How it is built

| Part | What it does | Where |
|---|---|---|
| Browser app | The site people use. Plain TypeScript, no framework. | `index.html`, `src/` |
| Server | API, payment webhooks, support tools, background jobs. Express on Node 22. | `server/` |
| Shared | Types and validation used by both. | `shared/` |
| Database | Tables, access rules and the order/money rules, as SQL migrations. Supabase (PostgreSQL). | `supabase/migrations/` |
| Payments | Stripe Connect: the buyer pays the platform, funds are held, then transferred to the seller. | `server/payments.ts`, `server/orders.ts` |

The rules about money live in the database, not the browser: who may buy what, when a payment is held, released or refunded. The server carries out what the database has decided with Stripe, and every step is safe to repeat.

## Running it

```
npm ci
npm run dev        # http://localhost:3000
```

Copy `.env.example` to `.env` and fill it in. Without it the app runs with example listings only. Never commit `.env`.

## Checks

| Command | What it proves |
|---|---|
| `npm test` | Unit tests and the database rules, run against an in-memory PostgreSQL |
| `npm run check` | TypeScript types |
| `npm run format:check` | Code formatting (`npm run format` fixes it) |
| `npm run build` then `npm run test:smoke` | The production build starts and serves the site |
| `npm run test:orders:live` | The whole order flow against the preview and Stripe's sandbox |
| `npm run test:orders:browser` | A real purchase in a headless browser, including Stripe's payment page |
| `npm run test:a11y:browser` | With the built site running: automated accessibility rules on every screen, the whole site used from the keyboard only, and the download size and waiting time on a slow mobile connection. Add the test site's address to check it there. Uses one test account, which it removes |
| `npm run test:error-monitor` | Sends one made-up fault to the error monitoring service, to prove the address in `.env` works and the alert email arrives. Changes no data |
| `npm run test:csp:browser` | With the built site running (`npm run build`, then `npm start`): the content security policy refuses nothing the pages need. Add the test site's address to check it there. Changes no data |
| `npm run test:declined:browser` | A declined card in a headless browser: Stripe refuses it, nothing is charged, the item stays reserved, and a second card completes the order |
| `npm run test:conversation:browser` | Three temporary members on the test site: two ask a seller about a club, the seller answers, one buys. Saves a picture of each screen and the text of every email queued in `artifacts/conversation-flow/`, to be read by eye. Removes what it creates |
| `npm run test:returns:browser` | Settling a reported problem with a tracked return, a photo of the problem and unread messages, clicked through in a browser |
| `npm run test:listing:browser` | A listing's own page: shared link, link preview, Back and Forward |
| `npm run orders:reconcile` | Stripe's records match the orders table and no refund, payout, deadline or email is stuck |

The hosted and browser commands create and delete test data. They refuse to run against anything except the development database and Stripe test keys.

## Database changes

Each change is a file in `supabase/migrations/`, applied in filename order with the Supabase command-line tool, which records in the database what has been applied: `npm run db:status` shows what is waiting, `npm run db:plan` previews, `npm run db:push` applies. They need `SUPABASE_DB_URL` (see the top of `scripts/db.mjs`). A database that was set up by pasting SQL is brought under the tool once with `npm run db:baseline`. `supabase/production-setup.sql` is all of them in one file for a brand-new project; regenerate it with `npm run db:production-sql`.

## Configuration

See `.env.example` for every setting. The important ones:

- `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`: the database project and its public key.
- `SUPABASE_SECRET_KEY`: the server-only key. It bypasses all access rules, so it must never reach the browser or the repository.
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_CONNECT_WEBHOOK_SECRET`: payments. Live keys are refused unless `ALLOW_LIVE_PAYMENTS=true`.
- `SUPABASE_DB_URL`: only for the `db:` commands. The database connection string including its password; never commit it.
- `ADMIN_EMAILS`: who may open the Support screen.
- `EMAIL_API_KEY`, `EMAIL_FROM`: order and message emails. Nothing is sent until both are set.
- `ERROR_MONITOR_DSN`: error monitoring. Server faults (a refund or payout that failed, a request that broke) are sent to Sentry, which emails the owner. Until it is set they go to the server log only. Nothing about the person is sent, and email addresses and keys are removed first.
