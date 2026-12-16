# Going live: website form, enquiries inbox and client emails

This is how a firm starts taking real enquiries: the form on its own website, the emails to its enquiries inbox, and real emails to clients. It's a first version, so read **What this doesn't do yet** before a pilot.

Give each firm its own deployment, with `FIRM_ID` set to its folder in `firms/` and `LIVE_MODE=1`.

## What live mode changes

`LIVE_MODE=1` turns the demo into a firm's real system (`lib/live.js`):

- **The site is just the enquiry form.** `/` serves the form. The demo pages (staff view, simulated back office, missed-call demo) aren't served.
- **Settings come from the firm's folder only.** Anything a browser sends (settings, diary, connections, arrival time) is ignored.
- **The client only sees what a client should.** The follow-up questions, the 999 message and a thank-you. The fee-earner note, urgency reasons, conflict results and staff emails never reach the browser. The triage is re-run on the server, not taken from the browser.
- **Nothing is booked.** There's no live diary connection yet, so the agent doesn't book, and nobody gets a confirmation for a slot that only exists in a simulation. Clients get an acknowledgement, and staff book the call. (`LIVE_BOOKING=1` turns booking back on, but only once a real diary connector writes to the diary.)
- **Every enquiry is copied to the firm's intake inbox** (`INTAKE_NOTIFY_TO`, or the practice manager). The copy has the outcome, the note, what the agent sent, and the client's own words. Reply to it and the reply goes to the client. Until there's a database, this email (and the Google Sheet, if set up) is the record.
- **Email is held until you say so.** See "Client emails" below.

The guardrails don't change. The conflict check comes before anything else, emergencies go to a person, clients only get the firm's templates, and the safety net runs after every enquiry.

## 1. Client emails (outbound)

1. Create an account with **Resend** or **Postmark**. Both work, so pick one. If you use the same one for the inbox (step 3), there's one account to manage.
2. Verify the firm's domain with the provider. It gives you SPF and DKIM records for the firm's DNS. Without these, mail lands in spam. The firm's IT person or web host adds them.
3. Set:
   - `RESEND_API_KEY` or `POSTMARK_SERVER_TOKEN`
   - `EMAIL_FROM`, e.g. `Harbour & Co Solicitors <enquiries@harbourandco.co.uk>`
   - `EMAIL_REPLY_TO`: the firm's real enquiries inbox, so client replies reach staff
4. **Pilot first.** Set `EMAIL_REDIRECT_TO=you@tenet...`. Every email (client and staff) then goes to that address instead, with the real recipient shown at the top. In live mode, with neither `EMAIL_REDIRECT_TO` nor `EMAIL_GO_LIVE=1` set, nothing is sent at all. So a new deployment can't email a real client by mistake.
5. Check it: `npm run send-test-email -- you@yourdomain`. Only send it to an address you own.
6. When the firm has signed off the pilot, remove `EMAIL_REDIRECT_TO` and set `EMAIL_GO_LIVE=1`.

Every email carries `Auto-Submitted: auto-generated`, so most out-of-office replies don't answer it.

## 2. The form on the firm's website

The firm's web person pastes this where the form should go:

```html
<div id="tenet-intake"></div>
<script src="https://YOUR-DEPLOYMENT/embed.js" async
        data-privacy-url="https://www.yourfirm.co.uk/privacy"
        data-accent="#1d3557"></script>
```

- `data-privacy-url` links the firm's privacy notice from the consent line. It must be an `https://` address.
- `data-accent` is the button colour.
- `data-lang="cy"` opens it in Welsh. It also switches to Welsh by itself if someone writes in Welsh.

The form runs in a frame from the deployment, so it can't clash with the firm's site. The frame grows to fit the form. It loads nothing from third parties and sets no cookies. If a site builder won't allow scripts, use a plain frame: `<iframe src="https://YOUR-DEPLOYMENT/embed.html" style="width:100%;height:720px;border:0"></iframe>`.

Set `EMBED_ALLOWED_ORIGINS="https://www.yourfirm.co.uk https://yourfirm.co.uk"` so only the firm's site can show the form in a frame.

Spam: there's a hidden field that bots fill in and people don't (those are dropped silently), and a per-connection hourly limit (`RATE_LIMIT_PER_HOUR`). That limit is in memory, and there's no CAPTCHA yet.

## 3. The enquiries inbox (inbound)

The firm keeps its inbox exactly as it is. A rule sends a **copy** of each new email to an inbound address at the provider, which posts it to `https://YOUR-DEPLOYMENT/api/inbound-email`. The original never leaves the firm's inbox, so nothing depends on this system to be kept.

**Set up the provider**, either:

