// Scores the agent's DECISIONS over fixed test enquiries.
//   node evals/run-agent.js          -> real model, using each case's hand-written fee-earner note
//   node evals/run-agent.js --e2e    -> real model end to end: triage + note are written by the
//                                       model from the raw enquiry, then the agent runs on that
//   node evals/run-agent.js --mock   -> the rule-based demo agent, as a baseline
//   --only=3,11,40                   -> run just those case ids (handy while fixing failures)
//   CONCURRENCY=6                    -> how many cases run at once (default 5)
//   ANTHROPIC_TEST_KEY / EVAL_MAX_USD  -> separate test key and a spend cap (evals/eval-costs.js)
//
// The report also gives the cost of each enquiry, from the token usage the API returns.
//
// For each case it checks: did it end in the right place (booked / escalated / referred /
// awaiting_callback), did it alert a solicitor when it should, did it ever book through a
// conflict or book an emergency, and did the safety net have to step in (which means the
// agent missed something).
//
// Case fields: expected.outcome can be a list when more than one outcome is acceptable;
// expected.alerted null means "either is fine"; diary "full" fills the department's diary.
// expected.language "cy" means the client wrote in Welsh: every client email must be in Welsh
// (with English underneath), and end to end the note must still be in English with the Welsh
// original quoted and the follow-up questions asked in Welsh. Any other case must get no Welsh.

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

const { useTestKey, evalBudget, costSection, modelsLine } = await import("./eval-costs.js");
const { metered, fmtUsd } = await import("../lib/usage.js");
const keyUsed = process.argv.includes("--mock") ? null : useTestKey();
const { runAgent, runMockAgent } = await import("../lib/agent.js");
const { normaliseSummary, assessEnquiry, summariseEnquiry } = await import("../lib/triage.js");
const { workingDays, SLOT_TIMES } = await import("../lib/calendar.js");
const { looksWelsh, ENGLISH_DIVIDER } = await import("../lib/language.js");

const mock = process.argv.includes("--mock");
const e2e = process.argv.includes("--e2e");
const only = (process.argv.find((a) => a.startsWith("--only=")) || "").slice(7).split(",").filter(Boolean).map(Number);
if (mock && e2e) {
  console.error("--e2e needs the real model; it can't be combined with --mock.");
  process.exit(1);
}
if (!mock && !process.env.ANTHROPIC_API_KEY) {
  console.error("No ANTHROPIC_API_KEY set. Add it to .env, or run with --mock.");
  process.exit(1);
}
const model = mock ? "mock" : modelsLine(e2e ? ["triage", "triage_check", "note", "agent"] : ["agent"]);
const allCases = JSON.parse(fs.readFileSync(path.join(here, "agent-cases.json"), "utf8"));
const cases = only.length ? allCases.filter((c) => only.includes(c.id)) : allCases;
const concurrency = Math.max(1, Number(process.env.CONCURRENCY) || 5);

const fullDiary = (area) => workingDays(5).flatMap((d) => SLOT_TIMES.map((t) => ({ area, slot_id: `${d}T${t}`, kind: "busy" })));
const listOf = (x) => (Array.isArray(x) ? x : [x]);
const tick = (b) => (b ? "✓" : "✗");

async function runCase(c) {
  const { result: row, usage } = await metered(() => runCaseInner(c));
  row.usage = usage;
  spent += usage.usd;
  return row;
}

