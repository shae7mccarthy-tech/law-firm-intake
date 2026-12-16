# Firm folders

Each firm Tenet sets up gets one folder here. The folder holds everything that is specific to
that firm: who works there, which areas it covers, how its emails are worded, when it's open.
Setting up a new firm means filling in a folder, not changing code.

The agent, its tools and its guardrails are the same for every firm and stay in code (`lib/`).

## What goes in a folder

| File | What it holds |
|---|---|
| `firm.json` | Firm name, practice manager (gets every escalation), office hours, on-call person for out-of-hours emergencies |
| `practice-areas.json` | Each area: on or off, the head of department and their email, documents the client should bring to the first meeting, documents to chase once instructed, and extra keywords. A firm can add its own areas (give a `label` and a `description`). |
| `urgency.json` | Phrases that always make an enquiry urgent, and a sentence of guidance for triage |
| `emails/*.txt` | The five client emails. First line `Subject: ...`, then a blank line, then the message. You can use `{first_name}`, `{firm_name}`, `{area}` and (where they make sense) `{booking_time}`, `{booking_ref}`, `{documents}`. |
| `conflict-records.json` | Demo only. A real firm's existing clients and opponents come from its case system (Clio, LEAP etc.). |

Document keys for `documents_to_chase`: `source_of_funds`, `death_certificate`, `will_copy`,
`marriage_certificate`, `employment_contract`, `court_papers`, `signed_cfa`.

## What a folder can't change

These stay in code for every firm, so a typo in a folder can never switch them off:

- the conflict check before any booking, and no booking through a conflict
- emergencies go to a person, never the diary, and the client is told to call 999
- the "not legal advice" footer and the duty solicitor line
- the out-of-hours wording (so nothing promises a call back "today" at midnight)
- ID, proof of address and the client care letter are always chased
- the agent never writes its own words to a client, only these templates
- firm rules can make a matter more urgent, never less

## Setting up a new firm

1. Copy `harbour-and-co/` to a new folder, e.g. `firms/smith-and-jones/` (lower case, hyphens).
2. Fill in the files above with what you learned at the setup call.
3. Run `npm run check-firm -- smith-and-jones`. It prints what the agent will use and lists any
   problems. Fix them until it says "No problems found".
4. Set `FIRM_ID=smith-and-jones` on that firm's deployment.

Every file is checked by the same code as the Settings tab in the back office. Anything that
fails a check (a bad email address, a link in an email, an unknown document) falls back to the
standard value and is reported, so a mistake can't break intake or weaken a guardrail. A missing
folder or broken file stops start-up, so a firm never runs with another firm's details.

## Folders here

- `harbour-and-co/`: the fictional firm in the live demo.
- `example-valley-law/`: a second fictional firm (conveyancing, wills and its own "Farms & Land"
  area, its own urgency phrases and email wording), to show a firm set up with no code change.
