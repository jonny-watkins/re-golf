# Online Safety Act: illegal content risk assessment (draft)

**Draft by the developer, 25 December 2026. Not legal advice.** The owner must
read, correct, sign and date it, and review it at least once a year and before
any big change to the service. Ofcom publishes the guidance this follows
("Risk Assessment Guidance and Risk Profiles"); check the draft against the
current version before signing.

| | |
|---|---|
| Service | Relofted (relofted.co.uk), run by Relofted Ltd |
| Kind of service | User-to-user: members post listings and send each other messages |
| Size | New. Fewer than 100 members expected in the pilot; far below Ofcom's "large service" line of 7 million UK users a month |
| Who is responsible | The owner (director of Relofted Ltd) |
| Assessed by | [name], [date] |
| Next review | [date, within 12 months], or sooner if the service changes |

## 1. What members can do on Relofted

Everything below is how the app works today; the rule numbers are in
`docs/rules-register.md`.

- **Listings.** A member writes a name, brand, description (up to 2,000
  characters) and adds up to six photos. Listings are public. Only golf clubs,
  golf balls and small golf accessories can be listed (LIST-03).
- **Messages.** A buyer can message a seller about a listing that is on sale.
  Messages are plain text, up to 2,000 characters, between two members only
  (ACC-01). No photos, files, voice or video. No group chats.
- **Reviews.** One short review per completed order.
- **Photos of a problem.** Buyer and seller can each add up to four photos to
  a reported problem on their own order. Only they and support can see them.
- **Not offered:** public profiles beyond a display name, following,
  comments, live streaming, searching for members, anonymous posting,
  encrypted messages, or recommending content to people.

Members must confirm an email address before they can list, message or report.
The terms require members to be 18 or over and in the UK. Age is not checked
(see the children's access assessment).

## 2. What is already in place to reduce risk

- **Reporting.** Every listing has "Report this listing" (reasons: counterfeit,
  stolen, prohibited, misleading, scam, other) (LIST-10). Every conversation
  can be reported. Reports appear on the Support screen.
- **Blocking.** A member can block another; the two can no longer message
  (ACC-03).
- **Taking down.** A support administrator can take a listing off sale and
  suspend a member, with a reason, and each action is recorded (ADM-02). A
  suspended member cannot list, message or report (ACC-04).
- **Limits.** 10 new conversations an hour, 20 messages a minute and 5 reports
  an hour per member (ACC-02), and a limit on requests per visitor.
- **Photos.** The server checks each upload is a real image and strips hidden
  details such as location (LIST-06).
- **Payment stays on the site.** Buyers pay through Stripe; the terms forbid
  paying outside Relofted, which removes the commonest fraud.
- **Sellers confirm** they are private individuals (LIST-09) and that each
  item is genuine and not damaged (LIST-11).
- **Terms.** Section 8 says what is not allowed, how to report it and how to
  complain; section 9 says what Relofted may do.
- **Records.** Conversations are kept for 2 years, so a report can be looked
  into (ACC-08).

## 3. The risk of each kind of illegal content

Ofcom lists 17 kinds of priority illegal content. For each: how likely it is
on a service like this, how bad it would be, and the level that follows.
"Low" means possible but unlikely and limited by how the service works.

| Kind of illegal content | Likelihood here | Why | Risk |
|---|---|---|---|
| Fraud and financial offences | Possible | The main risk for any marketplace: fake listings, asking to be paid off the site, non-delivery. Reduced by held payments, tracked postage, reporting and private-seller checks. | **Medium** |
| Sale of stolen goods (proceeds of crime) | Possible | Second-hand goods of some value. Reduced by reports, records of each seller and Stripe's identity checks on sellers before payout. | **Medium** |
| Counterfeit goods (intellectual property; not one of the 17, recorded because it matters here) | Possible | Replica clubs exist. Reduced by the seller's confirmation, reports, and take-down. A photo check is planned (plan task 24). | **Medium** |
| Harassment, stalking, threats and abuse | Unlikely | One-to-one text messages between strangers about a sale. Reduced by blocking, reporting, limits and suspension. | Low |
| Hate offences | Unlikely | Could appear in a message or listing text. Same measures. | Low |
| Child sexual abuse material | Very unlikely | Photos are public listing photos of golf equipment; messages are text only, so images cannot be sent privately. | Low |
| Grooming and child sexual exploitation | Very unlikely | No search for members, no profiles, no private images; contact only about a listing. The service is for adults. | Low |
| Terrorism | Very unlikely | Nothing about the service lends itself to it. | Low |
| Intimate image abuse and extreme pornography | Very unlikely | The only public images are listing photos, reportable and removable. No private images. | Low |
| Sexual exploitation of adults | Very unlikely | No services can be listed. | Low |
| Drugs and psychoactive substances | Very unlikely | Categories are fixed to golf equipment. | Low |
| Firearms, knives and other weapons | Very unlikely | Categories are fixed to golf equipment. | Low |
| Encouraging or assisting suicide or serious self-harm | Very unlikely | No public discussion space. | Low |
| Human trafficking and unlawful immigration | Very unlikely | No services, jobs or travel can be listed. | Low |
| Controlling or coercive behaviour | Very unlikely | Contact is between strangers about a sale; blocking is available. | Low |
| Foreign interference and false communications | Very unlikely | No public discussion space, no reach. | Low |
| Animal cruelty | Very unlikely | No relevant content can be listed. | Low |

**Overall:** a low-risk service, with three medium risks that are the normal
risks of a second-hand marketplace: fraud, stolen goods and counterfeits.

## 4. What Relofted will do about the medium risks

| Action | Who | Status |
|---|---|---|
| Check the Support screen for reports once a day for the first two weeks, then at least three times a week (Decision "Who checks Support") | Owner | From launch |
| Act on a report of illegal content promptly: take the listing off sale or suspend the member, and tell the member why | Owner | In place |
| Keep buying able to be paused at once from the Support screen | Owner | In place |
| Report suspected fraud to Action Fraud, and suspected stolen goods to the police, and keep the records | Owner | [confirm] |
| Add an automated photo check that flags possible counterfeits to support (plan task 24) | Developer | After the pilot |
| Name one person responsible for online safety and for complaints | Owner | [name] |
| Review this assessment before adding photos or links to messages, public profiles, or any new category of goods | Owner | Standing rule |

## 5. Still to settle

- [ ] The named responsible person, and their signature and date.
- [ ] Confirm with the adviser which of Ofcom's codes of practice measures
      apply to a small, low-risk service, and that the above covers them.
- [ ] Confirm the date by which a new service must have this record.
- [ ] Decide where the signed copy and its yearly reviews are kept.
