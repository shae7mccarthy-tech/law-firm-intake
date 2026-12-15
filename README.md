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

`evals/agent-cases.json` holds 10 cases that test decisions rather than classification. They include an urgent dismissal, a claim form from one of the firm's existing clients, an enquirer who is the other side on a live matter, an emergency, a police station enquiry, and a case that looks like a conflict but isn't. `npm run eval:agent` scores the outcome (booked, escalated or referred), whether a solicitor was alerted, whether it ever booked through a conflict (must be 0), and how often the safety net had to step in.

The rule-based demo agent scores 10/10 (`npm run eval:agent:mock`). That's by design: the conflict logic and guardrails are deterministic code, so even a simple planner can't get the safety-critical parts wrong. The model adds what the rules can't, such as reading a messy note, deciding which documents would help the first call, and writing a useful alert. The number to watch in the model run is how often the safety net fires.

`npm test` runs 16 guardrail tests offline. In each one, a scripted "model" deliberately tries to break a rule, and the test checks that the code stops it. They cover:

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

## Run it locally

```bash
cp .env.example .env      # add your ANTHROPIC_API_KEY
node server.js            # http://localhost:3000
npm run eval              # score the triage on the test set
npm run eval:agent        # score the agent's decisions
npm test                  # guardrail tests (offline, no API key needed)
```

Without an API key it runs in **demo mode**, using the keyword baseline so you can click through the flow.

## Deploy

1. Push to GitHub and import the repo into [Vercel](https://vercel.com). No build settings are needed.
2. Add `ANTHROPIC_API_KEY`, `MODEL`, `FIRM_NAME`, and optionally `SHEET_WEBHOOK_URL`, `SHEET_SECRET`, `RESEND_API_KEY` and `EMAIL_FROM` as environment variables.
3. For the Google Sheet, follow the steps at the top of `sheets/apps-script.gs`. If you set up the sheet before the agent was added, redeploy the script: it now also writes the status, booking and agent note.

## Limitations and what a real deployment would need

- **Data protection.** Enquiries contain personal and sometimes special category data, and they're sent to an AI provider. A real firm would need a data processing agreement with the provider, an updated privacy notice, a retention policy and a DPIA.
- **SRA obligations.** The firm stays responsible for client care and supervision. The note is a starting point for a fee earner, not a substitute for one. Limitation dates are flagged *to verify*, never calculated as fact.
- **Conflict checks.** The agent screens against a small fictional list in `lib/firm.js`. A real firm would connect its case management system, and a person still confirms any hit, as the agent escalates rather than deciding.
- **Demo adapters.** The diary (`lib/calendar.js`) is each visitor's simulated diary, kept in their browser. Emails are simulated unless `RESEND_API_KEY` is set. Both are built to be swapped for Google Calendar / Cal.com and the firm's own email without changing the agent.
- **Bank holidays** are a fixed list for England and Wales up to the end of 2027, taken from GOV.UK. A real deployment would read GOV.UK's feed.
- **Abuse.** There is a basic per-IP rate limit, but it lives in memory, so it resets whenever the server restarts. A live deployment would need a persistent limit (e.g. Redis) and a CAPTCHA.

## Next steps

- Connect the diary to Google Calendar or Cal.com, and the conflict check and matters to Clio
- Trigger the agent from the firm's enquiries inbox as well as the web form
- Scheduled follow-ups: chase clients who haven't sent documents, and send a morning summary to each department
- Store runs in a database so each enquiry has a persistent history
- Grow both eval sets using real (anonymised) enquiries from a pilot firm

---
Built by Shae McCarthy, LLB (Manchester). [LinkedIn](https://www.linkedin.com/in/shae-mccarthy-7aa704260)
