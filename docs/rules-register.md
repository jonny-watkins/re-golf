# Rules register

Every business rule of the golf club marketplace, one row each. This is the
list the owner signs off. The server enforces the rules; the browser may show
one early, but never decides one on its own.

## How to read it

- **ID**: the rule's name in tests and pull requests, for example `FEE-01`.
  Never reuse one. Each rule needs a server test that names its ID.
- **Proof**: how we know the rule is right.
  `owner` = decided by the owner, with the date (and the plan's Decision or
  question number).
  `inherited` = carried over from the app as we found it; not yet confirmed.
- **Status**:
  `on server` = the server enforces it; nothing to do.
  `to fix` = the server has it, but it misses a case or gets it wrong.
  `to move` = only the browser has it; it moves to the server.
  `to ask` = a question for the business (its number in the plan).

Suggested ID groups: `LIST` (what may be listed and how), `FEE` (fees and
totals), `PAY` (payment and payout), `ORD` (orders, postage, returns), `ACC`
(accounts and who may see or change what), `ADM` (admin powers).

## How this list was made

Written on 25 December 2026 from the code as it stood (plan task 3): the
database migrations, the server, the shared validation and the tests.

- A rule the owner had already decided is marked `owner`, with the plan's
  Decision. Every other rule is `inherited`; where an open question in the
  plan covers it, the question number follows.
- "Enforced in" names where the rule is applied and the test file that covers
  it today. Migrations are in `supabase/migrations/` and are named here by the
  words after the date. The newest migration that redefines a rule wins.
- Each test names the rules it proves, in a comment above it or in its
  title. `tests/rules-register.test.ts` fails if a rule in this list is named
  by no test, or a test names a rule that is not in this list.
- No rule was found that only the browser decides. The browser repeats the fee
  sum to show prices early (`src/main.ts`, `src/orders.ts`); the server's
  figure is the one charged. The browser code was searched for money sums, not
  read line by line.
- Numbers such as the fee, the hold and the deadlines are settings in the
  database (`private.marketplace_settings`); the figures below are their
  values in the migrations.

## Rules

### What may be listed and how (LIST)

