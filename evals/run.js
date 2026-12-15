// Runs the triage step over a fixed set of test enquiries and scores it.
//   node evals/run.js          -> uses the real model (needs ANTHROPIC_API_KEY in .env)
//   node evals/run.js --mock   -> uses the keyword matcher, to compare against
// Writes evals/results-<mode>.md so you can paste the table into the README.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.join(here, "..", ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const { useTestKey, costSection, modelsLine } = await import("./eval-costs.js");
const { metered } = await import("../lib/usage.js");
if (!process.argv.includes("--mock")) useTestKey();
const { assessEnquiry, isDemoMode } = await import("../lib/triage.js");

const forceMock = process.argv.includes("--mock");
if (!forceMock && isDemoMode()) {
  console.error("No ANTHROPIC_API_KEY set. Add it to .env, or run with --mock.");
  process.exit(1);
}
const mode = forceMock ? "mock" : modelsLine(["triage", "triage_check"]);

const cases = JSON.parse(fs.readFileSync(path.join(here, "cases.json"), "utf8"));
const rows = [];
let areaHits = 0, urgentHits = 0, missedUrgent = 0;

for (const c of cases) {
  const started = Date.now();
  let a, usage;
  try {
    ({ result: a, usage } = await metered(() => assessEnquiry(c.enquiry, { forceMock })));
  } catch (err) {
    console.error(`Case ${c.id} failed: ${err.message}`);
    a = { practice_area: "ERROR", urgency: "ERROR" };
  }
  const flaggedUrgent = a.urgency === "urgent" || a.urgency === "emergency";
  const areaOk = a.practice_area === c.expected_area;
  const urgentOk = flaggedUrgent === c.expected_urgent;
  if (areaOk) areaHits++;
  if (urgentOk) urgentHits++;
  if (c.expected_urgent && !flaggedUrgent) missedUrgent++;
  rows.push({ ...c, usage, rechecked: a.rechecked, got_area: a.practice_area, got_urgency: a.urgency, areaOk, urgentOk, ms: Date.now() - started });
  console.log(`${String(c.id).padStart(2)}  area ${areaOk ? "✓" : "✗"} ${a.practice_area.padEnd(18)} urgency ${urgentOk ? "✓" : "✗"} ${a.urgency}`);
}

const n = cases.length;
const pct = (x) => `${Math.round((x / n) * 100)}%`;
const urgentTotal = cases.filter((c) => c.expected_urgent).length;

const report = [
  `# Eval results: ${mode}`,
  ``,
  `Run on ${new Date().toISOString().slice(0, 10)} over ${n} test enquiries.`,
  ``,
  `| Metric | Score |`,
  `|---|---|`,
  `| Practice area correct | ${areaHits}/${n} (${pct(areaHits)}) |`,
  `| Urgent / not urgent correct | ${urgentHits}/${n} (${pct(urgentHits)}) |`,
  `| Urgent matters missed | ${missedUrgent}/${urgentTotal} |`,
  ...(forceMock ? [] : [`| Re-checked on the bigger model | ${rows.filter((r) => r.rechecked).length}/${n} |`]),
  ``,
  ...(forceMock ? [] : costSection(rows, { title: "Cost per enquiry (triage only)" })),
  `| # | Expected area | Got | Expected urgent | Got urgency |`,
  `|---|---|---|---|---|`,
  ...rows.map((r) => `| ${r.id} | ${r.expected_area} | ${r.areaOk ? "" : "**"}${r.got_area}${r.areaOk ? "" : "**"} | ${r.expected_urgent ? "yes" : "no"} | ${r.urgentOk ? "" : "**"}${r.got_urgency}${r.urgentOk ? "" : "**"} |`),
  ``,
].join("\n");

const out = path.join(here, `results-${forceMock ? "mock" : "model"}.md`);
fs.writeFileSync(out, report);
console.log(`\nArea ${pct(areaHits)} · Urgency ${pct(urgentHits)} · Missed urgent ${missedUrgent}/${urgentTotal}`);
console.log(`Report written to ${path.relative(process.cwd(), out)}`);
