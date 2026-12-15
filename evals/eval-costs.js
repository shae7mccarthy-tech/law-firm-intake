// Shared by the eval scripts: keeps test spend separate from the firms' keys, caps it, and
// reports what each test enquiry cost.
//
//   ANTHROPIC_TEST_KEY   the key evals should use. Make it in its own Console workspace with a
//                        low monthly spend limit (docs/ai-costs.md), so a test run can never use
//                        up a firm's credit. If set, it replaces ANTHROPIC_API_KEY for the run.
//   EVAL_MAX_USD         stop starting new cases once the run has spent this much (default 5).

import { modelFor, STEP_MODELS } from "../lib/claude.js";
import { fmtUsd, fmtGbp } from "../lib/usage.js";

export function useTestKey() {
  if (process.env.ANTHROPIC_TEST_KEY) {
    process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_TEST_KEY;
    return "test key";
  }
  if (process.env.ANTHROPIC_API_KEY) {
    console.warn("Warning: no ANTHROPIC_TEST_KEY set, so this eval spends on ANTHROPIC_API_KEY. Use a separate test key with its own spend limit (docs/ai-costs.md).");
    return "main key";
  }
  return null;
}

export const evalBudget = () => Number(process.env.EVAL_MAX_USD) || 5;

export const modelsLine = (steps) => steps.map((s) => `${s} ${modelFor(s)}`).join(", ");
export const ALL_STEPS = Object.keys(STEP_MODELS);

// Markdown section: cost per enquiry, split by step, from each row's usage tally.
export function costSection(rows, { title = "Cost" } = {}) {
  const used = rows.filter((x) => x.usage && x.usage.calls);
  if (!used.length) return [];
  const total = used.reduce((a, x) => a + x.usage.usd, 0);
  const per = used.map((x) => x.usage.usd).sort((a, b) => a - b);
  const median = per[Math.floor(per.length / 2)];
  const steps = {};
  for (const x of used) {
    for (const [k, v] of Object.entries(x.usage.by_step)) {
      const s = (steps[k] ||= { calls: 0, usd: 0, models: {} });
      s.calls += v.calls;
      s.usd += v.usd;
      for (const [m, c] of Object.entries(v.models)) s.models[m] = (s.models[m] || 0) + c;
    }
  }
  const sum = (f) => used.reduce((a, x) => a + (x.usage[f] || 0), 0);
  const cacheable = sum("cache_read_tokens") + sum("cache_write_tokens") + sum("input_tokens");
  return [
    `## ${title}`,
    ``,
    `| | |`,
    `|---|---|`,
    `| Total for ${used.length} enquiries | ${fmtUsd(total)} (${fmtGbp(total)}) |`,
    `| Average per enquiry | ${fmtUsd(total / used.length)} (${fmtGbp(total / used.length)}) |`,
    `| Median per enquiry | ${fmtUsd(median)} (${fmtGbp(median)}) |`,
    `| Most expensive enquiry | ${fmtUsd(per.at(-1))} (${fmtGbp(per.at(-1))}) |`,
    `| AI calls | ${sum("calls")} |`,
    `| Input tokens read from cache | ${cacheable ? Math.round((sum("cache_read_tokens") / cacheable) * 100) : 0}% |`,
    ``,
    `| Step | Calls | Models | Cost | Share |`,
    `|---|---|---|---|---|`,
    ...Object.entries(steps).map(([k, v]) =>
      `| ${k} | ${v.calls} | ${Object.entries(v.models).map(([m, c]) => `${m} x${c}`).join(", ")} | ${fmtUsd(v.usd)} | ${Math.round((v.usd / total) * 100)}% |`),
    ``,
  ];
}