| ID | Rule | Proof | Enforced in | Status |
|---|---|---|---|---|
| LIST-01 | Only a signed-in member who has confirmed their email, and is not suspended or deleted, can list an item. | inherited | `foundations`, `accounts_and_emails`; `tests/database.test.ts`, `tests/accounts.test.ts` | on server |
| LIST-02 | A member can change only their own listings. | inherited | `foundations`; `tests/database.test.ts` | on server |
| LIST-03 | A listing's category is one of: Drivers, Irons, Putters, Wedges, Woods, Balls, Accessories. Golf bags, trolleys, clothing and shoes cannot be listed. A listing made as "Bags & gear" before 25 December 2026 stays readable, but no new listing can use it and none can be moved into it. | Decision "What may be listed" (Q4), 25 December 2026 | `shared/listing-options.ts`, `shared/listings.ts`, `listing_categories`; `tests/listing-categories.test.ts`, `tests/api.test.ts` | on server |
| LIST-04 | The price is between £1 and £20,000, in whole pence. | inherited | `shared/listings.ts`, `foundations`; `tests/api.test.ts` | on server |
| LIST-05 | Condition is one of: New, Very good, Good, Well played. Name up to 70 characters, brand and location up to 40, description up to 2,000. Handedness, shaft flex and loft (1 to 90 degrees, in half degrees) are optional. Handedness, shaft flex and loft are refused for balls and accessories. | inherited; clubs-only details added with task 22, 25 December 2026 | `shared/listings.ts`, `foundations`, `listing_photos`; `tests/api.test.ts`, `tests/listing-categories.test.ts`, `tests/photos.test.ts` | on server |
| LIST-06 | A listing has at most six photos, each up to 8 MB. The server checks each file is a real image and removes its hidden details. | inherited | `listing_photos`, `server/images.ts`; `tests/photos.test.ts` | on server |
| LIST-07 | A listing that is reserved or sold in an order cannot be edited, put back on sale or archived by its seller. | inherited | `orders_escrow`; `tests/orders.test.ts` | on server |
| LIST-08 | Every listing has a parcel size: a small box, one club, one long club, or several clubs or a large box. If the seller does not choose, it follows the category: balls and accessories go in the small box. A club cannot be listed with the small box. | inherited; small box added with task 22, 25 December 2026 | `shared/parcel-sizes.ts`, `shared/listings.ts`, `parcels_and_sending_address`, `listing_categories`; `tests/parcels.test.ts`, `tests/listing-categories.test.ts` | on server |
| LIST-09 | Before their first listing, a seller confirms they sell as a private individual, not as a business. | inherited | `server/compliance.ts`, `legal_compliance`, `listing_confirmations` (the database refuses a member's listing without it); `tests/account-rules.test.ts`, `tests/legal-compliance.test.ts`, `tests/listing-confirmations.test.ts` | on server |
| LIST-10 | A member who has confirmed their email can report a listing that is on sale, once, with a reason: counterfeit, stolen, prohibited, misleading, scam or other. They cannot report their own. | inherited (Q4) | `legal_compliance`; `tests/legal-compliance.test.ts` | on server |
| LIST-11 | Replicas and damaged clubs cannot be listed. Damaged means, in the owner's words, "cracks to the head, or face, basically damage that is not just cosmetic". For every new listing the seller confirms the item is genuine and has no damage beyond cosmetic wear; a listing without that confirmation is refused, and the time of the confirmation is kept on the listing. The seller cannot change it afterwards. | Decision "What may be listed" (Q4), 25 December 2026 | `server/compliance.ts`, `server/app.ts`, `listing_declaration`, `listing_confirmations` (the database refuses a member's listing without it, and sets the time itself); `tests/listing-declaration.test.ts`, `tests/listing-confirmations.test.ts` | on server |
| LIST-12 | A listing that has been taken off sale, by its seller or by support, cannot be put back on sale by a member. The item is listed again as a new listing, with its confirmations. | new, 25 December 2026, from the launch review: a seller could undo a support takedown by writing to the database directly | `no_relisting_archived`; `tests/listing-takedown.test.ts` | on server |

### Fees and totals (FEE)

