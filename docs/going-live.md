# Going live: website form, enquiries inbox and client emails

This is how a firm starts taking real enquiries: the form on its own website, the emails to its enquiries inbox, and real emails. Read **What this doesn't do yet** before a pilot.

Give each firm its own deployment in live mode. Set up the database, staff logins and conflict list first: see "Setting up a pilot" in the [README](../README.md). Live mode is on whenever `DATABASE_URL` is set. (`LIVE_MODE`, in earlier drafts, is gone.)

## What happens to an enquiry

1. The client's own words and details are saved to the database, before any AI runs.
2. The server runs the triage, writes the note and starts the agent: conflict check, alerts, message to the client. Nothing the browser sends is trusted except the client's own words and contact details.
3. Staff are emailed the note. It goes to `INTAKE_NOTIFY_TO` if set, otherwise to the head of the department. Possible conflicts, emergencies and work outside the firm's areas go to the practice manager. The email leaves out the client's own words and any conflict details, and links to the back office for those.
4. Any message to the client waits in the back office's **To approve** tab. A member of staff sends it as it is, or declines it and replies themselves. Nothing goes to a client without this, and no setting turns it off.
5. The client sees a thank-you, and nothing about urgency, conflicts or the note.

**If something fails**, the matter stays in the register as "Needs review" and the practice manager is emailed to reply by hand. The same happens if `ANTHROPIC_API_KEY` is missing: the demo's keyword triage is never used on real people. `/api/health` shows `"ai": false` in that case.

**Nothing is booked.** There's no live diary connection yet, so staff book the call. (`LIVE_BOOKING=1` lets the agent book into the back office's own diary. Only use it if staff really work from that diary.)

## 1. Emails (outbound)

1. Create an account with **Resend** or **Postmark**. Both work, so pick one. If you use the same one for the inbox (step 3), there's one account to manage.
2. Verify the firm's domain with the provider. It gives you SPF and DKIM records for the firm's DNS. Without these, mail lands in spam. The firm's IT person or web host adds them.
3. Set:
   - `RESEND_API_KEY` or `POSTMARK_SERVER_TOKEN`
   - `EMAIL_FROM`, e.g. `Harbour & Co Solicitors <enquiries@harbourandco.co.uk>`
   - `EMAIL_REPLY_TO`: the firm's real enquiries inbox, so client replies reach staff
4. **Pilot first.** Set `EMAIL_REDIRECT_TO=you@tenet...`. Every email (client and staff) then goes to that address instead, with the real recipient shown at the top. With neither `EMAIL_REDIRECT_TO` nor `EMAIL_GO_LIVE=1` set, nothing is sent at all. So a new deployment can't email a real client by mistake.
5. Check it: `npm run send-test-email -- you@yourdomain`. Only send it to an address you own.
   Staff notes and approved client messages both follow this setting.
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

Set `EMBED_ALLOWED_ORIGINS="https://www.yourfirm.co.uk https://yourfirm.co.uk"` to let the firm's site show the form in a frame. Until it's set, no other site can. The back office can never be shown in a frame.

Spam: there's a hidden field that bots fill in and people don't (those are dropped silently), and a per-connection hourly limit (`RATE_LIMIT_PER_HOUR`), kept in the database. There's no CAPTCHA yet.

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

For a new enquiry, the agent works from the subject and the body, with quoted text and signatures removed. A UK phone number in the body is picked up as well. The client isn't asked follow-up questions, so the note may have gaps, and the agent is told that. Otherwise it goes through the same steps as the form.

**Test it with your own address, never a real firm's clients.** Send from a personal address to the firm's enquiries inbox while `EMAIL_REDIRECT_TO` is set, and check that the copy and the acknowledgement arrive at the pilot address.

## What this doesn't do yet

- **No booking.** A real diary connector (Outlook / Microsoft 365 calendar first, then Clio, LEAP or Osprey) comes next.
- **Slow approvals mean slow replies.** The acknowledgement waits for a person too, including out of hours. An emergency on the form shows the 999 message on screen straight away, but someone who emails the inbox sees nothing until staff act.
- **No text messages.** There's no SMS provider, so the text to the on-call solicitor about an out-of-hours emergency is only simulated. During a pilot, out-of-hours emergencies reach the firm by email only.
- **The scheduled agents** (document chasing, progress updates, follow-up) write to the back office's Inbox and don't send email.
- **The conflict list** is only as good as the last import. A miss proves nothing, and a hit is a prompt for a person to check.
- **Microsoft Graph.** Reading the mailbox directly through Microsoft Graph would avoid the forwarding setting, but it needs an Azure app registration and the firm's admin consent. A redirect rule is quicker for a pilot.
- **Attachments** on inbound emails aren't read. The original, with its attachments, is in the firm's inbox.
- **Welsh** wording on the form still needs a fluent speaker's check.

## Settings reference

| Variable | What it does |
|---|---|
| `DATABASE_URL` | Turns live mode on (README) |
| `ANTHROPIC_API_KEY` | Needed for triage. Without it every enquiry waits for a person |
| `APP_URL` | The deployment's address, for links in staff emails (Vercel's own address is used if unset) |
| `FIRM_ID` | Which folder in `firms/` |
| `RESEND_API_KEY` / `POSTMARK_SERVER_TOKEN` | Email provider (Resend wins if both are set) |
| `EMAIL_FROM` | Sender name and address, on a verified domain |
| `EMAIL_REPLY_TO` | Where client replies go (the firm's inbox) |
| `EMAIL_REDIRECT_TO` | Pilot: all mail goes here instead |
| `EMAIL_GO_LIVE=1` | Allow mail to real recipients |
| `INTAKE_NOTIFY_TO` | Send every staff note here (default: head of department, or practice manager) |
| `INBOUND_SECRET` | Token for the Postmark or generic inbound webhook |
| `RESEND_WEBHOOK_SECRET` | Signing secret for Resend's inbound webhook |
| `FIRM_EMAIL_DOMAINS` | Extra domains to treat as the firm's own (comma-separated) |
| `EMBED_ALLOWED_ORIGINS` | Sites allowed to show the form (space-separated) |
| `LIVE_BOOKING=1` | Let the agent book into the back office's diary |
