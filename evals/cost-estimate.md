# AI cost estimate per enquiry

Estimated on 2026-12-15 from exact input token counts for the 50 test enquiries, with 300 thinking tokens allowed per call and 30% of triages re-checked on the bigger model. Prices: lib/usage.js. Each enquiry is assumed to arrive on its own, so nothing is shared through the cache between enquiries.

| Per enquiry | Old set-up (one model, no caching) | Now (routing + caching) |
|---|---|---|
| Triage | $0.0069 (£0.0054) | $0.0024 (£0.0019) |
| Fee-earner note | $0.0066 (£0.0052) | $0.0066 (£0.0052) |
| Agent (avg 5.8 steps) | $0.0543 (£0.0429) | $0.0297 (£0.0235) |
| **Total** | **$0.0678 (£0.0535)** | **$0.0387 (£0.0306)** |
| Most expensive of the 50 | | $0.0463 (£0.0366) |

Saving: 43% per enquiry.

| Enquiries a month | Old set-up | Now |
|---|---|---|
| 100 | £5.35 | £3.06 |
| 300 | £16.06 | £9.17 |
| 600 | £32.13 | £18.35 |
| 1500 | £80.32 | £45.87 |