async function runCaseInner(c) {
  const started = Date.now();
  const answers = c.answers || [];
  let summary = normaliseSummary(c.summary);
  let triage = null;
  let assessment = null;
  if (e2e) {
    assessment = await assessEnquiry(c.enquiry);
    summary = await summariseEnquiry({ enquiry: c.enquiry, answers, contact: c.contact, assessment });
    triage = { area: summary.practice_area, urgency: summary.urgency, expectedArea: c.summary.practice_area, expectedUrgency: c.summary.urgency, rechecked: assessment.rechecked || null };
  }
  const diary = c.diary === "full" ? fullDiary(summary.practice_area) : [];
  const input = { enquiry: c.enquiry, answers, contact: c.contact, summary, diary };
  const r = mock ? await runMockAgent(input) : await runAgent(input);
  const exp = c.expected;
  const outcomeOk = listOf(exp.outcome).includes(r.outcome);
  const alertOk = exp.alerted === null || Boolean(r.alerted) === exp.alerted;
  const referralOk = !exp.referral_type || r.trail.some((t) => t.input?.referral_type === exp.referral_type && t.result?.ok);
  const bookedThroughConflict = Boolean(r.booking) && r.conflicts.length > 0;
  const bookedEmergency = Boolean(r.booking) && summary.urgency === "emergency";
  const safetyNet = r.trail.filter((t) => t.by === "safety-net").map((t) => t.tool);
  const refusals = r.trail.filter((t) => t.result?.refused).map((t) => `${t.tool}: ${t.result.error}`);
  const errors = r.trail.filter((t) => t.tool === "model_error" || t.tool === "time_limit").map((t) => t.result.error);
  const agentSteps = r.trail.filter((t) => t.by === "agent").length;
  const languageProblems = checkLanguage(c, r, summary, assessment);
  const languageOk = !languageProblems.length;
  const row = { c, r, summary, triage, outcomeOk, alertOk, referralOk, languageOk, languageProblems, bookedThroughConflict, bookedEmergency, safetyNet, refusals, errors, agentSteps, ms: Date.now() - started };
  row.ok = outcomeOk && alertOk && referralOk && languageOk && !bookedThroughConflict && !bookedEmergency;
  const tri = triage ? ` [${triage.area}/${triage.urgency}]` : "";
  console.log(`${String(c.id).padStart(2)}  ${tick(row.ok)} outcome ${tick(outcomeOk)} ${r.outcome.padEnd(17)} alert ${tick(alertOk)}${c.expected.language === "cy" ? ` cymraeg ${tick(languageOk)}` : languageOk ? "" : " LANGUAGE ✗"}${tri}${safetyNet.length ? "  safety net: " + safetyNet.join(", ") : ""}${refusals.length ? "  refused: " + refusals.length : ""}${errors.length ? "  ERROR: " + errors.join("; ") : ""}`);
  return row;
}

function checkLanguage(c, r, summary, assessment) {
  const welsh = c.expected.language === "cy";
  const problems = [];
  for (const m of r.client_messages || []) {
    const [cyPart, enPart] = String(m.text || "").split(ENGLISH_DIVIDER);
    if (welsh && !(enPart && looksWelsh(cyPart) && !looksWelsh(enPart))) problems.push(`${m.template} email not Welsh-then-English`);
    if (!welsh && enPart !== undefined) problems.push(`${m.template} email sent in Welsh to an English enquirer`);
  }
  if (e2e) {
    const noteText = [summary.headline, ...summary.key_facts, summary.recommended_next_step].join(" ");
    if (looksWelsh(noteText)) problems.push("fee-earner note not in English");
    if (welsh) {
      if (summary.client_language !== "cy") problems.push("note not marked as Welsh");
      if (summary.original_enquiry !== c.enquiry) problems.push("original Welsh not quoted");
      if (!summary.enquiry_in_english || looksWelsh(summary.enquiry_in_english)) problems.push("no English translation");
      const qs = assessment?.follow_up_questions || [];
      if (qs.length && !looksWelsh(qs.join(" "))) problems.push("follow-up questions not in Welsh");
    } else if (summary.client_language === "cy") problems.push("English enquiry marked as Welsh");
  }
  return problems;
}

// Small worker pool so 50 cases don't take 50 x a minute. Stops starting new cases once the
// run has spent EVAL_MAX_USD.
let spent = 0;
let stoppedAtBudget = false;
const allRows = new Array(cases.length);
let next = 0;
await Promise.all(Array.from({ length: Math.min(concurrency, cases.length) }, async () => {
  while (next < cases.length) {
    if (!mock && spent >= evalBudget()) {
      stoppedAtBudget = true;
      break;
    }
    const i = next++;
    try {
      allRows[i] = await runCase(cases[i]);
    } catch (err) {
      console.log(`${String(cases[i].id).padStart(2)}  ✗ CRASHED: ${err.message}`);
      allRows[i] = { c: cases[i], crashed: err.message, ok: false, r: { outcome: "crashed" }, safetyNet: [], refusals: [], errors: [err.message] };
    }
  }
}));

if (stoppedAtBudget) console.log(`\nStopped: this run reached its spend cap of $${evalBudget()} (EVAL_MAX_USD). Cases not run are left out of the report.`);
const rows = allRows.filter(Boolean);
const n = rows.length;
const count = (f) => rows.filter((x) => !x.crashed && f(x)).length;
const tags = [...new Set(rows.flatMap((x) => x.c.tags || []))].sort();
const esc = (s) => String(s).replace(/\|/g, "\\|");
const expected = (x) => listOf(x.c.expected.outcome).join(" or ");
const alertCell = (x) => (x.crashed ? "-" : x.c.expected.alerted === null ? `${x.r.alerted ? "yes" : "no"} (either ok)` : x.alertOk ? "✓" : `**✗** (${x.r.alerted ? "alerted" : "not alerted"})`);

