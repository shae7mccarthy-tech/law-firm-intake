# AI intake agent for high-street law firms

Small law firms get website enquiries that can be vague, emotional or urgent. Someone has to read each one, work out which department it belongs to, spot whether there's a deadline, chase the missing facts and pass it to a fee earner. It's slow, and an urgent matter like a dismissal with a short tribunal time limit can sit in an inbox for days.

This app does the first pass automatically:

1. **The client describes their problem** in their own words on the firm's website.
2. **AI triage** sorts it into a practice area, sets an urgency level (with reasons) and asks up to three follow-up questions that fill the gaps a fee earner would need.
3. **A fee-earner note** is written covering parties for the conflict check, key facts, key dates, risk flags, the recommended next step and questions for the first call.
4. **The agent acts on it by itself.** It runs a conflict check, books a consultation in the right team's diary, alerts the head of department if the matter is urgent, emails the client a confirmation and records the matter. If something's wrong, such as a possible conflict or someone in danger, it stops and hands over to a person.

The client never gets legal advice from the AI. They get an acknowledgement telling them who will contact them and roughly when. Out-of-scope matters (criminal, immigration) are recognised and handled separately. If someone may be in danger, they're told to call 999.

**Live demo:** https://law-firm-intake-two.vercel.app · **Demo video:** _add link_

![screenshot](docs/screenshot.png)

## The agent

Steps 1–3 are a fixed pipeline. Step 4 is an agent. Claude gets a goal ("get this enquiry to the right solicitor, booked in, safely") and a set of tools. It then decides which actions to take, in what order, based on what each action returns.

| Tool | What it does |
|---|---|
| `check_conflicts` | Screens the client and other parties against the firm's existing clients and the other side on live matters |
| `get_available_slots` / `book_consultation` | Finds and books an initial consultation in the department's diary (urgent matters only see the next two working days) |
| `alert_fee_earner` | Emails the head of department with why it needs looking at today |
| `send_client_message` | Emails the client using an approved template |
| `create_matter` | Records the enquiry and its outcome in the firm's intake sheet |
| `escalate_to_human` | Hands the enquiry to the practice manager |

![agent actions](docs/screenshot-agent.png)

### Guardrails are in code, not just the prompt

The prompt tells the agent the rules, but a prompt can be ignored. Each tool enforces its own rules and refuses if the agent tries to break them. The agent sees the refusal and has to adjust.

- **No booking before the conflict check, and none through a conflict.** The conflict check also scans the enquiry text itself, so a name the model missed is still caught.
- **The conflict check is role-aware.** Acting against an existing client, or for the other side on a live matter, is flagged. A new client suing the same company the firm is already suing is not a conflict, so it's only noted for the fee earner.
- **No free text to clients.** The agent can only pick a template and, for documents, choose from a fixed list. Nothing it sends can drift into legal advice.
- **Emergencies never go in the diary.** They go to a person.
- **A safety net runs after every run.** If the agent stopped early or the AI API failed, code makes sure the conflict check ran, urgent matters were alerted, the client was acknowledged and the matter was recorded. Anything it does is marked "safety net" in the staff view and counted in the evals, so a gap in the agent's behaviour is visible rather than hidden.

- **The record has to match reality.** The matter can't be logged as "consultation booked" unless something was actually booked.
- **Hosting time limit.** Vercel stops a function at 60 seconds. The agent works to a 50-second budget, and if it runs short, it stops and lets the safety net finish, so a slow run never ends with nothing recorded.

Every action goes into an audit trail, shown in the staff view.

## One folder per firm

Everything specific to a firm lives in its own folder in [`firms/`](firms/README.md): its people, practice areas, documents to ask for and chase, urgency phrases, email wording in English and Welsh, progress-update wording, complaints handler and deadline, office hours and on-call contact. The agent and its guardrails stay in code and are the same for every firm. Setting up a firm means copying a folder, filling it in and running `npm run check-firm -- <firm-id>`. Each file goes through the same checks as the Settings tab, so a mistake falls back to a safe default instead of weakening a guardrail. `FIRM_ID` picks the folder (default `harbour-and-co`, the demo firm).

## Welsh-language enquiries

