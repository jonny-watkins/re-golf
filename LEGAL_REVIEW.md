# Legal review: terms, privacy notice, buyer protection

First-pass review of `public/terms.html`, `public/privacy.html` and `public/buyer-protection.html` against UK law, done 20 Nov 2026 by the developer (Claude). **This is not legal advice.** It fixes what could be fixed in the wording, and narrows what a qualified adviser needs to look at to the specific questions in section 4, so the paid review is short.

**[J]** Jonny. **[D]** developer. **[A]** legal adviser.

## 1. Biggest risks (sort these before taking real money)

1. **Holding buyers' money may be a regulated payment service.** [A], plus confirmation from Stripe.
   Relofted takes the buyer's payment into its own Stripe balance and later pays the seller ("separate charges and transfers"). Receiving money from one person in order to pay it to another can be a regulated payment service under the Payment Services Regulations 2017. Marketplaces usually rely on the "commercial agent" exclusion. The FCA reads that exclusion narrowly, though, and it is hard to rely on where the platform acts for *both* buyer and seller, as Relofted does when deciding disputes. Ask Stripe which model it expects for a UK marketplace with held funds and buyer protection, and have the adviser confirm. The alternative is to restructure the flow, for example so the platform is clearly the agent of the seller only, or to use a Stripe product where Stripe carries the regulated activity. Until this is settled, the drafts say "collect and hold … through our payment provider" and avoid words like "escrow", "safeguarded" or "held safely".

2. **Online Safety Act 2023.** [J] with [A]
   Messages and listings make Relofted a "user-to-user service". Before launch you must complete and keep records of an **illegal content risk assessment**, plus a **children's access assessment**. The site is 18+ but doesn't check age, so record the reasoning. You must also have a way for users to report illegal content, and a complaints route. The terms now cover reporting and complaints (section 8). The risk assessment is a document you write; Ofcom publishes guidance and templates, and I can draft it for you.

3. **HMRC platform reporting.** [D]/[J]
   Under the Platform Operators (Due Diligence and Reporting Requirements) Regulations 2023, Relofted must collect sellers' name, address, date of birth and tax reference (NI number or UTR). It must report sellers above the threshold to HMRC each January (the threshold is 30 or more sales, or more than about €2,000 in a calendar year) and send each reported seller a copy. Stripe collects some identity data, but probably not the NI number, and Relofted can't read Stripe's copy for this purpose anyway. **[D] task:** a seller tax-details form, triggered before a seller crosses the threshold, plus the yearly report. The terms and privacy notice now describe this.

4. **Private sellers only.** [J] decision recorded; [D] task.
   Under the Digital Markets, Competition and Consumers Act 2024 (DMCCA), a marketplace must tell buyers whether the seller is a trader. Traders also owe buyers full consumer rights: the 14-day cancellation right, satisfactory quality, and so on. The drafts now say every seller is a private individual, sellers confirm they aren't trading, and traders aren't allowed. **[D] tasks:**
   - a "I'm selling my own items, not as a business" confirmation at listing time;
   - "Private seller" shown on each listing and at checkout.

## 2. What I changed in the drafts