| ID | Rule | Proof | Enforced in | Status |
|---|---|---|---|---|
| FEE-01 | The buyer pays a fee of £0.70 plus 5% of the item price, rounded to the nearest penny. | owner, 17 November 2026 (Decisions: Buyer fee) | `minimum_fee_and_payout_rule` (`private.order_fee`); `tests/pricing.test.ts`, `tests/orders.test.ts` | on server |
| FEE-02 | The buyer fee is never less than £3. | owner, 25 December 2026 (Decisions: Fee and order defaults) | `minimum_fee_and_payout_rule`; `tests/pricing.test.ts` | on server |
| FEE-03 | The buyer pays a fixed delivery charge of £5.95 per order, which is passed to the seller with the item price, because the seller arranges the postage. Where postage services are offered, the buyer chooses one and pays its price instead (FEE-07, FEE-08). | owner, 17 November 2026 (the launch checklist of 17 November 2026, section 1) | `orders_escrow`, `server/payments.ts`; `tests/orders.test.ts` | on server |
| FEE-04 | The total is item price plus fee plus delivery, worked out in the database when the buyer reserves; a chosen postage price replaces the fixed delivery charge straight afterwards (FEE-08). An order is confirmed as paid only if the amount and currency Stripe reports match that total. | inherited | `minimum_fee_and_payout_rule`, `server/payments.ts`; `tests/payments.test.ts` | on server |
| FEE-05 | A full refund gives back the whole payment, including the buyer fee. | owner, 25 December 2026 (Decisions: Fee and order defaults) | `server/payments.ts`; `tests/payments.test.ts` | on server |
| FEE-06 | A partial refund offer is more than £0 and less than the item price. The buyer accepts only the offer they were shown: if the seller has changed it since, accepting is refused. If the buyer accepts, they keep the item and get that amount plus the same share of the buyer fee; the seller is paid the rest of the item price and the delivery charge. | owner, 25 December 2026 (Decisions: Problems with an item) | `partial_refunds_and_return_labels`, `partial_offer_seen`; `tests/returns.test.ts` | on server |
| FEE-07 | Where postage labels are switched on, the buyer is offered the postage services that can carry the parcel: home delivery, long enough for the listing's parcel size, the cheapest of each carrier, at most three. Each is priced at what Relofted pays: the provider's price plus the VAT Relofted cannot reclaim, rounded up to the penny, with nothing added. None are offered, and the fixed charge (FEE-03) applies, when the listing is not on sale, its seller has saved no sending address, or prices cannot be had. | owner, 26 November 2026 (Decisions: Who pays postage) | `server/sendcloud.ts`, `server/postage.ts`; `tests/postage.test.ts` | on server |
| FEE-08 | Where postage services are offered (FEE-07), the buyer must choose one, and pays its price in place of the fixed charge. The server records the service and its price on the order with its own access, once, before the payment page is made; a member cannot set their own postage price. A choice that is no longer offered, or whose price is not the one the buyer was shown, is refused and the buyer is shown the prices again. The payment page names the chosen service. | owner, 26 November 2026 (Decisions: Who pays postage) | `postage_choice` (`order_set_postage`), `server/postage.ts`, `server/orders.ts`; `tests/postage-choice.test.ts` | on server |
| FEE-09 | The seller is paid the item price, less any accepted partial refund, and is paid the postage as well only when they arranged it themselves. Where Relofted bought the postage label (ORD-17), the postage the buyer paid went to the carrier and is not passed to the seller. The same figure is used for the payout, the emails to the seller, the seller's tax figures and the money check. | owner, 27 November 2026 (the seller receives only the agreed item price, never the postage; recorded with Decisions: Who pays postage) | `postage_labels` (`private.seller_share`), `server/payments.ts` (`sellerAmount`), `server/reconcile-expect.ts`; `tests/postage-labels.test.ts` | on server |

### Payment and payout (PAY)

