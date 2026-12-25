# Commit review checklist

Every commit is reviewed by a separate model before it is made. The reviewer
sees only the staged changes, not the author's reasoning. This checklist is
shared by every AI tool and by humans.

Block the commit if any of these is true:

1. **Secrets** – an access key, token, password, private key, payment provider
   key, webhook secret or `.env` file is added, or appears in the commit
   message.
2. **Real people's data** – real names, emails, addresses, phone numbers,
   messages or payment details are added, in code, fixtures, tests or docs.
3. **Broken rollback** – a change to stored data (database records, listings,
   orders) that the previous release could not read. Data changes must keep
   working with the previous release.
4. **Security regression** – a server route loses its sign-in or permission
   check; a listing, order, message or payout can be read or changed by a user
   it does not belong to; user-supplied text reaches the page without
   escaping; an amount of money is trusted from the browser instead of being
   calculated on the server; or a payment provider's webhook is accepted
   without checking its signature.
5. **Production deployment** – the change lets production be deployed or
   changed other than by the route the plan's Decisions table names.
6. **Clear bug** – the change obviously does not do what the commit says, or
   breaks something else it touches.
7. **Missing tests** – behaviour changes in application code without a test,
   unless the commit explains why one isn't possible.
8. **A rule changed without its proof** – a business rule is added or changed
   on the server without a test that names the rule's register ID, or browser
   code decides a rule of its own instead of asking the server. The register
   row may be updated in a later commit of the same pull request.

Do not block for style, naming or preferences. Mention them briefly if useful.