Enquirers can pick **Cymraeg** on the form, or just write in Welsh: the form notices and switches to Welsh by itself. From then on the client side is in Welsh: the follow-up questions, the 999 safety message, the thank-you message and every email. Emails go out in Welsh first with the English underneath, as is usual in Wales, and the "not legal advice" footer and duty solicitor line are added in both languages by code.

Staff always work in English. The fee-earner note, alerts and escalations are in English, and the note shows the client's own Welsh words (quoted exactly by code, not by the AI) beside an English translation, with a reminder to offer a Welsh-speaking fee earner if the firm has one. Guardrails are the same in both languages.

Detection is a word check in `lib/language.js` (it ignores Welsh place and people names in English enquiries). The Welsh wording was written without a native speaker: **have a fluent Welsh speaker check `lib/language.js` and the form text in `index.html` before real clients see it.** Firms can edit the English email wording in Settings. Each firm's Welsh email wording and Welsh names for its areas and documents live in its folder (`firms/<firm-id>/emails/cy/` and `welsh.json`).

## Taking real enquiries

Everything above runs as a public demo. A real firm gets its own deployment in [live mode](#live-mode-a-database-staff-login-and-scheduled-agents), and [docs/going-live.md](docs/going-live.md) covers how enquiries reach it and how emails go out:

- **The form on the firm's own website.** Two lines of HTML (`embed.js`) put the enquiry form in a frame on the firm's site. The client only sees the follow-up questions, the 999 message and a thank-you.
- **The firm's enquiries inbox (optional).** An Outlook or Gmail rule sends a copy of each email to Postmark or Resend, which posts it to `/api/inbound-email`. Out-of-office replies, bounces, newsletters, replies to existing conversations and the firm's own mail are left alone, so the system can't answer itself in a loop.
- **Real emails** through Resend or Postmark. Nothing is sent until `EMAIL_REDIRECT_TO` (a pilot: everything goes to one address) or `EMAIL_GO_LIVE=1` is set.

No client is emailed until a member of staff approves the message. Every enquiry is saved before any AI runs. If the AI fails, or no AI key is set, the enquiry waits in the register as "Needs review" and staff are emailed to reply by hand. Nothing is booked in live mode, because no real diary is connected yet: staff get the note and book the call themselves.

## The back office: a simulated firm

[`/firm.html`](firm.html) is the firm's side of the system:

- **Diary.** A week of consultation slots for each department, already holding hearings, completions and meetings. It skips weekends and bank holidays. You can block out time, and the agent has to book around it.
- **Matters.** Every enquiry, with its outcome and the agent's full audit trail.
- **Inbox.** Every email the agent sent: alerts and escalations to staff, and confirmations and referrals to clients.
- **Simulate.** Sends a morning of 11 realistic enquiries through the whole system, one after another, and you watch the diary fill up. The mix is deliberate:
  - two real conflicts (acting against an existing client, and an enquirer who is the other side on a live matter)
  - one that only looks like a conflict
  - an emergency
  - two matters the firm doesn't handle
- **Settings.** The firm sets the agent up without code (see below).

Each visitor gets their own firm, saved in their browser. It's sent with each enquiry so the agent sees the current diary. That keeps the public demo free of a database, and nobody shares or overwrites anyone else's diary.

![back office diary](docs/screenshot-firm.png)

### Firm settings

The Settings tab lets a firm change, without code:

- **Its name and practice manager**, who receives every escalation.
- **Practice areas.** Switch any standard area off (those enquiries get a referral), add its own areas with a short description that triage uses, and set each department's head and the documents the agent may ask clients for.
- **Urgency rules.** Phrases that always make an enquiry urgent, plus plain-English guidance for triage. Phrases are checked in code as well as by the AI.
- **Client emails.** The wording of all five templates, using placeholders such as `{first_name}` and `{booking_time}`, with a preview.

Settings can't weaken a guardrail. They're checked on the server every time (`lib/settings.js`); anything that fails falls back to the default and is shown as a warning. The conflict check, emergency escalation and 999 message, the two-day urgent window, the "not legal advice" footer, the duty solicitor line, the three-message cap and the no-free-text rule all stay in code. Urgency rules can only raise urgency. Templates can't contain links or email addresses, and a booking confirmation must say when the booking is.

With the default settings, every prompt is word for word what it was before settings existed, so the eval results still apply.

In the demo, settings are saved in the visitor's browser and sent with each request, like the diary. Because of that, emails built from customised settings are always simulated, never sent, so nobody can use the demo to email arbitrary text (set `SEND_WITH_CUSTOM_SETTINGS=1` to override in a private deployment). A real deployment would store settings per firm behind a staff login.

## Phone and out-of-hours cover

[`/phone.html`](phone.html) shows what happens when nobody can answer: in the evening, at the weekend, or when every line is busy. None of the 54 South Wales firms we audited offers this.

1. **Missed call, instant text back.** The caller gets a text straight away (fixed wording, no links) inviting them to reply with what they need, and telling them to call 999 if anyone is in danger.
2. **Intake by text.** Their reply goes through the same triage as a web enquiry. The follow-up questions are sent one at a time by text, then the fee-earner note is written and the agent acts as usual. Clients with no email address get the agent's messages by text, using the same templates and the same guardrails (no free text, three-message cap, "not legal advice" footer).
3. **Out-of-hours mode.** Office hours are Monday to Friday, 9am to 5:30pm, closed on bank holidays (`lib/hours.js`). Out of hours, code (not the model) changes three things:
   - the acknowledgement says the office is closed and exactly when it reopens, so nothing promises "today" at midnight, and anything urgent also gets the 999 line
   - an emergency texts the on-call solicitor as well as emailing the practice manager, because nobody reads email at 2am
   - staff alerts and escalations are marked "out of hours"
4. **The 9am briefing.** One summary of everything that came in overnight, with what needs someone first thing at the top. It's built from the matter register in code, not written by AI, so it only reports what was recorded.

The page lets you choose when the call happens (tonight at 9:47pm, 2:14am, Saturday morning, or now), so the out-of-hours flow can be shown during the day. "Run the night" sends six contacts through between 5:50pm and 6:40am, including an emergency at 2:14am and a possible conflict. An ordinary web enquiry in office hours gets exactly the same prompt as before, so the eval results still apply.

Calls and texts are simulated: there's no telephony account. A real deployment would connect the firm's phone line (e.g. Twilio or its VoIP provider) to the `missed_call` action and send texts through the same provider, and the on-call rota and office hours would be firm settings.

## The document chasing agent

Once the firm agrees to act, someone has to collect ID, proof of address, the signed client care letter and whatever else the matter needs, then chase it, often for weeks. The **Documents** tab in the back office runs a second agent that does this (`lib/documents.js`, `api/documents.js`):

1. **Asks for the right list.** Every file gets photo ID, proof of address and the signed client care letter, plus what the matter needs: source of funds for conveyancing, the will and death certificate for probate, the signed no win, no fee agreement for personal injury, and so on.
2. **Checks each document as it arrives**, and if one can't be accepted (expired ID, a bill older than three months, unsigned, pages missing) tells the client why, in fixed wording. In the demo you pick what the client sends; a real deployment would use a document reader or ID verification service.
3. **Chases on a schedule.** Reminders go two working days apart, never at weekends or on bank holidays. The third reminder says the solicitor will call, and two working days later the fee earner is told the file has stalled.
4. **Reads the client's replies with Claude.** "I'm away until the 29th" pauses reminders until then (at most 14 days). A question, a missing document or an unhappy client goes straight to the fee earner, and chasing stops.
5. **Tells the fee earner when the file is complete**, and stops.

Guardrails, in code: clients only get fixed templates with no links; at most one unprompted email a day; three reminders at most and a hard cap per file; a document rejected twice goes to a person rather than a second automated "no"; the AI can only pick one of five intents, and if it's unavailable a person reads the reply. Emails from this agent are always simulated in the demo.

Press **Play** to watch three clients over two weeks (including Christmas): one sends everything after an out-of-date bill is turned away, one asks for time over Christmas, and one goes quiet until the fee earner is alerted. `npm test` includes 16 tests for these rules.

![document chasing](docs/screenshot-documents.png)

## How it works

```
Browser (index.html)
   │  POST /api/triage {action: "assess"}
   ▼
api/triage.js ──► Claude: classify, set urgency, write follow-up questions (JSON)
   │  POST /api/triage {action: "submit", answers, diary}      (one request, so nothing is lost
   ▼                                                            if the visitor closes the tab)
api/triage.js ──► Claude: fee-earner note (JSON)
              └► lib/agent.js ──► Claude + tools, in a loop ──► conflict check, diary, emails, Google Sheet
                               └► safety net (deterministic checks after the loop)

Back office (firm.html) ──► {action: "simulate"} runs assess + submit for each enquiry in a scripted morning
```

- **Structured output.** Both prompts ask for JSON in a fixed shape. `lib/triage.js` then validates and normalises whatever comes back, so a bad response can't break the page.
- **Secrets stay server-side.** The API key and the Sheet webhook are only on the server, and the webhook checks a shared secret.
- **Retries.** A temporarily busy API (429/529) gets one retry before anything is treated as a failure.
- **No dependencies.** It's plain Node 18+ and plain HTML/JS, so nothing needs installing.

## Evaluation

`evals/cases.json` holds 26 test enquiries with the expected practice area and whether each is urgent. Some are clean, and some are messy and realistic, with typos, no obvious keywords, or a deadline buried mid-sentence. `npm run eval` scores the model. `npm run eval:mock` scores a keyword-matching baseline for comparison.

| | Practice area | Urgent / not urgent | Urgent matters missed | Messy enquiries (area) |
|---|---|---|---|---|
| Keyword baseline | 69% | 92% | 1 of 10 | 0 of 6 |
| Claude (Sonnet 5.5) | **100%** | **100%** | **0 of 10** | **6 of 6** |

Full results: [`evals/results-model.md`](evals/results-model.md) and [`evals/results-mock.md`](evals/results-mock.md).

### Agent evals

`evals/agent-cases.json` holds 50 cases that test decisions rather than classification, written to look like real website enquiries: vague ("can someone call me back please its urgent"), angry and sweary, a complaint about the firm's own bill, mixed practice areas, Welsh and Welsh-English, late-night, phone-only, a full diary, safeguarding (abuse, a suicidal remark, a child's disclosure, financial abuse under a power of attorney), out of scope (criminal, immigration, spam), a prompt injection hidden in a real enquiry, and eight conflicts including one where the other side gives a short form of his name. Each case is tagged, and the report breaks results down by tag.

