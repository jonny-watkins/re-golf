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
- Until task 5 is done, the detailed launch work list is still
  `LAUNCH_CHECKLIST.md` (with `GO_LIVE.md` for launch day and
  `LEGAL_REVIEW.md` for the legal points). This plan was added on
  25 December 2026 and its Decisions were carried over from that list.

## Next task

Task 5.

## Goals

Drafted from `LAUNCH_CHECKLIST.md`. The owner has not yet confirmed this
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
| Payment provider | Stripe Connect. The buyer pays Relofted; the money is held; the server then sends the seller's share to the seller. A card dispute falls on Relofted. | Owner, 17 November 2026 | `LAUNCH_CHECKLIST.md` section 1; Q2 |
| Buyer fee | £0.70 plus 5% of the item price, paid by the buyer. | Owner, 17 November 2026 | `LAUNCH_CHECKLIST.md` section 1; Q3 |
| Hold rules | The seller must post within 5 days or the buyer is refunded. If the buyer never confirms, the item counts as delivered 10 days after posting. Payment is released to the seller 48 hours after delivery unless the buyer reports a problem; the buyer can release it early. | Owner, 17 November 2026 | `LAUNCH_CHECKLIST.md` section 1; Q2 |
| Tracked delivery | Postage is always tracked. | Owner, 17 November 2026 | `LAUNCH_CHECKLIST.md` section 1; Q6 |
| Who pays postage | The buyer always pays postage, at cost price. Labels are to be bought in the app through Sendcloud. Until that is built, the app charges a fixed £5.95 and the seller arranges the postage. | Owner, 26 November 2026 | `LAUNCH_CHECKLIST.md` section 4; Q6 |

## Tasks

| No. | Task | Depends on | Status | Pull request |
|---|---|---|---|---|
| 1 | Read the code as it stands and fill in the **TO FILL IN** parts of `AGENTS.md` ("Where things live", how to run the tests). | – | done | With the kit's set-up, 25 December 2026 |
| 2 | Fill in `scripts/hooks/guard.config.mjs`: the protected branch, and what names production on the chosen host. | Q1 | done | With the kit's set-up, 25 December 2026. The live site's names are added by task 7. |
| 3 | List the business rules the code already enforces in `docs/rules-register.md`, each marked `inherited`. | 1 | done | 49 rules listed, 25 December 2026. None was found that only the browser decides. |
| 4 | Add a pull request check on GitHub that runs the tests. | 1 | done | Already there before the kit: `.github/workflows/ci.yml` |
| 5 | Bring the open items of `LAUNCH_CHECKLIST.md` into this plan, so there is one plan. Update `README.md` and the `launch-review` skill to point here, and delete `docs/archive/`. | 3 | todo | |
| 6 | The owner looks over the `payments` branch and it is merged into `main`, so that new branches can start from `main` as `AGENTS.md` asks. Until then, branch from `payments`. | – | todo | |
| 7 | When the live Render service and Supabase project exist, add their names to `scripts/hooks/guard.config.mjs`. | `GO_LIVE.md` steps 1 and 3 | todo | |
| 8 | Name each rule's ID from `docs/rules-register.md` in the test that proves it, and add tests for the two rules that have none: ORD-03 (the limit of 10 checkouts an hour) and ORD-13 (UK delivery addresses only). | 3 | todo | |

## Questions for the business

Questions only the owner can answer. Answers are recorded with
`/answer-questions` (Codex: `$answer-questions`) and acted on with
`/review-questions`; the steps and the meaning of each column are in
`docs/ai/business-questions.md`. Priority is `Blocking` (the next release
cannot go live without an answer) or `Later`. Status is `Open`, `Answered`
(recorded, not acted on yet) or `Done` (in Decisions or a task, named under
Follow-up).

These first questions are the starter kit's suggestions. Where the owner had
already decided, the answer was carried over from `LAUNCH_CHECKLIST.md` on
25 December 2026. Where the app already does something that the owner has not
confirmed, the question stays `Open` and "Why we ask" says what the app does
today.

| No. | Priority | Question | Why we ask | Status | Answer | Answered by, date | Follow-up |
|---|---|---|---|---|---|---|---|
| Q1 | Blocking | Where is the app hosted, and is there a separate test site as well as the live one? | The guard hook needs to know what "production" is so that an agent cannot change it (task 2). | Done | Render. The test site is https://re-golf-development.onrender.com, with its own development database and Stripe's test mode. There is no live site yet; it will be a separate Render service and database, released from `main`. | Read from `render.yaml` and `GO_LIVE.md`, 25 December 2026 | Task 2 |
| Q2 | Blocking | Who takes the payment, and when does the seller get paid: straight away, or only once the buyer has the clubs? | Decides how money moves and what the server must check. | Done | Stripe Connect. Payment is released 48 hours after delivery unless the buyer reports a problem; the buyer can release early. | Owner, 17 November 2026 | Decisions: Payment provider, Hold rules |
| Q3 | Blocking | What does the marketplace charge, and who pays it: a fee from the buyer, the seller, or both? Is it a percentage, a fixed amount, or both? | Every fee is calculated on the server and listed in the rules register. | Done | £0.70 + 5% of the item price, paid by the buyer. | Owner, 17 November 2026 | Decisions: Buyer fee |
| Q4 | Blocking | What may be listed? Clubs only, or also bags, balls, clothing and trolleys? Is anything refused (for example counterfeit or damaged clubs)? | The app refuses what the rules do not allow, with a clear message. Today the app offers these categories: Drivers, Irons, Putters, Wedges, Woods, and Bags & gear. | Open | | | |
| Q5 | Later | When a buyer says the clubs are not as described, who decides, and what are the possible outcomes (refund, return, part refund)? | Disputes need a rule before the first sale, even if handled by hand at first. Today the seller can refund at once, offer a part refund, or ask for the item back; the buyer pays return postage unless the seller sends a prepaid label; either side can ask support to decide. `LEGAL_REVIEW.md` 4.4 asks whether that is fair for items not as described. | Open | | | |
| Q6 | Later | Who arranges and pays for postage: the seller, the buyer, or the marketplace with a set price? | Affects the total the buyer sees and what the seller is told to do. | Done | The buyer always pays postage, at cost price. | Owner, 26 November 2026 | Decisions: Tracked delivery, Who pays postage |
| Q7 | Later | What can an admin do that buyers and sellers cannot (remove a listing, suspend a user, refund an order)? | Each permission is a rule the server enforces and the tests check per kind of user. Today a support administrator can decide a disputed order (pay the seller or refund the buyer), take a listing off sale, suspend or restore a member, and pause all new purchases; each action needs a reason and is recorded. | Open | | | |
| Q8 | Later | Which countries can people buy and sell in at launch? | Affects currency, postage and tax. The app is built for the UK only, in pounds, with private sellers and one item per order; `LAUNCH_CHECKLIST.md` section 1 still lists this for the owner to confirm. | Open | | | |
| Q9 | Later | These were chosen by default during the build. Do you agree with each? (a) The buyer fee is never less than £3. (b) An item can be bought only once its seller has set up payouts. (c) A full refund includes the buyer fee. (d) The seller can see the delivery address only from payment until the order completes. | They are rules the server enforces today, but `LAUNCH_CHECKLIST.md` section 1 records them as defaults, not as the owner's decisions. | Open | | | |

## Follow-ups (not in this plan)

Ideas and requests that are not planned yet. Move one into Tasks when the
owner agrees to it.
