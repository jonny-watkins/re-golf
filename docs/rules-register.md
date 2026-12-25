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

## Rules

| ID | Rule | Proof | Enforced in | Status |
|---|---|---|---|---|
| | | | | |