- **Postmark:** create an inbound stream and set its webhook to `https://YOUR-DEPLOYMENT/api/inbound-email?token=LONG-RANDOM-SECRET`. Set `INBOUND_SECRET` to the same secret. Postmark gives you an inbound address like `abc123@inbound.postmarkapp.com`.
- **Resend:** set up receiving on a domain or subdomain (e.g. `intake.yourfirm.co.uk`), and add a webhook for `email.received` pointing at `https://YOUR-DEPLOYMENT/api/inbound-email`. Set `RESEND_WEBHOOK_SECRET` to its signing secret (`whsec_...`). `RESEND_API_KEY` is needed too, to fetch the email body.

**Then forward from the firm's mailbox:**

- **Outlook / Microsoft 365:** add an inbox rule on the enquiries mailbox: *Apply to all messages → Redirect to* the inbound address. Use **Redirect**, not Forward. A forwarded email comes from the firm's own address, and the system ignores mail from the firm. Microsoft 365 blocks automatic forwarding outside the organisation by default. The firm's admin has to allow it for this mailbox: in Microsoft Defender, set the outbound anti-spam policy's *Automatic forwarding rules* to *On*, for this mailbox only. Without that, the rule silently does nothing.
- **Gmail / Google Workspace:** Settings → Forwarding → add the inbound address. Google sends a confirmation code to that address. Read it in the provider's inbound log (the system deliberately ignores it), and enter it. Then turn forwarding on with "keep Gmail's copy in the Inbox".

**Which emails the agent handles** (`lib/inbound.js`). The agent only takes a new email from a client. These stay in the firm's inbox for staff, untouched:

- out-of-office replies, bounces, mailing lists and no-reply senders
- mail from the firm's own domains (add any extra ones in `FIRM_EMAIL_DOMAINS`)
- replies to an existing conversation (`Re:`, or reply headers). A person should pick those up.
- the same email twice (providers retry), and more than 5 from one sender in an hour

For a new enquiry, the agent works from the subject and the body, with quoted text and signatures removed. A UK phone number in the body is picked up as well. The client isn't asked follow-up questions, so the note may have gaps, and the agent is told that. Otherwise it's the same triage, note, conflict check, acknowledgement and staff copy as the form. If anything fails, staff get the email with "could not be processed automatically", and the client gets nothing automatic.

**Test it with your own address, never a real firm's clients.** Send from a personal address to the firm's enquiries inbox while `EMAIL_REDIRECT_TO` is set, and check that the copy and the acknowledgement arrive at the pilot address.

## What this doesn't do yet

These need the next piece of work (server-side storage, staff login and scheduled runs):

- **No database.** Duplicate and per-sender checks are in memory, so they reset when the server restarts. A provider retry after a restart could send a second acknowledgement. It can't cause a booking, because live mode doesn't book.
- **No booking.** Staff book from the intake copy. A real diary connector (Outlook / Microsoft 365 calendar first, then Clio, LEAP or Osprey) comes next.
- **The conflict list** is still the folder's `conflict-records.json`. Real data has to come from the firm's case management system. Until it does, every hit is a prompt for a person to check, and a miss proves nothing.
- **Microsoft Graph.** Reading the mailbox directly through Microsoft Graph would avoid the forwarding setting, but it needs an Azure app registration and the firm's admin consent. A redirect rule is quicker for a pilot.
- **Attachments** on inbound emails aren't read. The original, with its attachments, is in the firm's inbox.
- **Welsh** wording on the form still needs a fluent speaker's check.

## Settings reference

| Variable | What it does |
|---|---|
| `LIVE_MODE=1` | Real firm: see above |
| `FIRM_ID` | Which folder in `firms/` |
| `RESEND_API_KEY` / `POSTMARK_SERVER_TOKEN` | Email provider (Resend wins if both are set) |
| `EMAIL_FROM` | Sender name and address, on a verified domain |
| `EMAIL_REPLY_TO` | Where client replies go (the firm's inbox) |
| `EMAIL_REDIRECT_TO` | Pilot: all mail goes here instead |
| `EMAIL_GO_LIVE=1` | Live mode: allow mail to real recipients |
| `INTAKE_NOTIFY_TO` | Where the copy of every enquiry goes (default: practice manager) |
| `INBOUND_SECRET` | Token for the Postmark or generic inbound webhook |
| `RESEND_WEBHOOK_SECRET` | Signing secret for Resend's inbound webhook |
| `FIRM_EMAIL_DOMAINS` | Extra domains to treat as the firm's own (comma-separated) |
| `EMBED_ALLOWED_ORIGINS` | Sites allowed to show the form (space-separated) |
| `LIVE_BOOKING=1` | Allow booking in live mode (only with a real diary connector) |
