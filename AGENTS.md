# Instructions for AI coding agents

These rules apply to every AI tool used on this repository (Claude Code, Codex,
Copilot) and to people. Claude Code reads them through `CLAUDE.md`, Copilot
through `.github/copilot-instructions.md`, and Codex reads this file directly.
Keep tool-specific settings in those files; keep the rules here.

The app is Relofted, a UK marketplace for second-hand golf clubs: people list
clubs for sale, and other people buy them. The buyer's payment is held and
released to the seller after delivery. The owner decides business rules; write
for someone who is not a developer.

## Current plan

- Read `docs/plan/plan.md` first. It is the only current plan.
- Work on one plan task per pull request, and update that task's row and the
  "Next task" pointer in the same pull request.
- Decisions in the plan's Decisions table are settled. Change one only with the
  owner's agreement, and record the change there.
- When a doc becomes out of date, delete it in the pull request that replaces
  or completes it; do not move it to an archive folder. Git history is the
  archive. Say in the pull request what was removed and why.
- Every commit must pass a review by a separate model against
  `docs/ai/commit-review-checklist.md` before it is made. The git hook in
  `.githooks/` does this for every tool and person: before your first commit
  in a clone, run `node scripts/install-git-hooks.mjs` once (Claude Code's own
  commit hook does it for you). Never skip it with `git commit --no-verify`.

## Credentials

- Never put credentials anywhere in GitHub: code, commit messages, pull request
  or issue text, comments, or workflow logs. This includes API keys, tokens,
  passwords (including test users), payment provider keys and webhook secrets.
- Store secrets in GitHub Actions secrets, the host's secret store, or an
  ignored local `.env`. Never print them in scripts, workflows or your own
  output; read them through environment variables.
- If a credential is exposed, treat it as compromised: tell the owner and
  rotate it. Deleting the commit is not enough.

## Customers' data and money

- Never put real people's details in the repository: names, emails, addresses,
  phone numbers, messages between buyers and sellers, or payment details. Not
  in code, fixtures, tests, plan rows or pull request text. Tests use made-up
  people.
- Card numbers and bank details are never stored or logged by this app; the
  payment provider holds them.
- Every amount of money (price, fee, postage, payout, refund) is calculated on
  the server. Never trust a total sent by the browser.
- An input the rules don't know is refused with a clear message. Never guess a
  fee or a price.
- Stored data must stay readable by the previous release, so that going back
  to the previous release is always safe.

## Guard hooks

- Never write a secret into a file or a command, not even a real-looking test
  value: build made-up keys at run time.
- In Claude Code, `scripts/hooks/guard.mjs` runs before every file edit and
  shell command. It blocks anything gitleaks recognises as a secret, edits to
  secret files and to private files Git ignores, printing or overwriting
  `.env` files, deploying or changing production, and pushing straight to a
  protected branch. Its settings are in `scripts/hooks/guard.config.mjs`.
  Other tools have no equivalent hook: follow those rules yourself.
- Before every commit, the git `commit-msg` hook
  (`scripts/hooks/git-commit-msg.mjs`) scans the message and the staged
  changes with gitleaks, then has them reviewed by the CLI of the tool you are
  using (`claude`, `codex` or `copilot`, on its top model; set
  `AGENT_REVIEWER` to choose). In Claude Code,
  `scripts/hooks/commit-review.mjs` reviews first and the git hook doesn't
  repeat it. A review takes a few minutes, so give a commit command a time
  limit of ten minutes, and stage files rather than using `commit -a`.
- Install gitleaks once per computer: `brew install gitleaks` on macOS,
  `winget install Gitleaks.Gitleaks` on Windows. Without it, edits and commands
  go ahead with a notice that they were not scanned, and commits are blocked
  until it is installed.
- Every pull request is scanned again on GitHub (the "Secret scan" check,
  `.github/workflows/secret-scan.yml`), so a commit that skipped the local
  hooks is still caught before it merges.
- A finding that is not a secret goes in `.gitleaks.toml` (a kind of value) or
  `.gitleaksignore` (one finding, by Fingerprint), never by turning the scan
  off.
- If a hook blocks something the owner wants done, the owner runs it: GitHub
  Actions for production, or `! <command>` in the Claude Code prompt.

## Where things live