| Page | Change | Why |
|---|---|---|
| Terms §1, Privacy | Company details placeholders, VAT, support@relofted.co.uk | Companies Act trading disclosures and E-Commerce Regulations 2002 require name, number, registered office and an email on the site |
| Terms §2, §4, §5, Buyer page | Private-seller-only rule, seller declaration, clear statement of which buyer rights don't apply | DMCCA trader disclosure; avoids misleading buyers about their rights |
| Terms §4 | Item must match its description (Sale of Goods Act 1979 s.13 applies to private sellers too) | Accurate; supports refunds for "not as described" |
| Terms §4 | Item is at the seller's risk until delivered | Matches the refund-for-lost-parcel promise; the old "not responsible for loss in transit" contradicted the buyer page |
| Terms §4 | Real Stripe agreement links in place of the placeholder | Required for Connect platforms |
| Terms §4, Privacy, Buyer page | HMRC seller reporting explained | Legal obligation; transparency |
| Terms §5 | The buyer protection fee is described as a service from Relofted that starts at the buyer's request and is refunded with the order | The fee is a contract between Relofted (a business) and a consumer, so consumer contract rules apply to it (see 4.3) |
| Terms §6, Buyer page | Warning to report a missing parcel before the 10-day "treated as delivered" point | Without it a buyer with a lost parcel could lose protection without realising |
| Terms §6 | Support decisions "fair and reasonable"; small claims mentioned; chargeback recovery only where the seller was at fault | Fairness under Consumer Rights Act 2015 Part 2 |
| Terms §7 (new) | Reviews policy | DMCCA bans fake reviews and requires reasonable steps to prevent them; the app already limits reviews to completed orders, once each |
| Terms §8 | Illegal content, reporting, appeals | Online Safety Act |
| Terms §9 | Tell users why action was taken | Fairness; Online Safety Act complaints |
| Terms §10 | Liability section drafted in standard consumer form | Was a placeholder; you can't exclude liability for death/injury, fraud or statutory rights (CRA s.31, s.57, s.65) |
| Terms §11 | 30 days' notice of significant changes; right to leave | One-sided change clauses are likely unfair against consumers |
| Terms §12 | Scotland and Northern Ireland consumers keep local courts and laws | Required for UK-wide consumer terms |
| Terms §13 | Complaint timescales | Needed to make the complaints route real |
| Privacy | Legal basis for each purpose; tax data; support emails; no solely automated decisions; children; changes | UK GDPR Articles 13–14 transparency |
| Privacy | Retention filled in: orders 6 years, addresses **30 days** (matches the app's clean-up job) | Must match what the system actually does |
| Privacy | Complaint acknowledged within 30 days | Data (Use and Access) Act 2025 complaints duty |
| Privacy | Cookies: strictly necessary only, no consent banner needed; Stripe's own cookies mentioned | PECR |
| Buyer page | "Holding your money safely" → "holding your payment until the order is complete" | Avoids implying regulated safeguarding (see 1.1) |

## 3. What's still needed

**[J] details to fill in** (search the pages for `[`):
- company name: **Relofted Ltd** (filled in); number and registered office address (legally required on the site); VAT number if registered;
- the support email provider (currently free forwarding, see below);
- complaint timescales: I suggested 2 working days to acknowledge and 14 days to reply;
- support-email retention: I suggested 2 years (message retention is now set at 2 years and built);
- the date, on publication.

**[J] actions:**
- Pay the **ICO data protection fee** (most small companies are tier 1) and put the registration number in the privacy notice.
- **Support inbox:** customer emails currently land in a personal Gmail via forwarding. That's acceptable while testing, but before launch move to a business mailbox (e.g. Google Workspace) with two-step sign-in, so customer data isn't held in a personal account.
- **Online Safety Act** risk assessments (see 1.2).
- **Return postage** decision (see 4.4).

**[D] tasks from this review: built 20 Nov 2026** (migration `20261120100000_legal_compliance.sql`, tested in `tests/legal-compliance.test.ts`; needs the migration applied and a deploy before it is live):
- [x] Private-seller declaration: a required tick-box on a seller's first listing, with its time kept on the profile. "Private seller" shows on every listing, and checkout says the buyer is buying from a private seller.
- [x] Seller tax details and HMRC reporting: sellers enter name, date of birth, address and NI number or UTR in Orders. Once a seller reaches 25 sales or £1,500 in a calendar year, they can't take new orders until they've done this. That's ahead of the legal threshold, so the details are already in hand when it's crossed. `npm run platform:report` produces the yearly figures by quarter and can email each reported seller their copy. Submitting to HMRC is still done through HMRC's service.
- [x] "Report this listing" on every listing; the reports appear on the Support screen with "Take listing off sale".
- [x] Conversations are deleted 2 years after their last message, unless an order or report about them is still open (daily clean-up job).
- [x] Company details in the site footer: "Relofted Ltd" now. Company number and registered office appear once `COMPANY_NUMBER` and `REGISTERED_OFFICE` are set.
- [x] Checkout acknowledgement: the buyer ticks that buyer protection starts when they pay, and the time is kept on the order.

**[D] provider facts for the privacy notice's transfers paragraph** (to confirm in each provider's data processing agreement before launch):

| Provider | Role | Location / safeguard to confirm |
|---|---|---|
| Stripe | payments; also its own controller | UK/EU entities; US transfers under its DPA |
| Supabase | database, sign-in, photos | production project should be in London or the EU (UK adequacy covers the EEA) |
| Render | hosting | Frankfurt (EU), covered by UK adequacy for the EEA |
| Resend | outgoing email | US company; check its UK transfer mechanism (Data Privacy Framework UK Extension or IDTA/Addendum) |
| Sendcloud | postage labels and tracking (planned) | Dutch company (EEA, covered by UK adequacy); check where carrier data goes and its DPA |
| Sentry | records server faults (technical details and order references; no names, addresses or messages) | US company; choose the EU (Germany) data region when the account is made, and check its DPA |
| ImprovMX / mailbox provider | incoming support email | check location and DPA; replace with a business mailbox before launch |

## 4. Questions for the adviser

Keep the paid review to these, plus a read-through of the three pages.

1. **Payment services (most important).** Does collecting buyers' payments into Relofted's Stripe balance and paying sellers after delivery, with Relofted deciding disputes, need FCA authorisation or registration? Can the commercial agent exclusion apply? If not, what structure would you recommend?
2. **Liability (Terms §10).** Is the drafted wording fair and enough? Should there be a cap?
3. **Buyer protection fee and cancellation.** The fee pays for a service from Relofted to a consumer, so the Consumer Contracts Regulations 2013 apply. Is the 14-day cancellation right for that service handled correctly by the service starting at the buyer's request and the fee being refunded when an order is cancelled? Is a checkout acknowledgement needed? What pre-contract information is required?
4. **Return postage and partial refunds.** Decision recorded [J], built 26 Nov 2026: the buyer pays return postage unless the seller chooses to pay by uploading a prepaid return label; the seller may instead offer a partial refund, which the buyer may accept (keeping the item, with the same share of the buyer protection fee refunded) or decline. Is it fair (Consumer Rights Act 2015 Part 2) for the buyer to pay return postage by default, including when support later finds the item was not as described? Should support be able to award return postage in that case?
5. **Dispute decisions.** Is "our decision settles what happens to the payment we hold, without affecting your other legal rights" enough?
6. **Online Safety Act.** Are the terms' reporting and complaints sections enough? Are there any duties beyond the illegal content risk assessment and children's access assessment for a service this size?
7. **Alternative dispute resolution.** Is naming a provider worthwhile?
8. **Platform reporting.** Is the planned approach right: collect tax details before a seller reaches the threshold, report each January, and send the seller a copy?

## 5. Not covered here

Trade mark clearance for "Relofted", insurance, the company's own tax/VAT position, and employment matters.
