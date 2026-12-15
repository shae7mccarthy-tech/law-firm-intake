# Keeping AI costs under control

A real enquiry costs about **3p** in AI (triage, fee-earner note and the agent's actions), so a
firm with 300 website enquiries a month costs about **£9 a month**. See
[evals/cost-estimate.md](../evals/cost-estimate.md) for the working.

The credit that ran out on 15 Dec went on testing, not real use: several 50-enquiry eval runs at
once, all on one key. The set-up below makes sure that can't drain a firm's service again.

## What the code does

| Control | Where | What it does |
|---|---|---|
| Cheaper model for simple steps | `lib/claude.js` `STEP_MODELS`, `lib/triage.js` | Triage runs on Claude Haiku 5.5 (about a twentieth of the price). It is re-checked on Claude Sonnet 5.5 when Haiku is unsure, would turn the client away, or sees a possible emergency. The fee-earner note and the agent stay on Sonnet. |
| Prompt caching | `lib/claude.js` `callClaudeMessages` | The agent re-sends its instructions, tools and the conversation so far on every step. These are now read from cache at a tenth of the price or less. Cuts the agent's cost by about 45%. |
| Spend caps in code | `lib/usage.js` | `AI_DAILY_BUDGET_USD` and `AI_MONTHLY_BUDGET_USD`. Once reached, no AI calls are made: triage falls back to rules, the note to a basic note, and the agent hands the enquiry to a person. No enquiry is lost. |
| Cost logging | `api/triage.js` | One `[ai-cost]` line per request in the Vercel logs, with the cost split by step. |
| Spam and abuse limits | `lib/guard.js` | Hidden spam-trap field on the form; per-connection limits (20 an hour, 60 a day); an overall cap of 300 AI requests an hour; junk filter (mostly links, no words); the same enquiry sent twice within 10 minutes is only triaged once. |
| Test spend kept separate | `evals/eval-costs.js` | Evals use `ANTHROPIC_TEST_KEY` if set, stop at `EVAL_MAX_USD` (default $5), and report the real cost of each enquiry. |

All limits can be changed with environment variables in Vercel, no code change needed:

| Variable | Default | Meaning |
|---|---|---|
| `MODEL_TRIAGE`, `MODEL_TRIAGE_CHECK`, `MODEL_NOTE`, `MODEL_AGENT` | Haiku 5.5, Sonnet 5.5, Sonnet 5.5, Sonnet 5.5 | Model for each step |
| `TRIAGE_CHECK` | on | `off` stops the re-check on the bigger model |
| `TRIAGE_CHECK_BELOW` | 0.8 | Re-check triage below this confidence |
| `AI_DAILY_BUDGET_USD`, `AI_MONTHLY_BUDGET_USD` | none | Spend caps for this deployment |
| `RATE_LIMIT_PER_HOUR`, `RATE_LIMIT_PER_DAY` | 20, 60 | Requests per connection (each enquiry uses 2) |
| `AI_REQUESTS_PER_HOUR` | 300 | AI requests per hour across everyone |
| `ANTHROPIC_TEST_KEY`, `EVAL_MAX_USD` | none, 5 | Key and spend cap for eval runs |

The caps and rate limits in code are kept in memory on each server instance, so they are a
second line of defence. The hard limit is the spend limit on the key's workspace, below.

## What to set up in the Anthropic Console (Shae)

Do this once at [platform.claude.com](https://platform.claude.com) (Settings):

1. **Make a workspace for testing**, called `Tenet testing`. Create an API key in it. Set its
   monthly **spend limit** to something small, e.g. $20. Use this key for all eval runs: save it
   in the cloud environment as `ANTHROPIC_TEST_KEY` (alongside, or instead of, `CLAUDE_AGENT_KEY`).
2. **Make a workspace for the live demo**, called `Tenet demo site`, with its own key and a
   monthly spend limit of e.g. $10. Put that key in Vercel as `ANTHROPIC_API_KEY` for
   **Production** (and Preview, if previews should use real AI). Also set
   `AI_MONTHLY_BUDGET_USD=8` in Vercel so the site falls back gracefully before the hard limit.
3. **One workspace per client firm** when firms go live, each with its own key, spend limit and
   its own Vercel deployment (or environment). Set the limit to roughly 3x the firm's expected
   spend: a firm with 300 enquiries a month (~$12) gets a $40 limit. One firm can then never use
   another's credit, and the usage page shows each firm's cost separately.
4. **Turn on auto-reload or a low-balance email** in Billing, so the account never quietly runs
   dry again.
5. Check the **Usage** page weekly for the first month after a firm goes live.

## Pricing to clients

The AI cost per firm is small and predictable: about £3 to £20 a month for 100 to 600 enquiries.
Build it into a flat monthly fee with a fair-use cap (for example, up to 1,000 enquiries a month),
rather than charging per enquiry.

## Re-measuring

- `node evals/estimate-costs.js` estimates the cost per enquiry for free (it only counts tokens).
- `npm run eval:agent -- --e2e` runs the real thing on the 50 test enquiries and reports the
  actual cost of each from the API's usage figures (about $2 a run). Use the test key.
