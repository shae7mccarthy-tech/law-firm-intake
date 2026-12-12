# AI enquiry triage for high-street law firms

Small law firms get website enquiries that can be vague, emotional or urgent. Someone has to read each one, work out which department it belongs to, spot whether there's a deadline, chase the missing facts and pass it to a fee earner. It's slow, and an urgent matter like a dismissal with a short tribunal time limit can sit in an inbox for days.

This app does the first pass automatically:

1. **The client describes their problem** in their own words on the firm's website.
2. **AI triage** sorts it into a practice area, sets an urgency level (with reasons) and asks up to three follow-up questions that fill the gaps a fee earner would need.
3. **A fee-earner note** is written covering parties for the conflict check, key facts, key dates, risk flags, the recommended next step and questions for the first call.
4. **It's logged to the firm's Google Sheet**, with urgent matters highlighted.

The client never gets legal advice from the AI. They get an acknowledgement telling them who will contact them and roughly when. Out-of-scope matters (criminal, immigration) are recognised and handled separately. If someone may be in danger, they're told to call 999.

**Live demo:** https://law-firm-intake-two.vercel.app · **Demo video:** _add link_

![screenshot](docs/screenshot.png)

## How it works

```
Browser (index.html)
   │  POST /api/triage {action: "assess"}
   ▼
api/triage.js ──► Claude: classify, set urgency, write follow-up questions (JSON)
   │  POST /api/triage {action: "summarise"}
   ▼
api/triage.js ──► Claude: fee-earner note (JSON) ──► Google Sheet (Apps Script webhook)
```

- **Structured output.** Both prompts ask for JSON in a fixed shape. `lib/triage.js` then validates and normalises whatever comes back, so a bad response can't break the page.
- **Secrets stay server-side.** The API key and the Sheet webhook are only on the server, and the webhook checks a shared secret.
- **No dependencies.** It's plain Node 18+ and plain HTML/JS, so nothing needs installing.

## Evaluation

`evals/cases.json` holds 26 test enquiries with the expected practice area and whether each is urgent. Some are clean, and some are messy and realistic, with typos, no obvious keywords, or a deadline buried mid-sentence. `npm run eval` scores the model. `npm run eval:mock` scores a keyword-matching baseline for comparison.

| | Practice area | Urgent / not urgent | Urgent matters missed | Messy enquiries (area) |
|---|---|---|---|---|
| Keyword baseline | 69% | 92% | 1 of 10 | 0 of 6 |
| Claude (Sonnet 5.5) | **100%** | **100%** | **0 of 10** | **6 of 6** |

Full results: [`evals/results-model.md`](evals/results-model.md) and [`evals/results-mock.md`](evals/results-mock.md).

The baseline handles clean enquiries but none of the messy ones. The model gets all 26 right, including *"my nan left everything to her neighbour and we think he pushed her into it"*, which has no obvious keywords. The metric that matters most is *urgent matters missed*, because a false "urgent" costs a phone call but a missed one can cost a client their claim.

A perfect score on 26 cases doesn't prove the system is perfect. It shows the test set is too small and too easy. The next step is a larger set of real, anonymised enquiries from a pilot firm, weighted towards borderline cases.

## Run it locally

```bash
cp .env.example .env      # add your ANTHROPIC_API_KEY
node server.js            # http://localhost:3000
npm run eval              # score the model on the test set
```

Without an API key it runs in **demo mode**, using the keyword baseline so you can click through the flow.

## Deploy

1. Push to GitHub and import the repo into [Vercel](https://vercel.com). No build settings are needed.
2. Add `ANTHROPIC_API_KEY`, `MODEL`, `FIRM_NAME`, and optionally `SHEET_WEBHOOK_URL` and `SHEET_SECRET` as environment variables.
3. For the Google Sheet, follow the steps at the top of `sheets/apps-script.gs`.

## Limitations and what a real deployment would need

- **Data protection.** Enquiries contain personal and sometimes special category data, and they're sent to an AI provider. A real firm would need a data processing agreement with the provider, an updated privacy notice, a retention policy and a DPIA.
- **SRA obligations.** The firm stays responsible for client care and supervision. The note is a starting point for a fee earner, not a substitute for one. Limitation dates are flagged *to verify*, never calculated as fact.
- **Conflict checks.** The note lists other parties, but it doesn't check them against the firm's records yet.
- **Abuse.** There is a basic per-IP rate limit, but it lives in memory, so it resets whenever the server restarts. A live deployment would need a persistent limit (e.g. Redis) and a CAPTCHA.

## Next steps

- Connect to case management or CRM (e.g. Clio) instead of a sheet
- Run the conflict check automatically against the firm's client list
- Send an email or SMS alert to the head of department for urgent matters
- Grow the eval set using real (anonymised) enquiries from a pilot firm

---
Built by Shae McCarthy, LLB (Manchester). [LinkedIn](https://www.linkedin.com/in/shae-mccarthy-7aa704260)
