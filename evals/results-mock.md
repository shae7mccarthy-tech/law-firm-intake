# Eval results: mock

Run on 2026-12-12 over 26 test enquiries.

| Metric | Score |
|---|---|
| Practice area correct | 18/26 (69%) |
| Urgent / not urgent correct | 24/26 (92%) |
| Urgent matters missed | 1/10 |

| # | Expected area | Got | Expected urgent | Got urgency |
|---|---|---|---|---|
| 1 | employment | employment | yes | urgent |
| 2 | conveyancing | conveyancing | no | standard |
| 3 | conveyancing | conveyancing | yes | urgent |
| 4 | wills_probate | wills_probate | no | standard |
| 5 | wills_probate | wills_probate | no | standard |
| 6 | family | family | no | standard |
| 7 | family | family | yes | emergency |
| 8 | personal_injury | personal_injury | yes | urgent |
| 9 | personal_injury | personal_injury | no | standard |
| 10 | dispute_resolution | dispute_resolution | no | standard |
| 11 | dispute_resolution | dispute_resolution | yes | urgent |
| 12 | dispute_resolution | dispute_resolution | no | standard |
| 13 | dispute_resolution | dispute_resolution | yes | urgent |
| 14 | other | other | yes | urgent |
| 15 | other | other | no | standard |
| 16 | wills_probate | wills_probate | no | standard |
| 17 | employment | employment | yes | urgent |
| 18 | family | **other** | no | standard |
| 19 | dispute_resolution | dispute_resolution | no | standard |
| 20 | conveyancing | **wills_probate** | no | standard |
| 21 | wills_probate | **other** | no | standard |
| 22 | employment | **dispute_resolution** | no | **urgent** |
| 23 | dispute_resolution | **conveyancing** | no | standard |
| 24 | family | **other** | yes | **standard** |
| 25 | personal_injury | **other** | no | standard |
| 26 | employment | **other** | yes | urgent |