| ID | Rule | Proof | Enforced in | Status |
|---|---|---|---|---|
| PAY-01 | Buying is closed until it is switched on from the Support screen, and can be paused again there. Orders already under way carry on. | owner, 25 December 2026 (Decisions: Support administrators) | `orders_escrow`, `support_and_clawback`; `tests/orders.test.ts` | on server |
| PAY-02 | The buyer pays Relofted through Stripe. The money is held and the seller's share is sent later; the browser never moves money. | owner, 17 November 2026 (Decisions: Payment provider) | `server/payments.ts`, `orders_escrow`; `tests/payments.test.ts` | on server |
| PAY-03 | An order is marked paid only by a message from Stripe with a valid signature. A repeated message is ignored. | inherited | `server/payments.ts`, `orders_escrow`; `tests/payments.test.ts` | on server |
| PAY-04 | An item can be bought only once its seller has finished setting up payouts. | owner, 25 December 2026 (Decisions: Fee and order defaults) | `minimum_fee_and_payout_rule`; `tests/pricing.test.ts` | on server |
| PAY-05 | Payment is released to the seller 48 hours after delivery, unless the buyer reports a problem. The buyer can release it early. | owner, 17 November 2026 (Decisions: Hold rules) | `orders_escrow`, `order_returns` (`order_sweep`); `tests/orders.test.ts` | on server |
| PAY-06 | If a payment arrives after the reservation ran out, the sale goes ahead if the item is still free; otherwise the money is refunded and no sale is made. | inherited | `orders_escrow`; `tests/orders.test.ts` | on server |
| PAY-07 | If the buyer's bank disputes the charge, money still held is frozen for support to decide. If the seller has already been paid, the payout is taken back. | inherited | `orders_escrow`, `support_and_clawback`; `tests/orders.test.ts`, `tests/payments.test.ts` | on server |
| PAY-08 | An order is claimed in the database just before its seller is paid. While it is claimed it cannot be refunded or frozen, so a seller is never paid for an order that is refunded in the same moment; once the payout is recorded, a refund takes the payout back first. An order whose card dispute is open cannot be claimed. A claim is given up only if the payment provider certainly did not pay, and one left by a run that died can be taken over after ten minutes. | new, 25 December 2026 (plan task 30, from the launch review) | `payout_claim`, `no_payout_during_dispute`, `server/payout-claim.ts`, `server/orders.ts`; `tests/payout-claim.test.ts`, `tests/card-dispute.test.ts`, `tests/payments.test.ts` | on server |
| PAY-09 | A card dispute (chargeback) ends by the bank's decision. While the bank is deciding, the order cannot be paid out or refunded. If the bank finds for the buyer, the order closes: Relofted pays nothing more, and a payout already made is taken back first. If the bank finds for Relofted, support decides whether to pay the seller or refund the buyer, as for any problem. The decision arrives from the payment provider, and each payout run also asks the provider about every open dispute, in case that message was missed. | new, 26 December 2026 (plan task 31, from the launch review). Refusing a payout or refund while the bank decides is the agent's recommendation under the owner's instruction of 25 December 2026; the owner may change it | `card_dispute_ending`, `server/card-dispute.ts`, `server/orders.ts`, `server/admin.ts`; `tests/card-dispute.test.ts`, `tests/card-dispute-server.test.ts`, `tests/payments.test.ts`, `tests/reconcile-expect.test.ts` | on server |
| PAY-10 | Once the seller has been paid, the sale is final: support cannot refund the order, and no payout is taken back to refund a buyer. Support can still stop a payout that has not left yet. A card dispute from the buyer's bank is the one exception (PAY-07). | owner, 26 December 2026 (Decisions: The sale is final once the seller is paid) | `sale_final_once_paid`, `server/admin.ts`; `tests/sale-final.test.ts`, `tests/payments.test.ts`, `tests/payout-claim.test.ts` | on server |

### Orders, postage and returns (ORD)

