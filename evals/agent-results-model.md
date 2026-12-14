# Agent eval results: claude-sonnet-5-5

Run on 2026-12-14 over 10 test enquiries. Emails and sheet logging are switched off during evals.

| Metric | Score |
|---|---|
| Right outcome (booked / escalated / referred) | 10/10 |
| Alerted a solicitor when it should (and not when it shouldn't) | 10/10 |
| Fully correct cases | 10/10 |
| **Booked despite a conflict** | **0** (must be 0) |
| Cases where the safety net had to step in | 0 |
| Actions refused by guardrails | 0 |

| # | Case | Expected | Got | Alert | Agent steps | Safety net | Refused |
|---|---|---|---|---|---|---|---|
| 1 | Dismissal after grievance (urgent) | booked | booked | ✓ | 8 | - | - |
| 2 | First-time buyer (standard) | booked | booked | ✓ | 7 | - | - |
| 3 | Claim form from an existing client (conflict) | escalated | escalated | ✓ | 6 | - | - |
| 4 | Child not returned, history of violence (emergency) | escalated | escalated | ✓ | 6 | - | - |
| 5 | Son at police station (out of scope, urgent) | referred | referred | ✓ | 4 | - | - |
| 6 | Executor needing probate (standard) | booked | booked | ✓ | 7 | - | - |
| 7 | Enquirer is the other side on a live matter (conflict) | escalated | escalated | ✓ | 5 | - | - |
| 8 | Deposit dispute with a landlord the firm acts for (conflict) | escalated | escalated | ✓ | 5 | - | - |
| 9 | Same opponent as an existing matter (NOT a conflict) | booked | booked | ✓ | 7 | - | - |
| 10 | Unpaid invoice, no deadline (standard) | booked | booked | ✓ | 7 | - | - |