| What | Where |
|---|---|
| Server code: API, payment webhooks, support tools, background jobs (Express on Node 22) | `server/` |
| Browser code: the site people use (plain TypeScript, no framework) | `index.html`, `src/`, `public/` (policy pages and logos) |
| Types and validation used by both | `shared/` |
| Database: tables, access rules and the order and money rules, as SQL migrations (Supabase) | `supabase/migrations/`; `supabase/production-setup.sql` is built from them |
| Payments (Stripe Connect) | `server/payments.ts`, `server/orders.ts` |
| Content security policy: what a page may load and run. Pages carry no inline styles or scripts; styles live in `src/styles.css` | `server/security-headers.ts` |
| Error monitoring: report a server fault with `reportError`, never a bare `console.error`. It logs the fault and, when `ERROR_MONITOR_DSN` is set, sends it to Sentry. Never pass it anything about a person | `server/error-monitor.ts` |
| Tests | `tests/*.test.ts` (run on your computer); `scripts/test-*.ts` (run against the test site) |
| Hosting and environment settings | `render.yaml`, `render-cleanup.yaml` (Render); `.env.example` lists every setting; `server/config.ts` reads them |
| Launch-day steps, legal review, drafts of the owner's launch paperwork | `GO_LIVE.md`, `LEGAL_REVIEW.md`, `docs/launch/` |
| Hook scripts and their settings | `scripts/hooks/`, `.githooks/`, `.claude/settings.json` |
| CI workflows | `.github/workflows/` |
| Plan | `docs/plan/plan.md` |
| Commit review checklist | `docs/ai/commit-review-checklist.md` |
| Rules register: every business rule, its proof and where it is enforced | `docs/rules-register.md` |
| Questions for the business: how to record and act on answers; the skills for Claude Code and Codex | `docs/ai/business-questions.md`, `.claude/skills/`, `.agents/skills/` |

## Code

- New logic goes in a small module with its own test, not into a large
  existing file.
- Every business rule (fees, what may be listed, who may see or change what,
  refunds) is enforced by the server and listed in `docs/rules-register.md`.
  A pull request that adds or changes a rule updates its register row and adds
  or changes a server test that names the rule's ID. The browser may show a
  rule early, but never decides one on its own.
- Write code that reads like the code around it.
- Write scripts that CI or other people run in Node, not PowerShell or shell
  only, and build paths with `path.join`, so they work on Windows, macOS and
  Linux.

## Tests

- Work test-first: write the failing test, see it fail for the expected reason,
  then change the code or data.
- Before trusting a failing test, check its premise against the real data or
  source. A test that is wrong about the data sends the fix the wrong way.
- A flaky test is fixed by waiting for the real condition, never by re-running
  until it passes. If it can't be fixed now, tag it `@quarantine` and add a
  row to the plan.
- On your computer, before every commit: `npm run check` (types),
  `npm run format:check`, `npm test` (unit tests and the database rules,
  against an in-memory database), then `npm run build` and
  `npm run test:smoke`. GitHub runs the same on every push
  (`.github/workflows/ci.yml`).
- The test site is https://re-golf-development.onrender.com (development
  database, Stripe test mode). To check it as each kind of user:
  `npm run test:orders:live` (buyer, seller and support administrator through
  a whole order, refund and return), `npm run test:orders:browser` (a real
  purchase in a browser), `npm run test:declined:browser` (a declined card,
  then a second card that works), `npm run test:returns:browser` (a return, as
  buyer and seller), `npm run test:dispute:live` (a card dispute the bank
  decides each way; about fifteen minutes) and `npm run test:listing:browser` (a listing's own page).
  `npm run test:labels:browser` (the buyer chooses postage, Relofted buys the
  label, the seller prints it) runs the built site on your computer instead,
  because it needs the Sendcloud keys: run `npm run build` first. It only ever
  makes Sendcloud's free test label.
  They create and delete their own test data, and refuse to run against
  anything but the development database and Stripe test keys
  (`scripts/dev-guard.ts`): never weaken that. The skill `launch-review` runs
  all of them in order.
- The test site is deployed by hand, so check it is running the commit under
  test before trusting a result from it.

## How to work well here

- Check facts before building on them: read the code, data or source document.
  Older docs and handover notes may be wrong.
- Don't name a cause until you have shown it. Say what is still unknown rather
  than offering a likely explanation as fact.
- Business rules belong to the owner. Ask, then record the answer in the plan;
  don't choose one silently. A question the business must answer goes in the
  plan's "Questions for the business" section. Record answers and act on them
  by the steps in `docs/ai/business-questions.md` (skills `answer-questions`
  and `review-questions`).
- Prove a fix with the real thing. Simulators and mocks miss things. After a
  deploy, read its result rather than assuming it worked.
- Keep pull requests small, so review stays thorough and the review hook
  doesn't time out. Branch each one from the main branch, never from another
  open pull request's branch.
- Keep commits small too: one logical change per commit, each passing the tests
  on its own. Split a task in this order: the code change with its tests, then
  data and fixtures with the tests that use them, then docs and the plan.
  Aim for under about 400 changed lines; the commit hooks remind you when a
  commit is bigger.
- Write for non-developers: plain English, short sentences, no unexplained
  jargon.

## Completion and GitHub backup

- Treat committing and pushing completed changes as part of finishing each
  task; the owner should not need to ask for them separately.
- Use a `feature/*` branch and open a pull request into the main branch. Do
  not push directly to it or deploy production without explicit authorization.
- Run the checks appropriate to the change before committing. Review staged
  paths and exclude credentials, private data and temporary outputs.
- Include only the task's changes; preserve unrelated work.
- In the final update, state whether the changes were committed and pushed,
  give the commit or pull-request link, and report the checks, including any
  that were skipped. If backup could not be completed, explain the exact
  blocker instead of calling the work fully complete.
