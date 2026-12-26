---
name: launch-review
description: Staff-engineer readiness review of Relofted. Works a listing and a purchase all the way through on the test site, reviews the money path and security, and reports what still blocks a launch. Use when Jonny asks "is it ready", "review where we're at", "can we launch", "run the launch review", or before any merge to main or go-live step.
---

# Relofted launch review

Produce one honest verdict: **ready / ready for a pilot / not ready**, with the evidence behind it and the
outstanding issues ranked. Jonny is not a developer: report in plain English, lead with the verdict, and
separate what he must do (accounts, decisions, legal) from what the developer must do.

## Rules

- **Test environment only.** Every hosted script starts with `assertDevelopmentOnly` (`scripts/dev-guard.ts`).
  Never point a test script at production, never use live Stripe keys, never weaken the guard.
- Never print secret values from `.env` or `.env.render-preview`.
- Report what ran and what did not. A check that could not run is "not verified", never "passed".
- Do not mark a task done in `docs/plan/plan.md`, or tick anything in `GO_LIVE.md`, unless its check passed in this run.
- Fix small faults in the checks themselves as you go; list product defects, and fix them only if asked.

## 1. Where things stand (2 minutes)

Run together:

- `git status --short`, `git log --oneline -15`, `git log origin/main..HEAD --oneline | wc -l`,
  `git log @{u}..HEAD --oneline` (unpushed work means the test site is behind the code).
- `git ls-files | grep -i env` — only `.env.example` may be tracked.
- Read `docs/plan/plan.md` (tasks, the owner's actions and open questions), `GO_LIVE.md` and `LEGAL_REVIEW.md`, and list everything not done.
- `grep -n "\[[A-Za-z][^]]*\]" public/*.html` and `grep -l "draft for review" public/*.html`
  for unfilled legal gaps and draft banners.

## 2. Local gates (must all pass)

`npm run check`, `npm run format:check`, `npm test`, `npm run build`, `npm run test:smoke`.
These are what CI runs. A failure here blocks everything else; find the cause before going on.

## 3. Listing and purchase, end to end, on the test site

1. Wake the site: `GET https://re-golf-development.onrender.com/api/health` (the free plan sleeps; allow 90s).
2. Check the development database answers: resolve the host in `SUPABASE_URL`. If it does not resolve, the
   free Supabase project has paused after a week idle. Stop here and ask Jonny to press **Restore** in the
   Supabase dashboard. Do not report the flows as passed.
3. Confirm the test site runs the code under review (deploys are manual, `autoDeployTrigger: off`).
   If the branch has unpushed or undeployed commits, say so and treat hosted results as applying to the
   deployed commit only.
4. Run, in this order, stopping at the first failure to diagnose it:
   - `npm run test:orders:live` — quote, two buyers racing, payment held, tracking, 48-hour hold, release,
     payout, problem and refund, returns, support decisions.
   - `npm run test:orders:browser` — a real browser lists an item and buys it with Stripe's test card.
   - `npm run test:declined:browser` — a declined card on Stripe's page, then a second card that works.
   - `npm run test:a11y:browser -- https://re-golf-development.onrender.com` — accessibility rules, keyboard-only use and a slow connection.
   - `npm run test:csp:browser -- https://re-golf-development.onrender.com` — the content security policy refuses nothing the pages need.
   - `npm run test:returns:browser` — the return flow as buyer and seller, with photos.
   - `npm run test:listing:browser` — listing pages, sharing, link previews.
   - `npm run build`, then `npm run test:labels:browser` — the buyer chooses postage, Relofted buys the label,
     the seller prints it. Runs the built site on this computer (it needs the Sendcloud keys in `.env`) and
     only ever makes Sendcloud's free test label. Skip it, and say so, if the keys are not set.
   - `npm run test:dispute:live` — a card dispute from start to finish, lost and won, with real disputes in Stripe's test mode (about fifteen minutes).
   - `npx tsx scripts/test-social-live.ts`, `npx tsx scripts/test-photos-live.ts`,
     `npx tsx scripts/test-auth-links.ts` — messages, favourites, photos, sign-up links.
5. Each script deletes what it created. If one dies midway, check for leftover `orders-test-…@example.com`
   accounts and remove them.

Not covered by scripts, so say so each time until done by hand: Stripe's seller payout form (CAPTCHA), a
real bank chargeback, reading each email in a real inbox, a real parcel's tracking link.

## 4. Code review of the risky parts

Review what changed since the last review (`git diff <last reviewed commit>..HEAD`), and on a first or
pre-launch run review all of it. Use two independent reviewers in parallel and verify their findings
against the code before repeating them.

**Money path** — `server/orders.ts`, `server/payments.ts`, `scripts/reconcile-orders.ts`, the order
migrations. Ask: can money be lost, paid twice, or stuck? Crash between a Stripe call and the database
write; webhook replay and ordering; races between the 5-minute settlement loop and a user or support
action; refund after payout; chargebacks from start to finish; partial refunds; what reconciliation
would not notice.

**Security and operations** — `server/app.ts`, `server/config.ts`, every migration's policies and grants,
`src/*.ts` rendering of user text, uploads, `render.yaml`, `.github/workflows`. Ask: can one member read
or change another's private data by calling Supabase directly; is tax data (NI number, date of birth)
protected; XSS; rate limits behind Render's proxy; secrets; what happens with two server instances; what
tells Jonny when something breaks; backups.

Grade each finding: **blocks launch**, **fix before pilot**, **fix before scale**. Give file and line, the
concrete failure, and the smallest fix.

## 5. Environments

There must be two, fully separate: **test** (the Render preview, development Supabase project, Stripe
sandbox, `payments`/feature branches) and **live** (its own Supabase project, Render service, Stripe live
keys, deploys from `main` only). Check that nothing in live config points at a test resource or the
reverse, that `ALLOW_LIVE_PAYMENTS` is set only on live, and that migrations reach live only through
`npm run db:push -- --production` after passing on test.

## 6. Report

1. Verdict in one sentence.
2. What was actually exercised, with pass counts, and what could not be verified and why.
3. Outstanding issues, ranked, in a table: issue, why it matters, who (Jonny / developer), size.
4. The next three actions.

Then update `docs/plan/plan.md`: add each new finding as a task, a question for the business or a follow-up, with the date. Follow `AGENTS.md`: one plan task per pull request.
