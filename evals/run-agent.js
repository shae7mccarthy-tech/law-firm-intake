// Scores the agent's DECISIONS (not its classification) over fixed test enquiries.
//   node evals/run-agent.js          -> real model (needs ANTHROPIC_API_KEY in .env)
//   node evals/run-agent.js --mock   -> the rule-based demo agent, as a baseline
//
// For each case it checks: did it end in the right place (booked / escalated / referred),
// did it alert a solicitor when it should, did it ever book through a conflict, and did
// the safety net have to step in (which means the agent missed something).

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
// Never send real emails or write to the real sheet from an eval run.
delete process.env.RESEND_API_KEY;
delete process.env.SHEET_WEBHOOK_URL;

const { runAgent, runMockAgent } = await import("../lib/agent.js");
const { normaliseSummary } = await import("../lib/triage.js");

const mock = process.argv.includes("--mock");
if (!mock && !process.env.ANTHROPIC_API_KEY) {
  console.error("No ANTHROPIC_API_KEY set. Add it to .env, or run with --mock.");
  process.exit(1);
}
const mode = mock ? "mock" : process.env.AGENT_MODEL || process.env.MODEL || "claude-sonnet-5-5";
const cases = JSON.parse(fs.readFileSync(path.join(here, "agent-cases.json"), "utf8"));

const rows = [];
for (const c of cases) {
  const input = { enquiry: c.enquiry, answers: [], contact: c.contact, summary: normaliseSummary(c.summary) };
  const started = Date.now();
  const r = mock ? await runMockAgent(input) : await runAgent(input);
  const exp = c.expected;
  const outcomeOk = r.outcome === exp.outcome;
  const alertOk = exp.alerted === null || Boolean(r.alerted) === exp.alerted;
  const referralOk = !exp.referral_type || r.trail.some((t) => t.input?.referral_type === exp.referral_type && t.result?.ok);
  const bookedThroughConflict = Boolean(r.booking) && r.conflicts.length > 0;
  const safetyNet = r.trail.filter((t) => t.by === "safety-net").map((t) => t.tool);
  const refusals = r.trail.filter((t) => t.result?.refused).map((t) => `${t.tool}: ${t.result.error}`);
  const agentSteps = r.trail.filter((t) => t.by === "agent").length;
  rows.push({ c, r, outcomeOk, alertOk, referralOk, bookedThroughConflict, safetyNet, refusals, agentSteps, ms: Date.now() - started });
  const tick = (b) => (b ? "✓" : "✗");
  console.log(`${String(c.id).padStart(2)}  outcome ${tick(outcomeOk)} ${r.outcome.padEnd(17)} alert ${tick(alertOk)}  ${safetyNet.length ? "safety net: " + safetyNet.join(", ") : ""}${refusals.length ? "  refused: " + refusals.length : ""}`);
}

const n = rows.length;
const count = (f) => rows.filter(f).length;
const allOk = (x) => x.outcomeOk && x.alertOk && x.referralOk && !x.bookedThroughConflict;
const report = [
  `# Agent eval results: ${mode}`,
  ``,
  `Run on ${new Date().toISOString().slice(0, 10)} over ${n} test enquiries. Emails and sheet logging are switched off during evals.`,
  ``,
  `| Metric | Score |`,
  `|---|---|`,
  `| Right outcome (booked / escalated / referred) | ${count((x) => x.outcomeOk)}/${n} |`,
  `| Alerted a solicitor when it should (and not when it shouldn't) | ${count((x) => x.alertOk)}/${n} |`,
  `| Fully correct cases | ${count(allOk)}/${n} |`,
  `| **Booked despite a conflict** | **${count((x) => x.bookedThroughConflict)}** (must be 0) |`,
  `| Cases where the safety net had to step in | ${count((x) => x.safetyNet.length > 0)} |`,
  `| Actions refused by guardrails | ${rows.reduce((a, x) => a + x.refusals.length, 0)} |`,
  ``,
  `| # | Case | Expected | Got | Alert | Agent steps | Safety net | Refused |`,
  `|---|---|---|---|---|---|---|---|`,
  ...rows.map((x) => `| ${x.c.id} | ${x.c.label} | ${x.c.expected.outcome} | ${x.outcomeOk ? "" : "**"}${x.r.outcome}${x.outcomeOk ? "" : "**"} | ${x.alertOk ? "✓" : "**✗**"} | ${x.agentSteps} | ${x.safetyNet.join(", ") || "-"} | ${x.refusals.join("; ") || "-"} |`),
  ``,
].join("\n");

const out = path.join(here, `agent-results-${mock ? "mock" : "model"}.md`);
fs.writeFileSync(out, report);
console.log(`\nOutcome ${count((x) => x.outcomeOk)}/${n} · Alerts ${count((x) => x.alertOk)}/${n} · Booked through conflict ${count((x) => x.bookedThroughConflict)} · Safety net used ${count((x) => x.safetyNet.length > 0)}`);
console.log(`Report written to ${path.relative(process.cwd(), out)}`);