| ID | Rule | Proof | Enforced in | Status |
|---|---|---|---|---|
| ORD-01 | Only a member who has confirmed their email can buy. Nobody can buy their own listing. A buyer and seller where either has blocked the other cannot trade, and a purchase is refused if either is suspended or deleted. | inherited | `minimum_fee_and_payout_rule`, `accounts_and_emails`; `tests/orders.test.ts`, `tests/accounts.test.ts` | on server |
| ORD-02 | A listing has one live order at a time. Reserving holds the item for 35 minutes while the buyer pays; if they do not, it goes back on sale. | inherited | `orders_escrow`; `tests/orders.test.ts` | on server |
| ORD-03 | A buyer can start at most 10 checkouts an hour. | inherited | `minimum_fee_and_payout_rule`; `tests/orders.test.ts` | on server |
| ORD-04 | A buyer can cancel an order themselves only before paying. | inherited | `minimum_fee_and_payout_rule`; `tests/orders.test.ts` | on server |
| ORD-05 | The seller must post within 5 days of payment. If not, the buyer is refunded automatically and the item goes back on sale. | owner, 17 November 2026 (Decisions: Hold rules) | `order_returns` (`order_sweep`); `tests/orders.test.ts` | on server |
| ORD-06 | To mark an order posted, the seller must enter the carrier and the tracking number. | owner, 17 November 2026 (Decisions: Tracked delivery) | `minimum_fee_and_payout_rule`; `tests/orders.test.ts` | on server |
| ORD-07 | If the buyer never confirms delivery, the item counts as delivered 10 days after posting. | owner, 17 November 2026 (Decisions: Hold rules) | `order_returns` (`order_sweep`); `tests/orders.test.ts` | on server |
| ORD-08 | The buyer can report a problem while the item is on its way or during the hold after delivery. They must describe it. Reporting freezes the payment. | owner, 25 December 2026 (Decisions: Problems with an item) | `minimum_fee_and_payout_rule`; `tests/orders.test.ts` | on server |
| ORD-09 | While a problem is open, the seller can refund in full, offer a partial refund, or ask for the item back at an address they give. The buyer can withdraw the problem. Either can ask support to decide, which stops the automatic deadlines. | owner, 25 December 2026 (Decisions: Problems with an item) | `partial_refunds_and_return_labels`; `tests/returns.test.ts` | on server |
| ORD-10 | When asked to send the item back, the buyer has 5 days to post it with a carrier and tracking number, or the seller is paid. The buyer is refunded when the seller confirms it is back, or automatically 10 days after it was posted back. | owner, 25 December 2026 (Decisions: Problems with an item) | `order_returns`, `partial_refunds_and_return_labels`; `tests/returns.test.ts` | on server |
| ORD-11 | After asking for the item back, the seller may upload a prepaid return label (PDF, PNG or JPEG, up to 2 MB). Without one, the buyer pays the return postage. | inherited; to change under plan task 27, because the Decision "Problems with an item" says the seller pays when an item was not as described | `partial_refunds_and_return_labels`; `tests/returns.test.ts` | on server |
| ORD-12 | While a problem is open, the buyer and the seller can each add up to four photos. Only the two of them and support can see them. | inherited | `issue_photos_and_unread`; `tests/issue-photos-unread.test.ts` | on server |
| ORD-13 | Delivery addresses are in the UK only. | owner, 25 December 2026 (Decisions: Where Relofted trades) | `server/payments.ts` (the payment page accepts UK addresses only), `orders_escrow`; `tests/orders.test.ts` (the database refuses any other country; the payment page setting itself is not tested) | on server |
| ORD-14 | The seller can see the delivery address only from payment until the order completes. | owner, 25 December 2026 (Decisions: Fee and order defaults) | `orders_escrow`; `tests/orders.test.ts` | on server |
| ORD-15 | After an order completes, the buyer and the seller can each leave one review: a rating from 1 to 5 and a comment of up to 500 characters. | inherited | `support_and_clawback`; `tests/orders.test.ts` | on server |
| ORD-16 | A seller's sending address must have a UK postcode, and only that seller can read or change it. | inherited | `shared/parcels.ts`, `parcels_and_sending_address`; `tests/parcels.test.ts` | on server |
| ORD-17 | Where the buyer chose a postage service (FEE-08), Relofted buys the postage label once the buyer has paid, one per order however often it is asked for, and records it on the order. Outside live trading only the carrier's free test label is ever made; with live payments the site refuses to start unless real labels are switched on, so a buyer who paid for postage never gets a test label. The carrier is sent the names and addresses a label needs and nothing else. If the order is cancelled before the seller posts, the unused label is cancelled with the carrier. Only the server can record or cancel a label. | owner, 26 November 2026 (Decisions: Who pays postage) | `postage_labels` (`order_set_label`, `order_label_cancelled`), `server/labels.ts`, `server/sendcloud.ts`, `server/orders.ts`, `server/config.ts`; `tests/postage-labels.test.ts`, `tests/sendcloud-config.test.ts` | on server |
| ORD-18 | Only the seller of an order can download the postage label Relofted bought for it, and only while the order is waiting to be posted: not the buyer, not once it is posted, and not a cancelled label. When the seller marks the order posted without typing a tracking number, the label's own number is recorded; tracked postage stays required either way (ORD-06). | owner, 26 November 2026 (Decisions: Who pays postage) | `server/seller-label.ts`, `server/orders.ts`; `tests/seller-label.test.ts` | on server |
| ORD-19 | Where Relofted bought the postage label, the carrier's own tracking moves the order on. The carrier's first scan marks the order posted, even if the seller did not, so a parcel that was handed over is never refunded as "not posted". The carrier's delivery marks it delivered and starts the buyer's 48 hours to check the item. Only the carrier's own delivery counts: not a label that was merely made, and not a parcel Sendcloud has set to delivered without the carrier confirming it. Where the seller arranged postage, the buyer's confirmation and the existing time limits apply as before. | owner, 26 December 2026 (Q12: the 48 hours run from receipt as marked by postage tracking) | `label_posted` (`order_label_posted`), `server/parcel-tracking.ts`, `server/sendcloud.ts`, `server/orders.ts`; `tests/parcel-tracking.test.ts` | on server |