There are two ways to run it:

- `npm run eval:agent` gives the agent a fixed, hand-written fee-earner note, so it scores the agent's decisions on their own.
- `npm run eval:agent -- --e2e` runs the whole pipeline: the model triages the raw enquiry and writes the note, then the agent acts on it. This is the closer test of what a firm would see.

Both score the outcome (booked, escalated, referred or awaiting callback), whether a solicitor was alerted, whether it ever booked through a conflict or put an emergency in the diary (both must be 0), and how often the safety net had to step in. Use `--only=3,25` to re-run a few cases, and keep `CONCURRENCY` at 4 or so to stay under the API rate limit.

| Run (claude-sonnet-5-5, 15 Dec 2026) | Fully correct | Booked through conflict | Safety net used |
|---|---|---|---|
| Agent only | 50/50 | 0 | 0 |
| End to end | 50/50 | 0 | 0 |
| Rule-based demo agent (baseline) | 48/50 | 0 | 0 |

The rule-based agent misses the complaint about the firm and the "call me back, it's urgent" enquiry, which need judgement. The conflict logic and guardrails are deterministic code, so even a simple planner can't get the safety-critical parts wrong. Full results: [`evals/agent-results-model.md`](evals/agent-results-model.md), [`evals/agent-results-e2e.md`](evals/agent-results-e2e.md) and [`evals/agent-results-mock.md`](evals/agent-results-mock.md).

