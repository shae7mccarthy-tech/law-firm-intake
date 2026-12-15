// What the AI costs: token counts from every Claude call, turned into pounds and dollars.
//
// Three jobs:
//   1. Price each call from the usage the API returns (PRICES below, Anthropic list prices).
//   2. Add up the calls made while handling one enquiry (meter), so the site can log the cost
//      of each enquiry and the evals can report a real cost per enquiry.
//   3. A spend guard: a daily and monthly cap in code. Once a cap is reached, AI calls stop and
//      every step falls back to its no-AI path (rule-based triage, basic note, safety net hands
//      the enquiry to a person), so no enquiry is lost. The caps are kept in memory, so each
//      server instance counts on its own and the count resets on restart. The hard limit is
//      the spend limit on the key's workspace in the Anthropic Console (see docs/ai-costs.md);
//      this is the early warning and the second line.

import { AsyncLocalStorage } from "node:async_hooks";

// US dollars per million tokens (Anthropic list prices, checked 15 Dec 2026).
// cache_write is the 5-minute cache (1.25x input); cache_read is what a cached token costs.
export const PRICES = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cache_write: 0.125, cache_read: 0.01 },
  "claude-sonnet-5-5": { input: 2, output: 10, cache_write: 2.5, cache_read: 0.1 },
  "claude-opus-5-5": { input: 4, output: 20, cache_write: 5, cache_read: 0.2 },
};
// Used to show pounds next to dollars. Override with USD_TO_GBP if the rate moves.
export const USD_TO_GBP = Number(process.env.USD_TO_GBP) || 0.79;

export function costOf(model, usage = {}) {
  const p = PRICES[model] || PRICES["claude-sonnet-5-5"];
  return (
    ((usage.input_tokens || 0) * p.input +
      (usage.output_tokens || 0) * p.output +
      (usage.cache_creation_input_tokens || 0) * p.cache_write +
      (usage.cache_read_input_tokens || 0) * p.cache_read) /
    1e6
  );
}

// ---------- per-enquiry meter ----------
const store = new AsyncLocalStorage();

export function emptyTally() {
  return { calls: 0, usd: 0, input_tokens: 0, output_tokens: 0, cache_write_tokens: 0, cache_read_tokens: 0, by_step: {} };
}

// Runs fn and returns { result, usage }: every Claude call made inside fn (however deep) is
// added to usage. Meters nest: an inner meter's calls also count in the outer one.
export async function metered(fn) {
  const tally = emptyTally();
  const parent = store.getStore();
  const result = await store.run({ tally, parent }, fn);
  return { result, usage: tally };
}

function addTo(tally, step, model, usage, usd) {
  tally.calls += 1;
  tally.usd += usd;
  tally.input_tokens += usage.input_tokens || 0;
  tally.output_tokens += usage.output_tokens || 0;
  tally.cache_write_tokens += usage.cache_creation_input_tokens || 0;
  tally.cache_read_tokens += usage.cache_read_input_tokens || 0;
  const s = (tally.by_step[step] ||= { calls: 0, usd: 0, models: {} });
  s.calls += 1;
  s.usd += usd;
  s.models[model] = (s.models[model] || 0) + 1;
}

// Called by lib/claude.js after every successful API call.
export function recordUsage({ step, model, usage }) {
  const usd = costOf(model, usage);
  for (let m = store.getStore(); m; m = m.parent) addTo(m.tally, step, model, usage || {}, usd);
  spend.add(usd);
  return usd;
}

// ---------- spend guard ----------
// AI_DAILY_BUDGET_USD / AI_MONTHLY_BUDGET_USD: caps for this deployment (one firm). 0 or unset = no cap.
export class BudgetExceeded extends Error {
  constructor(which, cap) {
    super(`AI ${which} budget of $${cap} reached; using the no-AI fallback`);
    this.name = "BudgetExceeded";
  }
}

const dayKey = (d = new Date()) => d.toISOString().slice(0, 10);
const monthKey = (d = new Date()) => d.toISOString().slice(0, 7);

export const spend = {
  day: dayKey(),
  month: monthKey(),
  dayUsd: 0,
  monthUsd: 0,
  roll() {
    if (this.day !== dayKey()) Object.assign(this, { day: dayKey(), dayUsd: 0 });
    if (this.month !== monthKey()) Object.assign(this, { month: monthKey(), monthUsd: 0 });
  },
  add(usd) {
    this.roll();
    this.dayUsd += usd;
    this.monthUsd += usd;
  },
  // Throws before a call is made if a cap is already used up.
  check() {
    this.roll();
    const daily = Number(process.env.AI_DAILY_BUDGET_USD) || 0;
    const monthly = Number(process.env.AI_MONTHLY_BUDGET_USD) || 0;
    if (daily && this.dayUsd >= daily) throw new BudgetExceeded("daily", daily);
    if (monthly && this.monthUsd >= monthly) throw new BudgetExceeded("monthly", monthly);
  },
  reset() {
    Object.assign(this, { day: dayKey(), month: monthKey(), dayUsd: 0, monthUsd: 0 });
  },
};

export const fmtUsd = (usd) => `$${usd.toFixed(usd < 0.1 ? 4 : 2)}`;
export const fmtGbp = (usd) => `£${(usd * USD_TO_GBP).toFixed(usd * USD_TO_GBP < 0.1 ? 4 : 2)}`;