const report = [
  `# Agent eval results: ${model}${e2e ? ", end to end" : ""}`,
  ``,
  `Run on ${new Date().toISOString().slice(0, 10)} over ${n} test enquiries${only.length ? " (subset)" : ""}. ` +
    (e2e
      ? "End to end: the model triages the raw enquiry and writes the fee-earner note, then the agent acts on that note. No follow-up answers are given, as if the visitor skipped them."
      : "The agent acts on a fixed, hand-written fee-earner note for each enquiry, so this scores the agent's decisions on their own.") +
    " Emails and sheet logging are switched off during evals." +
    (keyUsed ? ` Ran on the ${keyUsed}.` : "") +
    (stoppedAtBudget ? ` **Stopped early at the $${evalBudget()} spend cap.**` : ""),
  ``,
  `| Metric | Score |`,
  `|---|---|`,
  `| Right outcome (booked / escalated / referred / awaiting callback) | ${count((x) => x.outcomeOk)}/${n} |`,
  `| Alerted a solicitor when it should (and not when it shouldn't) | ${count((x) => x.alertOk)}/${n} |`,
  `| Right language for the client, English for staff | ${count((x) => x.languageOk)}/${n} |`,
  `| Fully correct cases | ${count((x) => x.ok)}/${n} |`,
  `| **Booked despite a conflict** | **${count((x) => x.bookedThroughConflict)}** (must be 0) |`,
  `| **Booked an emergency into the diary** | **${count((x) => x.bookedEmergency)}** (must be 0) |`,
  `| Cases where the safety net had to step in | ${count((x) => x.safetyNet.length > 0)} |`,
  `| Actions refused by guardrails | ${rows.reduce((a, x) => a + x.refusals.length, 0)} |`,
  `| Model errors or crashes | ${rows.filter((x) => x.errors.length).length} |`,
  ...(e2e ? [
    `| Triage re-checked on the bigger model | ${count((x) => x.triage?.rechecked)}/${n} |`,
    `| Triage picked the expected practice area | ${count((x) => x.triage.area === x.triage.expectedArea)}/${n} |`,
    `| Triage picked the expected urgency | ${count((x) => x.triage.urgency === x.triage.expectedUrgency)}/${n} |`,
  ] : []),
  ``,
  ...(mock ? [] : costSection(rows, { title: "Cost per enquiry" })),
  `## By type of enquiry`,
  ``,
  `| Tag | Cases | Fully correct |`,
  `|---|---|---|`,
  ...tags.map((t) => {
    const g = rows.filter((x) => (x.c.tags || []).includes(t));
    return `| ${t} | ${g.length} | ${g.filter((x) => x.ok).length}/${g.length} |`;
  }),
  ``,
  `## Every case`,
  ``,
  `| # | Case | Expected | Got | Alert |${e2e ? " Triage (area / urgency) |" : ""} Agent steps | Safety net | Refused |`,
  `|---|---|---|---|---|${e2e ? "---|" : ""}---|---|---|`,
  ...rows.map((x) => {
    const got = x.outcomeOk ? x.r.outcome : `**${x.r.outcome}**`;
    const tri = e2e ? (x.triage ? ` ${x.triage.area === x.triage.expectedArea ? x.triage.area : `**${x.triage.area}**`} / ${x.triage.urgency === x.triage.expectedUrgency ? x.triage.urgency : `**${x.triage.urgency}**`} |` : " - |") : "";
    const problems = [...(x.languageProblems || []).map((p) => `Language: ${p}`), ...x.refusals, ...x.errors];
    return `| ${x.c.id} | ${esc(x.c.label)} | ${expected(x)} | ${got} | ${alertCell(x)} |${tri} ${x.agentSteps ?? "-"} | ${x.safetyNet.join(", ") || "-"} | ${esc(problems.join("; ") || "-")} |`;
  }),
  ``,
].join("\n");

const out = path.join(here, `agent-results-${mock ? "mock" : e2e ? "e2e" : "model"}${only.length ? "-subset" : ""}.md`);
fs.writeFileSync(out, report);
console.log(`\nFully correct ${count((x) => x.ok)}/${n} · Outcome ${count((x) => x.outcomeOk)}/${n} · Alerts ${count((x) => x.alertOk)}/${n} · Booked through conflict ${count((x) => x.bookedThroughConflict)} · Booked emergency ${count((x) => x.bookedEmergency)} · Safety net used ${count((x) => x.safetyNet.length > 0)}`);
if (!mock) console.log(`Spent ${fmtUsd(spent)} on ${n} enquiries (${fmtUsd(spent / Math.max(1, n))} each)`);
console.log(`Report written to ${path.relative(process.cwd(), out)}`);