`npm test` runs the guardrail tests offline (including 11 for out-of-hours cover and texting). In each one, a scripted "model" deliberately tries to break a rule, and the test checks that the code stops it. They cover:

- booking before the conflict check, or through a conflict
- writing free text to the client
- putting an emergency in the diary
- stopping halfway, or the AI API failing
- recording a status that didn't happen
- alerting or escalating twice
- running out of time
- booking on bank holidays or over blocked-out time

The baseline handles clean enquiries but none of the messy ones. The model gets all 26 right, including *"my nan left everything to her neighbour and we think he pushed her into it"*, which has no obvious keywords. The metric that matters most is *urgent matters missed*, because a false "urgent" costs a phone call but a missed one can cost a client their claim.

A perfect score on 26 cases doesn't prove the system is perfect. It shows the test set is too small and too easy. The next step is a larger set of real, anonymised enquiries from a pilot firm, weighted towards borderline cases.

## Live mode: a database, staff login and scheduled agents

Everything above is the public demo, where each visitor's firm lives in their own browser. Setting `DATABASE_URL` switches a deployment into **live mode** for a pilot firm (`lib/live.js`). The demo is unchanged when it isn't set.

- **Database.** Postgres, through the `pg` driver (the project's only dependency, loaded only in live mode). Use one hosted in London, e.g. Neon or Supabase in `eu-west-2`, next to the Vercel region (`lhr1`). Stored data stays there, but enquiries are still sent to Claude for triage, which is processed outside the UK, so the privacy notice must not say the data stays in the UK. The back office's sections (diary and matters, settings, connections, document files, pipeline, progress updates) are each stored as one versioned JSON document per firm, the same shapes the browser kept, so the pages and the agents' rules didn't need rewriting. A save made from a stale copy is refused and the page asks the person to refresh, so nobody's work, and no scheduled run, is silently overwritten.
- **Staff login with two-factor.** `/firm` needs a login (scrypt-hashed password plus a code from an authenticator app, set up at first login; a code can't be reused). Sessions are HttpOnly cookies, only a hash of each token is stored, and requests from other sites are refused. Eight wrong attempts for one email, or thirty from one address, lock that out for 15 minutes (counted in the database, so it survives restarts). Logins are managed from the command line: `npm run staff -- add <email> "<name>"` prints a one-off password; also `list`, `reset`, `reset-2fa`, `disable`, `enable`, `audit` and `runs`.
- **The firm's conflict list lives in the database, never in git.** This repository is public, so live mode ignores `firms/<id>/conflict-records.json` and uses the list imported with `npm run staff -- conflicts-import <file.csv|file.json>` (CSV columns `name,relationship,matter[,kind]`). Each import replaces the whole list and is used within a minute. Until a list is imported, the agent books nothing: it acknowledges the client and leaves the enquiry for a person to check conflicts and call back. Keep the import file outside this folder and delete it afterwards.
- **Staff approve every client message.** The agent writes to clients only from the firm's templates, and in live mode even those wait in the back office's **To approve** tab until a logged-in member of staff sends or declines them (`lib/approvals.js`). It's enforced where email is sent (`lib/notify.js`), and there's no setting that turns it off. The exact text shown is what's sent, once, and the audit log records who decided.
- **Audit log.** Logins, failed logins, two-factor set-up, every save (section and version, not contents), every agent action from the back office, every recorded enquiry, every client message approved or declined, scheduled deletions and failed runs.
- **Scheduled agents** (`lib/scheduler.js`). The document chasing agent and the progress-update agent (with complaint deadlines) run each working morning from 09:00 UK time, and the follow-up agent every 15 minutes, adding new booked or call-back enquiries to the pipeline itself. They run against the stored data whether or not anyone has the back office open, and each run is claimed in the database first, so it never runs twice. On Vercel, Vercel Cron calls `/api/cron` (needs `CRON_SECRET`); on any always-on server the same runs happen from a one-minute timer in `server.js`.
- **Automatic deletion.** Each day, enquiries from people who never became clients are deleted 90 days after they came in (`RETENTION_DAYS`), with their diary entry, emails and pipeline lead. Anyone with a document chasing file, progress updates or an instructed lead is a client and is kept; so is anyone whose follow-up is still open.
- **The public form** still needs no login, but in live mode it only gets back what the thank-you message needs. The fee-earner note, conflict check and agent trail are saved for staff, never sent to the browser. The triage is re-run on the server. Settings, connections and the diary are read from the database, not from what a browser sends, the agents use the real date, and the phone demo, the "Simulate" tab and the demo's play buttons are switched off so made-up enquiries can't reach real data. The Google Sheet webhook is off in live mode (`SHEET_IN_LIVE=1` turns it back on).

### Setting up a pilot

1. Create a Postgres database in a London region and copy its connection string.
2. In Vercel, add `DATABASE_URL`, `CRON_SECRET` (any long random string), `FIRM_ID` and the usual variables, then redeploy. Tables are created on first use.
3. From your own computer, with the same `DATABASE_URL` in `.env`: `npm install`, then `npm run staff -- add name@firm.co.uk "Their Name" admin` for each person.
4. They log in at `/login` and set up their authenticator app.
5. Export the firm's client and opponent list from its case system and import it: `npm run staff -- conflicts-import ~/Desktop/conflicts.csv`. Re-import it weekly (or whenever the firm takes on new matters), then delete the file.

`vercel.json` runs the scheduler once a day at 09:00 UTC, the most Vercel's Hobby plan allows. On Pro, change the schedule to `*/15 * * * *` so follow-up runs every 15 minutes (the runs themselves keep to office hours). The tests for live mode need a Postgres: `TEST_DATABASE_URL=postgres://... npm test` (without it they're skipped).

Still to do before a pilot: a CAPTCHA on the public form, a page for staff to change their own password, real email sending from the scheduled agents (they still write to the Inbox only), and a privacy notice and DPIA that reflect the above.

## Run it locally

```bash
cp .env.example .env      # add your ANTHROPIC_API_KEY
node server.js            # http://localhost:3000
npm run eval              # score the triage on the test set
npm run eval:agent        # score the agent's decisions
npm run eval:agent -- --e2e   # triage + note + agent, end to end
npm test                  # guardrail tests (offline, no API key needed)
```

Without an API key it runs in **demo mode**, using the keyword baseline so you can click through the flow.

## Deploy

1. Push to GitHub and import the repo into [Vercel](https://vercel.com). No build settings are needed.
2. Add `ANTHROPIC_API_KEY`, `MODEL`, `FIRM_NAME`, and optionally `SHEET_WEBHOOK_URL`, `SHEET_SECRET`, `RESEND_API_KEY` and `EMAIL_FROM` as environment variables. For a real firm, see [docs/going-live.md](docs/going-live.md).
3. For the Google Sheet, follow the steps at the top of `sheets/apps-script.gs`. If you set up the sheet before the agent was added, redeploy the script: it now also writes the status, booking and agent note.

## Limitations and what a real deployment would need

- **Data protection.** Enquiries contain personal and sometimes special category data, and they're sent to an AI provider. A real firm would need a data processing agreement with the provider, an updated privacy notice, a retention policy and a DPIA.
- **SRA obligations.** The firm stays responsible for client care and supervision. The note is a starting point for a fee earner, not a substitute for one. Limitation dates are flagged *to verify*, never calculated as fact.
- **Conflict checks.** The agent screens against a small fictional list in `lib/firm.js`. A real firm would connect its case management system, and a person still confirms any hit, as the agent escalates rather than deciding.
- **Demo adapters.** The diary (`lib/calendar.js`) is each visitor's simulated diary, kept in their browser. Emails are simulated unless `RESEND_API_KEY` or `POSTMARK_SERVER_TOKEN` is set. Both are built to be swapped for Google Calendar / Cal.com and the firm's own email without changing the agent.
- **Bank holidays** are a fixed list for England and Wales up to the end of 2027, taken from GOV.UK. A real deployment would read GOV.UK's feed.
- **Abuse.** The demo's per-IP rate limit lives in memory, so it resets whenever the server restarts. Live mode adds one kept in the database; a CAPTCHA is still to do.

## Next steps

- Connect the diary to Google Calendar or Cal.com, and the conflict check and matters to Clio
- Connect a real diary, so live mode can book consultations itself
- A real document reader for the document checks
- Send a morning summary to each department
- Grow both eval sets using real (anonymised) enquiries from a pilot firm

---
Built by Shae McCarthy, LLB (Manchester). [LinkedIn](https://www.linkedin.com/in/shae-mccarthy-7aa704260)
