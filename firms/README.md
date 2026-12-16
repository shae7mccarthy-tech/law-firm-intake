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
| `emails/cy/*.txt` | The same five emails in Welsh (Welsh goes first, English underneath, in one email) |
| `welsh.json` | Welsh names for the firm's practice areas (`area_labels`) and for each document in `documents_to_bring` (`documents`) |
| `progress-updates.json` | The wording of each stage in a conveyancing or probate progress update (`label`, `done`, `next`), what a file can be waiting on, and how many working days of no news before a "no news" update (3 to 10) |
| `complaints.json` | Who handles complaints (`handler`, e.g. the COLP; leave out to use the practice manager) and the deadline for a final response in days (`final_response_days`, 14 to 56) |
| `conflict-records.json` | Demo only. A real firm's existing clients and opponents come from its case system (Clio, LEAP etc.). |

Document keys for `documents_to_chase`: `source_of_funds`, `death_certificate`, `will_copy`,
`marriage_certificate`, `employment_contract`, `court_papers`, `signed_cfa`.

A `_note` entry in a JSON file is a comment and is ignored.

The Welsh wording has not yet been checked by a fluent Welsh speaker.

## What a folder can't change

These stay in code for every firm, so a typo in a folder can never switch them off:

- the conflict check before any booking, and no booking through a conflict
- emergencies go to a person, never the diary, and the client is told to call 999
- the "not legal advice" footer and the duty solicitor line
- the out-of-hours wording (so nothing promises a call back "today" at midnight)
- ID, proof of address and the client care letter are always chased
- the agent never writes its own words to a client, only these templates
- firm rules can make a matter more urgent, never less
- the Welsh footer, Welsh duty solicitor line and Welsh 999 message
- progress updates: the stages themselves (a firm rewords them but can't add, remove or reorder them) and the cap on emails per file
- complaints: the acknowledgement wording, the Legal Ombudsman's details and the final-response checklist; a firm can only make the deadline shorter than 8 weeks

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
  area with a Welsh name, its own urgency phrases and email wording, a partner handling
  complaints within 28 days, "no news" updates after 7 working days), to show a firm set up
  with no code change.
