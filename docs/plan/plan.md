# Plan

This is the **only current plan** for the golf club marketplace.

## How to use this plan

- Pick the task named under **Next task**, or the first `todo` row whose
  dependencies are `done`.
- Each task is sized to one pull request.
- The pull request that completes a task updates its row (status and link) and
  the **Next task** pointer in the same pull request.
- Statuses: `todo`, `in progress`, `done`, `blocked` (say what it is blocked
  on), `cancelled` (say why).
- Decisions below are settled. Change them only with the owner's agreement, and
  record the change here.
- `GO_LIVE.md` is the step-by-step list for launch day, including the
  accounts and legal steps only the owner can do. `LEGAL_REVIEW.md` holds the
  legal points. Work before launch day is in this plan.
- This plan replaced `LAUNCH_CHECKLIST.md` (the launch checklist of 17 November 2026) on 25 December 2026. Its
  decisions and open items were carried over here and the file was deleted; it
  is still in Git history, with the record of what was checked and when.

## Next task

Task 23: refuse replicas and damaged clubs (the seller confirms the item is genuine and not damaged). Task 18 (error monitoring) is built and waits only on O7: once the owner has put the Sentry address in `.env`, finish it by running `npm run test:error-monitor`. The other tasks wait on the owner: see "For the owner to do" and "Questions for the business".

## Goals

Drafted from the launch checklist of 17 November 2026. The owner has not yet confirmed this
wording.

- A live UK site where a buyer pays through Relofted, the money is held, and
  the seller is paid a few days after delivery.
- One real low-value purchase and one real refund have gone all the way
  through on the live site.
- An invited pilot of 10 to 20 people has completed at least five orders, and
  every one matches Stripe's records.
- The legal pages have been reviewed by an adviser, and a go or no-go decision
  is recorded.

## Decisions

Business rules the owner has settled. One row each; never delete a row, change
it and say when.

| Decision | What was decided | Decided by, date | From |
|---|---|---|---|
| Rule owner | The owner alone decides business rules (fees, what may be listed, disputes, refunds). | Owner | Starter kit set-up |
| Payment provider | Stripe Connect. The buyer pays Relofted; the money is held; the server then sends the seller's share to the seller. A card dispute falls on Relofted. | Owner, 17 November 2026 | the launch checklist of 17 November 2026, section 1; Q2 |
| Buyer fee | £0.70 plus 5% of the item price, paid by the buyer. | Owner, 17 November 2026 | the launch checklist of 17 November 2026, section 1; Q3 |
| Hold rules | The seller must post within 5 days or the buyer is refunded. If the buyer never confirms, the item counts as delivered 10 days after posting. Payment is released to the seller 48 hours after delivery unless the buyer reports a problem; the buyer can release it early. | Owner, 17 November 2026 | the launch checklist of 17 November 2026, section 1; Q2 |
| Tracked delivery | Postage is always tracked. | Owner, 17 November 2026 | the launch checklist of 17 November 2026, section 1; Q6 |
| Who pays postage | The buyer always pays postage, at cost price. Labels are to be bought in the app through Sendcloud. Until that is built, the app charges a fixed £5.95 and the seller arranges the postage. | Owner, 26 November 2026 | the launch checklist of 17 November 2026, section 4; Q6 |
| What may be listed | Golf clubs (drivers, irons, putters, wedges, woods), golf balls and small accessories such as headcovers. Not golf bags, trolleys, clothing or shoes, for now. Replicas are refused. Damaged clubs are refused; in the owner's words, damaged means "cracks to the head, or face, basically damage that is not just cosmetic". Cosmetic wear is allowed and is listed under the condition "Well played". | Owner, 25 December 2026 | Q4 |

## Tasks

