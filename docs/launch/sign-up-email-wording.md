# Wording for the sign-up and password emails

Supabase sends two emails for Relofted: one to confirm a new member's email
address and one to reset a password. Both still use Supabase's default
wording (owner action O4). This is Relofted wording to paste in.

**Where:** Supabase, the project, Authentication, Emails, Templates. Do it in
the development project first, sign up on the test site to see it arrive,
then do the same in the live project (`GO_LIVE.md` step 1).

Leave `{{ .ConfirmationURL }}` exactly as written: Supabase replaces it with
the member's own link. The emails are plain, like the ones the site sends,
because plain emails are less often put in spam (plan task 20).

The other templates on that screen (invite, magic link, change of email
address, reauthentication) are not used by Relofted and can stay as they are.

## Confirm sign up

**Subject**

```
Confirm your email address for Relofted
```

**Message body**

```html
<p>Hello,</p>
<p>Thanks for joining Relofted, the marketplace for second-hand golf clubs.</p>
<p>Please confirm this is your email address:</p>
<p><a href="{{ .ConfirmationURL }}">Confirm my email address</a></p>
<p>Once you have confirmed, you can list, message sellers and buy.</p>
<p>If you did not create a Relofted account, you can ignore this email and nothing will happen.</p>
<p>Relofted<br>support@relofted.co.uk</p>
```

## Reset password

**Subject**

```
Reset your Relofted password
```

**Message body**

```html
<p>Hello,</p>
<p>We were asked to reset the password for your Relofted account.</p>
<p><a href="{{ .ConfirmationURL }}">Choose a new password</a></p>
<p>The link works once and stops working after a short time. If it has stopped working, ask for a new one from the sign-in window.</p>
<p>If you did not ask for this, you can ignore this email. Your password stays the same.</p>
<p>Relofted<br>support@relofted.co.uk</p>
```

## Before launch

- Supabase's own email service is for testing only and sends very few emails
  an hour. `GO_LIVE.md` step 1 sets up the site's email provider for these
  two emails as well, so they come from a relofted.co.uk address.
- A company's emails must show its registered name, number and registered
  office. Add them under "Relofted" in both emails once the company details
  are final: [Relofted Ltd, company number, registered office].
