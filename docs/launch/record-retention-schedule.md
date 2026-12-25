# How long Relofted keeps each kind of record (draft)

**Draft by the developer, 25 December 2026, for the legal adviser's review**
(owner action O6 in the plan). It lists what the app does today, so the
privacy notice (`public/privacy.html`, "How long we keep it") can be checked
against it. Where nothing deletes a record yet, it says so.

## Deleted automatically by the app

The server runs a clean-up a few times a day (`server/retention.ts`).

| Record | Kept for | What deletes it | Rule |
|---|---|---|---|
| Delivery address on an order | 30 days after the order finishes | The clean-up | ACC-08 |
| Return address a seller gives | Until the problem is settled | A database rule, at once | none yet |
| Prepaid return label a seller uploads | Until the problem is settled | A database rule, at once | none yet; proved in `tests/returns.test.ts` |
| Photos of a reported problem | 180 days after the order is settled | The clean-up | ACC-10 |
| Messages and conversations, and reports about them | 2 years after the conversation's last message, unless a report about it or an order between the two is still open | The clean-up | ACC-08 |
| Emails the site has sent (the stored copy, with the member's address) | 30 days after sending | The clean-up | none yet |
| Stripe's event reference numbers (kept only to spot repeats) | 90 days | The clean-up | none yet |
| Listing photos of a deleted listing or account | Removed from storage soon after | The photo clean-up queue | LIST-06 |

## Deleted when the member asks

| Record | What happens |
|---|---|
| Account: display name, listings, photos, saved items, addresses | Removed when the member deletes their account, which is refused while an order is in progress (ACC-05). The sign-in email is removed and the Stripe payout account is closed. |
| Messages the member sent | Stay visible to the other person, shown as from a "Deleted member", until the 2 years above. **For the adviser** (O6). |

## Kept, with nothing deleting them yet

| Record | The privacy notice says | What the app does | To do |
|---|---|---|---|
| Orders, payments, refunds, payouts | 6 years after the end of the financial year | Never deleted | Fine for the first six years. A deletion job is needed before the first records reach that age. |
| Seller tax details (name, date of birth, address, tax reference) | 6 years after the year they were reported | Never deleted | The same. |
| Reports of a listing | Not stated | Never deleted | **Choose a period and state it.** Suggested: 2 years after the report is closed, to match messages. |
| The record of what support did and why | Not stated | Never deleted | Suggested: keep with the order, 6 years. |
| The time a seller confirmed they are a private seller, and that an item is genuine | Not stated | Kept with the account and the listing | Covered by "Account, listings": until the account is deleted. |

## Held by others for Relofted

| Record | Who holds it | Period |
|---|---|---|
| Card details, sellers' identity and bank details | Stripe | Stripe's own periods; Relofted never holds them |
| Emails members send to support | The support mailbox (today a forwarding address into a personal Gmail; `LEGAL_REVIEW.md` says to move to a business mailbox before launch) | The privacy notice has a gap: "[period, e.g. 2 years]". Nothing deletes them automatically. |
| Reports of server faults | Sentry, once set up (owner action O7). The app removes email addresses and keys before sending. | [Check the period in Sentry's settings; 90 days is usual] |
| Server logs | Render | [Check Render's log retention for the chosen plan] |
| Database backups | Supabase | [Check the backup period of the paid plan; a deleted record can live on in a backup until then] |

## Questions for the adviser

1. Is 6 years the right period for orders and tax details, and from when?
2. How long should listing reports and support's action records be kept?
3. Is it acceptable that a deleted member's messages stay visible to the
   other person for up to 2 years, as from a "Deleted member"?
4. Is 180 days right for photos of a reported problem? It was chosen to
   outlast the 120 days a buyer usually has to dispute a card payment.
5. What period for emails to support?