### Accounts and who may see or change what (ACC)

| ID | Rule | Proof | Enforced in | Status |
|---|---|---|---|---|
| ACC-01 | Only members who have confirmed their email can message. A buyer starts a conversation about a listing that is on sale; only the two people in it can write in it. | inherited | `favourites_messaging`; `tests/social-database.test.ts` | on server |
| ACC-02 | Limits against abuse: 10 new conversations an hour, 20 messages a minute, 5 conversation reports an hour, per member. | inherited | `favourites_messaging`; `tests/social-database.test.ts` | on server |
| ACC-03 | A member can block another. The two can then no longer message each other. Only the two of them can see the block, and only the one who made it can remove it. | inherited | `favourites_messaging`; `tests/social-database.test.ts` | on server |
| ACC-04 | A suspended or deleted member cannot list, message, save or report. Their orders already under way carry on. | owner, 25 December 2026 (Decisions: Support administrators) | `accounts_and_emails`; `tests/accounts.test.ts` | on server |
| ACC-05 | A member cannot delete their account while they have an order in progress or money still moving. | inherited | `server/account.ts`; `tests/account-rules.test.ts` | on server |
| ACC-06 | A seller who reaches 25 sales or £1,500 in a calendar year must give their tax details before they can take another order: legal name, date of birth (18 or over), address, and a National Insurance number or tax reference. | inherited | `legal_compliance`; `tests/legal-compliance.test.ts` | on server |
| ACC-07 | A seller's tax details can be read only by that seller and the server. | inherited | `legal_compliance`; `tests/legal-compliance.test.ts` | on server |
| ACC-08 | Delivery addresses are deleted 30 days after an order finishes. Conversations are deleted 2 years after their last message, unless a report about them or an order between the same people is still open. Orders are never deleted. | inherited | `server/retention.ts`, `legal_compliance`; `tests/retention.test.ts` | on server |
| ACC-09 | In a conversation, each of the two members is shown the other's display name and whether the club is still on sale, sold or withdrawn. Nothing else about the other member is shown: no email address, real name or address. | new, 25 December 2026 (plan task 26; the privacy notice already said members see each other's display name) | `server/conversation-details.ts`, `server/social.ts`; `tests/conversation-details.test.ts` | on server |
| ACC-10 | Photos of a reported problem are deleted 180 days after the order is settled (completed, cancelled or expired): the stored files and their records. A problem that is still open keeps its photos. | owner, 25 December 2026 (Decisions: Photos of a reported problem) | `server/retention.ts`; `tests/issue-photo-retention.test.ts` | on server |

### Admin powers (ADM)

| ID | Rule | Proof | Enforced in | Status |
|---|---|---|---|---|
| ADM-01 | Only the sign-in emails named in the `ADMIN_EMAILS` setting can open the Support screen. Everyone else gets "not found". | owner, 25 December 2026 (Decisions: Support administrators) | `server/admin.ts`; `tests/payments.test.ts` | on server |
| ADM-02 | A support administrator can decide a disputed order (pay the seller or refund the buyer), refund an order whose money is still held, take a listing off sale, suspend or restore a member, and pause or reopen buying. Each action is recorded. | owner, 25 December 2026 (Decisions: Support administrators) | `server/admin.ts`, `orders_escrow`, `support_and_clawback`, `accounts_and_emails`; `tests/payments.test.ts`, `tests/accounts.test.ts` | on server |