| No. | Task | Depends on | Status | Pull request |
|---|---|---|---|---|
| 1 | Read the code as it stands and fill in the **TO FILL IN** parts of `AGENTS.md` ("Where things live", how to run the tests). | – | done | With the kit's set-up, 25 December 2026 |
| 2 | Fill in `scripts/hooks/guard.config.mjs`: the protected branch, and what names production on the chosen host. | Q1 | done | With the kit's set-up, 25 December 2026. The live site's names are added by task 7. |
| 3 | List the business rules the code already enforces in `docs/rules-register.md`, each marked `inherited`. | 1 | done | 49 rules listed, 25 December 2026. None was found that only the browser decides. |
| 4 | Add a pull request check on GitHub that runs the tests. | 1 | done | Already there before the kit: `.github/workflows/ci.yml` |
| 5 | Bring the open items of `LAUNCH_CHECKLIST.md` into this plan, so there is one plan. Update `README.md` and the `launch-review` skill to point here, and delete `docs/archive/`. | 3 | done | 25 December 2026. Open items became tasks 9 to 19, owner's actions O1 to O6, questions Q10 and Q11, and Follow-ups. `LAUNCH_CHECKLIST.md` was deleted with `docs/archive/`. |
| 6 | The owner looks over the `payments` branch and it is merged into `main`, so that new branches can start from `main` as `AGENTS.md` asks. Until then, branch from `payments`. | – | todo | |
| 7 | When the live Render service and Supabase project exist, add their names to `scripts/hooks/guard.config.mjs`. | `GO_LIVE.md` steps 1 and 3 | todo | |
| 8 | Name each rule's ID from `docs/rules-register.md` in the test that proves it, and add tests for the two rules that have none: ORD-03 (the limit of 10 checkouts an hour) and ORD-13 (UK delivery addresses only). | 3 | done | 25 December 2026. 61 tests name their rules, and a new test fails if a rule in the register is named by none. Tests were added for ORD-03 and ORD-13, and for two more rules found to have none: ACC-05 (no account deletion during an order) and LIST-09 (the private-seller confirmation on a first listing). |
| 9 | In-app postage, part 1: show the buyer live postage prices from Sendcloud at checkout, by parcel size, and charge postage at cost price (Decisions: Who pays postage). The test site must never buy a real label. | O1, O2 | todo | |
| 10 | In-app postage, part 2: buy the label when the buyer pays and give it to the seller to print; cancel the label if the order is cancelled. Entering a tracking number by hand stays as the fallback. | 9 | todo | |
| 11 | In-app postage, part 3: tracking updates from Sendcloud mark an order posted and delivered. | 10 | todo | |
| 12 | In-app postage, stage 2: return labels bought in the app, and extra cover based on the item price. | 11 | todo | |
| 13 | Delete the photos of a reported problem a set time after the order is settled. | Q11 | todo | |
| 14 | Check in a browser on the test site what a buyer sees when their card is declined. | – | done | 25 December 2026, `npm run test:declined:browser`, passed on the test site. Stripe says "Your card was declined. Try another card." and keeps the buyer on its page; nothing is charged and the item stays reserved. Back on Relofted the buyer is told "Payment was not completed" and offered Pay and Cancel. A second card then completed the order, with one successful charge. |
| 15 | Send one of each email to a real inbox (`npx tsx scripts/send-sample-emails.ts <address>`) and check the wording, the links and whether any lands in spam. None has been read in a real inbox yet. | – | done | 25 December 2026. All 21 sent to a Relofted address that forwards to a Gmail inbox. 17 reached the inbox (one under the Promotions tab) and 4 were put in spam. Spam cannot be opened by the tool used to look, so which four is worked out from the ones that arrived: "You sold", "On its way", "The buyer reported a problem" and "New message" (corrected in task 20: this row first named "Has it arrived?" in place of "On its way"). Why is not known: see task 20. The wording of all 21 was read and nothing needed changing. The links are right in form but point at the test site, because the samples were sent from a developer's computer; the sample order behind them does not exist, so nobody has followed a link from a real email to a real order yet. |
| 16 | Bring the development database under the migration tool: run `npm run db:baseline` once and confirm `npm run db:status`. The commands have not yet been run against a real database. | O5 | todo | |
| 17 | Tighten the site's content security policy (the browser rule for what the page may load) before the live site opens. | – | done | 25 December 2026. The policy now refuses everything not named: no inline styles or scripts, nothing from other websites, no framing. Checked in a browser on a local copy of the built site (`npm run test:csp:browser`): five pages, nothing refused. Not yet checked on the test site, which is deployed by hand: after the next deploy, run `npm run test:csp:browser -- https://re-golf-development.onrender.com` and the other browser checks, which cover the signed-in screens. |
| 18 | Error monitoring: a service that records server errors and alerts the owner. Needs an account from the owner when the task starts. | O7 | blocked | Blocked on O7 (the owner's Sentry account). Built and tested on 25 December 2026: every server fault (a refund, payout or reversal that failed, a request that broke, a background job that failed, a crash) goes through `server/error-monitor.ts`, which writes it to the log and, once `ERROR_MONITOR_DSN` is set, sends it to Sentry. A report holds what failed, the error, where in the code, and an order or payment-event reference; nothing about the person or their request, and email addresses and keys are removed first. At most 30 reports go in any ten minutes. Not yet proved against the real service: no report has been sent to Sentry and no alert email has been seen. To finish: run `npm run test:error-monitor`, see the alert email arrive, set the address on the test site and cause a fault there. The privacy notice and `LEGAL_REVIEW.md` now name Sentry. |
| 19 | Accessibility check (keyboard only, screen reader, colour contrast) and a slow-connection check, with fixes. | – | done | 25 December 2026. New check, `npm run test:a11y:browser`: automated accessibility rules (WCAG 2.1 A and AA) on 14 screens, every window opened, tabbed through and closed from the keyboard, and a visit on a slow mobile connection. Fixed what it found: faint grey text darkened, a clear focus mark on everything the Tab key reaches, a "Skip to the listings" link, two labelling faults, and the site is now sent compressed and kept by the browser (first visit on a slow connection: 335 kB and 8 seconds before, 97 kB and 3.5 seconds after). Run on a local copy of the built site, not yet on the test site. Not done: nobody has listened to the site with a real screen reader, and the screens that need an order or a support login (paying, returns, support) were not covered: see Follow-ups. |
| 20 | Find out why 4 of the 21 sample emails were put in spam (task 15) and fix it. Start by sending the samples straight to a Gmail inbox and an Outlook inbox, not through forwarding, and read the reason each provider gives. Known so far: the sending domain has its signing key and sender records published; the emails are plain text; the sample links point at the test site, not relofted.co.uk. An email in spam means a seller may not know they have sold, so this should be settled before the invited pilot. | 15 | done | 25 December 2026. Nothing in the emails themselves was found to cause it, so no wording or set-up was changed. What was shown, in one Gmail inbox: (1) Gmail records that the emails pass all three sender checks (SPF, DKIM, DMARC), even when forwarded. (2) Sent straight to the inbox, 18 of 21 arrived; the 3 that did not ("On its way", "The buyer reported a problem", "New message") had the same subject line as copies already in spam, and Gmail files an email with the conversation it belongs to. (3) The same 3 emails, same wording, sent under a new item name so they started fresh conversations, all reached the inbox, both with test-site links and with relofted.co.uk links (6 of 6). Not shown: why the first 4 went to spam in task 15. That send was forwarded, and was 21 near-identical emails in 15 seconds from a sender the inbox had never seen; neither was tested as the cause. Not tested: any inbox other than this one Gmail account. `scripts/send-sample-emails.ts` now takes `--origin=https://relofted.co.uk` to send samples with the live address in the links. See Follow-ups. |
| 21 | An agent that responds first to each new fault from error monitoring. It reads the report, works out whether it is a bug in the code or something outside it, and either opens a pull request with a test and a fix or writes the owner a plain-English note saying what needs their decision. The alert email to the owner stays. The agent never changes the live site and never decides a money matter: its fixes wait for the owner to merge them, as all changes do. Needs a Sentry access token stored as a secret. The wiring (Sentry to GitHub, or an agent on a schedule) is to be chosen when the task starts. The owner asked for this on 25 December 2026; suggested timing is after the pilot has shown what kinds of fault turn up. | 18 | todo | |
| 22 | Change what can be listed to match the Decision "What may be listed": add a category for golf balls, replace "Bags & gear" with a category for small accessories, and stop golf bags being listed. Check the listing form asks only what suits balls and accessories (no shaft flex or loft), and that the parcel size and postage price still follow the category. Listings already stored must stay readable. Update rule LIST-03 in the rules register and the test that names it. | – | done | 25 December 2026. Categories are now Drivers, Irons, Putters, Wedges, Woods, Balls and Accessories. "Bags & gear" can no longer be chosen; the server and the database both refuse it for a new listing, and a listing made with it before stays readable. For balls and accessories the form hides handedness, shaft flex and loft (the server refuses them), and offers a new small box as the parcel size; a club cannot use the small box. Rules LIST-03, LIST-05 and LIST-08 updated, with tests. Proved by the tests against an in-memory database, and the form was looked at in a browser on this computer. Not yet proved on a real database: the change needs the database update in O8 first. Until then, saving a balls or accessories listing gives the message "That category or parcel size is not available yet", which was seen on the development database. Not changed: wording that says "club" ("Sell a club", the photo hint). |
| 23 | Refuse replicas and damaged clubs (Decision "What may be listed"). When listing, the seller confirms the item is genuine and has no damage beyond cosmetic wear; the server refuses a listing without that confirmation. The terms and the listing form say what is refused, in the Decision's words. Support can already take a listing off sale, and members can already report one as counterfeit (rule LIST-10). Add the rule to the rules register with a server test. | 22 | todo | |
| 24 | A photo check for possible counterfeits: when a seller adds photos, an AI model looks for signs that the club may not be genuine (lettering or a logo that does not match the brand and model named, photos taken from a catalogue, no serial number, a price far below the usual) and flags the listing to the owner on the Support screen. It never refuses a listing on its own, because a good replica cannot be told from a real club by photo alone. Needs an account with the AI provider, a price per listing checked, and that provider named in the privacy notice. The owner asked for this on 25 December 2026 and agreed it comes after the pilot. | 23 | todo | |
| 25 | A check that plays out a sale between temporary members on the test site, so the messages and emails can be read as members see them. Asked for by the owner. | – | done | 25 December 2026. New check, `npm run test:conversation:browser`: three temporary members; two ask the seller about a club in the browser and the seller answers; one buys and the order runs to the end. It saves a picture of each screen and the text of every email queued (9 in this run) under `artifacts/conversation-flow/`, then removes everything it made. Passed on the test site. It showed that each asker sees only their own conversation, and that the order emails carry the right amounts and dates. What it showed to be wrong or unclear is task 26. Not covered: a reported problem or a return (see `npm run test:returns:browser`), and blocking or reporting a member. |
| 26 | Make conversations easier to follow (found by task 25). (1) Fault: after a member opens a conversation, its row still says "New message" until the list is loaded again. (2) A seller with two enquiries about one club sees two identical rows and cannot tell them apart; show the other member's display name on the row and in place of "Other golfer". The privacy notice already says each sees the other's display name. (3) The "New message" email does not say who wrote, has the same subject line for every conversation about a club, and links to the home page; name the sender and link to the conversation. (4) A conversation about a club that has since sold shows no sign that it has sold. | 25 | done | 25 December 2026. (1) Opening a conversation now clears its "New message" mark at once. The check then showed a second cause: the server never recorded a conversation as read, because the database refused the way it saved the reader's place, and the failure was ignored; so the mark came back whenever the list was loaded. The server now saves it in a way the database allows, and reports a failure to error monitoring. (2) Each row says who it is with ("Selling to …", "Buying from …") and messages carry the other member's display name in place of "Other golfer". (3) The "New message" email says who wrote, in the subject line and the text, and its link opens that conversation, asking the member to sign in first if need be. (4) A conversation says "This club has sold." or "This club is no longer for sale." when that is so. New rule ACC-09 in the rules register: members in a conversation see each other's display name and the club's state, and nothing else about each other. Proved with `npm run test:conversation:browser` against the built site on this computer with the development database. Not yet on the test site, which is deployed by hand: run the check there after the next deploy. Not changed: a member can still write in a conversation about a club that has sold, because buyer and seller may need to. |

## For the owner to do

Actions only the owner can take, outside launch day (those are in
`GO_LIVE.md`). Carried over from the launch checklist of 17 November 2026. Statuses as for tasks.

| No. | Action | Needed for | Status |
|---|---|---|---|
| O1 | Open a Sendcloud account as Relofted Ltd. Ask Sendcloud: whether its marketplace integration covers private sellers, and on which plan; which services take a 125cm parcel; and the cost of extra cover up to £500. | Task 9 | todo |
| O2 | In Sendcloud, add a payment method and turn on carriers. Put the two API keys in the local `.env` file as `SENDCLOUD_PUBLIC_KEY` and `SENDCLOUD_SECRET_KEY` (never in chat or in Git). | Task 9 | todo |
| O3 | Once the business account is linked to Stripe, click through Stripe's payout set-up form once as a seller on the test site (Orders, then Set up payouts), using the test values in Stripe's own documentation, and rename the sandbox from "Re-Golf sandbox" to Relofted. Stripe shows a CAPTCHA to scripts, so this step cannot be automated. | Launch (`GO_LIVE.md` step 2) | todo |
| O4 | Reword the sign-up and password-reset emails for Relofted (Supabase, Authentication, Emails, Templates). They still use Supabase's default wording. | Launch | todo |
| O5 | Add `SUPABASE_DB_URL` to the local `.env` file: the Session pooler connection string from Supabase's Connect screen, with the database password. It is a secret. | Task 16 | todo |
| O7 | Open a free Sentry account (sentry.io) and choose the EU data region when asked. Create one project of the kind "Node.js", named for the test site. Copy its DSN address (Settings, Projects, the project, Client Keys) into the local `.env` file as `ERROR_MONITOR_DSN`, and into the test site's settings on Render under the same name (never in chat or in Git). Leave the default alert, which emails you about each new fault. | Task 18 | todo |
| O8 | Apply the database update for the new categories to the test database, before the test site is next deployed: in Supabase, open the SQL Editor for the development project, paste the contents of `supabase/migrations/20261225100000_listing_categories.sql` and press Run. (Once O5 and task 16 are done, `npm run db:push` does this instead.) The live database gets it automatically when it is built at launch. | Task 22 on the test site | todo |
| O6 | Add three points to the legal adviser's review (`GO_LIVE.md`, "Before you start"): the wording of the price shown including the buyer protection fee; that a deleted member's messages stay visible to the other person as from a "Deleted member"; and a schedule of how long each kind of record is kept. | Launch | todo |

## Questions for the business

Questions only the owner can answer. Answers are recorded with
`/answer-questions` (Codex: `$answer-questions`) and acted on with
`/review-questions`; the steps and the meaning of each column are in
`docs/ai/business-questions.md`. Priority is `Blocking` (the next release
cannot go live without an answer) or `Later`. Status is `Open`, `Answered`
(recorded, not acted on yet) or `Done` (in Decisions or a task, named under
Follow-up).

These first questions are the starter kit's suggestions. Where the owner had
already decided, the answer was carried over from the launch checklist of 17 November 2026 on
25 December 2026. Where the app already does something that the owner has not
confirmed, the question stays `Open` and "Why we ask" says what the app does
today.

| No. | Priority | Question | Why we ask | Status | Answer | Answered by, date | Follow-up |
|---|---|---|---|---|---|---|---|
| Q1 | Blocking | Where is the app hosted, and is there a separate test site as well as the live one? | The guard hook needs to know what "production" is so that an agent cannot change it (task 2). | Done | Render. The test site is https://re-golf-development.onrender.com, with its own development database and Stripe's test mode. There is no live site yet; it will be a separate Render service and database, released from `main`. | Read from `render.yaml` and `GO_LIVE.md`, 25 December 2026 | Task 2 |
| Q2 | Blocking | Who takes the payment, and when does the seller get paid: straight away, or only once the buyer has the clubs? | Decides how money moves and what the server must check. | Done | Stripe Connect. Payment is released 48 hours after delivery unless the buyer reports a problem; the buyer can release early. | Owner, 17 November 2026 | Decisions: Payment provider, Hold rules |
| Q3 | Blocking | What does the marketplace charge, and who pays it: a fee from the buyer, the seller, or both? Is it a percentage, a fixed amount, or both? | Every fee is calculated on the server and listed in the rules register. | Done | £0.70 + 5% of the item price, paid by the buyer. | Owner, 17 November 2026 | Decisions: Buyer fee |
| Q4 | Blocking | What may be listed? Clubs only, or also bags, balls, clothing and trolleys? Is anything refused (for example counterfeit or damaged clubs)? | The app refuses what the rules do not allow, with a clear message. Today the app offers these categories: Drivers, Irons, Putters, Wedges, Woods, and Bags & gear. | Done | Damaged clubs: refuse. Refuse replicas. Balls would be fine: they're probably a nice additional item; with me not making a lot on the postage or the order, it might drive some sellers and traffic. Trolleys are probably difficult to post, so let's avoid for now. Asked afterwards about the two things not covered: golf bags, "No, remove bags"; clothing and shoes, "No, not for now". The owner also asked whether a "photo scan" could look for clubs that could potentially be counterfeit. | Owner, 25 December 2026 | Decisions: What may be listed; tasks 22, 23 and 24 |
| Q5 | Later | When a buyer says the clubs are not as described, who decides, and what are the possible outcomes (refund, return, part refund)? | Disputes need a rule before the first sale, even if handled by hand at first. Today the seller can refund at once, offer a part refund, or ask for the item back; the buyer pays return postage unless the seller sends a prepaid label; either side can ask support to decide. `LEGAL_REVIEW.md` 4.4 asks whether that is fair for items not as described. | Open | | | |
| Q6 | Later | Who arranges and pays for postage: the seller, the buyer, or the marketplace with a set price? | Affects the total the buyer sees and what the seller is told to do. | Done | The buyer always pays postage, at cost price. | Owner, 26 November 2026 | Decisions: Tracked delivery, Who pays postage |
| Q7 | Later | What can an admin do that buyers and sellers cannot (remove a listing, suspend a user, refund an order)? | Each permission is a rule the server enforces and the tests check per kind of user. Today a support administrator can decide a disputed order (pay the seller or refund the buyer), take a listing off sale, suspend or restore a member, and pause all new purchases; each action needs a reason and is recorded. | Open | | | |
| Q8 | Later | Which countries can people buy and sell in at launch? | Affects currency, postage and tax. The app is built for the UK only, in pounds, with private sellers and one item per order; the launch checklist of 17 November 2026 left this for the owner to confirm. | Open | | | |
| Q9 | Later | These were chosen by default during the build. Do you agree with each? (a) The buyer fee is never less than £3. (b) An item can be bought only once its seller has set up payouts. (c) A full refund includes the buyer fee. (d) The seller can see the delivery address only from payment until the order completes. | They are rules the server enforces today, but the launch checklist of 17 November 2026 recorded them as defaults, not as the owner's decisions. | Open | | | |
| Q10 | Later | Who checks the Support screen for reports and orders needing a decision, and how often? | the launch checklist of 17 November 2026 asked for a named support owner and a routine for reviewing reports. `GO_LIVE.md` step 7 says daily for the first two weeks. | Open | | | |
| Q11 | Later | How long after an order is settled should the photos of a reported problem be kept before they are deleted? | Task 13 needs the period, and the privacy notice should state it. Delivery addresses are deleted after 30 days. | Open | | | |

## Follow-ups (not in this plan)

Ideas and requests that are not planned yet. Move one into Tasks when the
owner agrees to it.

Carried over from the launch checklist of 17 November 2026:

- Confirm delivery, and the arrival of a return, from the carrier's tracking instead of waiting for the buyer or seller. Likely to follow tasks 11 and 12.
- The limit on requests per visitor is kept in the server's memory. That is fine for one server; revisit before running more than one.
- Signed-in members can still send a change to a listing's status straight to the database. A database rule refuses the ones that are not allowed (LIST-07); routing every status change through a function would be tidier.
- Every signed-in request asks Supabase to check the sign-in over the network. Acceptable now; check it locally if the site feels slow.
- A buyer or seller who queries the database directly can read Stripe's reference numbers on their own orders. They are not secrets, but could be hidden.
- Check that a reserved or sold item's main photo still shows to its buyer and seller on the Orders screen; the old checklist raised it and later said orders show the photo.
- A buyer who comes back from a payment that was not completed sees the prompts for sellers ("Set up payouts", "Add sending address") above their own purchase on the Orders screen. Consider showing the purchase first (seen in task 14, 25 December 2026).
- Listen to the whole site with a real screen reader (NVDA on Windows, VoiceOver on an iPhone). Task 19's check proves the names and labels a screen reader needs are there, not that the site is comfortable to use with one.
- Extend `npm run test:a11y:browser` to the screens it does not reach: an order being paid, sent and returned, and the support screens.
- Emails and spam (from task 20): send the samples to an Outlook or Hotmail inbox and a Yahoo inbox, which have not been tried. During the invited pilot, ask the first members whether their emails arrived, and tell them to check spam once and mark Relofted as "not spam".
