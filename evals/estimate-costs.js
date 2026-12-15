// Estimates what the AI costs per enquiry and per firm per month, without spending anything.
//
//   node evals/estimate-costs.js
//
// For each of the 50 test enquiries it builds the exact requests the live site would send
// (triage, fee-earner note, then every step of the agent loop, using the rule-based agent to
// play the model's part) and counts their input tokens with Anthropic's free token-counting
// endpoint. Output tokens are counted from realistic answers (the hand-written notes and the
// agent's tool calls), plus an allowance for the model's thinking, which can't be counted
// without a real run. Prices are in lib/usage.js.
//
// Needs a key for the token counter (ANTHROPIC_TEST_KEY or ANTHROPIC_API_KEY). Counting tokens
// is free and works even when the account has no credit.
//
// The real figure comes from `npm run eval:agent -- --e2e`, which reports the cost of each
// enquiry from the API's own usage numbers. This script is for when that can't be run.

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
const apiKey = process.env.ANTHROPIC_TEST_KEY || process.env.ANTHROPIC_API_KEY;
if (!apiKey) {
  console.error("Needs ANTHROPIC_TEST_KEY or ANTHROPIC_API_KEY for the (free) token counter.");
  process.exit(1);
}
delete process.env.ANTHROPIC_API_KEY; // nothing in here may make a billed call
delete process.env.RESEND_API_KEY;
delete process.env.SHEET_WEBHOOK_URL;

const { defaultSettings } = await import("../lib/settings.js");
const { assessSystemPrompt, assessUserPrompt, summarySystemPrompt, summaryUserPrompt } = await import("../lib/prompts.js");
const { mockAssess } = await import("../lib/mock.js");
const { runAgent, agentSystemPrompt } = await import("../lib/agent.js");
const { createMockModel } = await import("../lib/agent-mock.js");
const { normaliseSummary } = await import("../lib/triage.js");
const { TOOL_DEFINITIONS } = await import("../lib/tools.js");
const { modelFor } = await import("../lib/claude.js");
const { PRICES, USD_TO_GBP } = await import("../lib/usage.js");

// Assumptions, all changeable from the command line environment.
const THINKING = Number(process.env.THINKING_TOKENS ?? 300); // thinking tokens per call (allowance)
const RECHECK = Number(process.env.RECHECK_RATE ?? 0.3); // share of triages re-run on the bigger model
const SAME_FIRM_WITHIN_5_MIN = 0; // assume each enquiry arrives on its own (cold cache): conservative

