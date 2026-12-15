# AI cost estimate per enquiry

Estimated on 2026-12-15 from exact input token counts for the 50 test enquiries, with 300 thinking tokens allowed per call and 30% of triages re-checked on the bigger model. Prices: lib/usage.js. Each enquiry is assumed to arrive on its own, so nothing is shared through the cache between enquiries.

| Per enquiry | Old set-up (one model, no caching) | Now (routing + caching) |
|---|---|---|
| Triage | $0.0068 (£0.0054) | $0.0024 (£0.0019) |
| Fee-earner note | $0.0066 (£0.0052) | $0.0066 (£0.0052) |
| Agent (avg 5.8 steps) | $0.0538 (£0.0425) | $0.0296 (£0.0233) |
| **Total** | **$0.0672 (£0.0531)** | **$0.0385 (£0.0304)** |
| Most expensive of the 50 | | $0.0446 (£0.0352) |

Saving: 43% per enquiry.

| Enquiries a month | Old set-up | Now |
|---|---|---|
| 100 | £5.31 | £3.04 |
| 300 | £15.92 | £9.12 |
| 600 | £31.85 | £18.24 |
| 1500 | £79.62 | £45.61 |