async function count(model, body) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch("https://api.anthropic.com/v1/messages/count_tokens", {
      method: "POST",
      headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model, ...body }),
    });
    if (res.ok) return (await res.json()).input_tokens;
    if (res.status === 429 && attempt < 5) { await new Promise((r) => setTimeout(r, 2000 * (attempt + 1))); continue; }
    throw new Error(`count_tokens ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
}
// Tokens in a piece of model output: count it as a message, minus the empty-message overhead.
const overhead = {};
async function outTokens(model, text) {
  overhead[model] ??= await count(model, { messages: [{ role: "user", content: "." }] });
  return Math.max(1, (await count(model, { messages: [{ role: "user", content: text }] })) - overhead[model]);
}

const p = (model) => PRICES[model];
const usd = (model, { input = 0, output = 0, write = 0, read = 0 }) =>
  (input * p(model).input + output * p(model).output + write * p(model).cache_write + read * p(model).cache_read) / 1e6;

const settings = defaultSettings();
const cases = JSON.parse(fs.readFileSync(path.join(here, "agent-cases.json"), "utf8"));

async function estimate(c) {
  const triageModel = modelFor("triage"), checkModel = modelFor("triage_check"), noteModel = modelFor("note"), agentModel = modelFor("agent");
  const assessment = mockAssess(c.enquiry, settings);
  const triageReq = { system: assessSystemPrompt(settings), messages: [{ role: "user", content: assessUserPrompt(c.enquiry) }] };
  const triageOut = (await outTokens(triageModel, JSON.stringify(assessment))) + THINKING;
  const triageIn = await count(triageModel, triageReq);
  const checkIn = await count(checkModel, triageReq);

  const summary = normaliseSummary(c.summary);
  const noteReq = { system: summarySystemPrompt(settings), messages: [{ role: "user", content: summaryUserPrompt({ enquiry: c.enquiry, answers: [], contact: c.contact, assessment }) }] };
  const noteIn = await count(noteModel, noteReq);
  const noteOut = (await outTokens(noteModel, JSON.stringify(c.summary))) + THINKING;

  // Agent: record every request the loop makes, with the rule-based agent answering.
  const requests = [];
  const mock = createMockModel({ summary, enquiry: c.enquiry, settings });
  await runAgent({ enquiry: c.enquiry, answers: [], contact: c.contact, summary, diary: [] }, {
    model: async (req) => {
      const res = await mock(req);
      requests.push({ req: { system: req.system, messages: JSON.parse(JSON.stringify(req.messages)), tools: req.tools }, res });
      return res;
    },
  });
  const steps = [];
  for (const { req, res } of requests) {
    const input = await count(agentModel, { system: req.system, messages: req.messages, tools: TOOL_DEFINITIONS });
    const output = (await outTokens(agentModel, JSON.stringify(res.content))) + THINKING;
    steps.push({ input, output });
  }
  // Without caching every step pays full price for everything it sends.
  const agentNoCache = steps.reduce((a, s) => a + usd(agentModel, { input: s.input, output: s.output }), 0);
  // With caching: each step reads what the previous step sent from cache and writes the rest.
  let agentCached = 0, prev = 0;
  for (const s of steps) {
    agentCached += usd(agentModel, { read: prev, write: s.input - prev, output: s.output });
    prev = s.input;
  }

  const triageSmall = usd(triageModel, { input: triageIn, output: triageOut });
  const triageBig = usd(checkModel, { input: checkIn, output: triageOut });
  const note = usd(noteModel, { input: noteIn, output: noteOut });
  return {
    id: c.id,
    agentSteps: steps.length,
    agentIn: steps.reduce((a, s) => a + s.input, 0),
    before: triageBig + note + agentNoCache, // everything on the bigger model, no caching (the old set-up)
    after: triageSmall + RECHECK * triageBig + note + agentCached,
    parts: { triageSmall, triageBig, note, agentNoCache, agentCached },
  };
}

const rows = [];
for (let i = 0; i < cases.length; i += 4) {
  rows.push(...(await Promise.all(cases.slice(i, i + 4).map(estimate))));
  process.stdout.write(".");
}
console.log("");

const avg = (f) => rows.reduce((a, r) => a + f(r), 0) / rows.length;
const money = (u) => `$${u.toFixed(4)} (£${(u * USD_TO_GBP).toFixed(4)})`;
const month = (u, n) => `£${(u * n * USD_TO_GBP).toFixed(2)}`;
const before = avg((r) => r.before), after = avg((r) => r.after);
const max = Math.max(...rows.map((r) => r.after));

const lines = [
  `# AI cost estimate per enquiry`,
  ``,
  `Estimated on ${new Date().toISOString().slice(0, 10)} from exact input token counts for the 50 test enquiries, with ${THINKING} thinking tokens allowed per call and ${Math.round(RECHECK * 100)}% of triages re-checked on the bigger model. Prices: lib/usage.js. Each enquiry is assumed to arrive on its own, so nothing is shared through the cache between enquiries.`,
  ``,
  `| Per enquiry | Old set-up (one model, no caching) | Now (routing + caching) |`,
  `|---|---|---|`,
  `| Triage | ${money(avg((r) => r.parts.triageBig))} | ${money(avg((r) => r.parts.triageSmall + RECHECK * r.parts.triageBig))} |`,
  `| Fee-earner note | ${money(avg((r) => r.parts.note))} | ${money(avg((r) => r.parts.note))} |`,
  `| Agent (avg ${avg((r) => r.agentSteps).toFixed(1)} steps) | ${money(avg((r) => r.parts.agentNoCache))} | ${money(avg((r) => r.parts.agentCached))} |`,
  `| **Total** | **${money(before)}** | **${money(after)}** |`,
  `| Most expensive of the 50 | | ${money(max)} |`,
  ``,
  `Saving: ${Math.round((1 - after / before) * 100)}% per enquiry.`,
  ``,
  `| Enquiries a month | Old set-up | Now |`,
  `|---|---|---|`,
  ...[100, 300, 600, 1500].map((n) => `| ${n} | ${month(before, n)} | ${month(after, n)} |`),
  ``,
];
const out = path.join(here, "cost-estimate.md");
fs.writeFileSync(out, lines.join("\n"));
console.log(lines.join("\n"));
console.log(`Written to ${path.relative(process.cwd(), out)}`);
