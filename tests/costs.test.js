// AI cost controls: model routing, prompt caching, usage metering, the spend guard and the
// spam/rate limits. Runs offline: the Anthropic API is replaced by a fake fetch. `npm test`.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

delete process.env.SHEET_WEBHOOK_URL;
delete process.env.RESEND_API_KEY;
for (const k of ["MODEL", "AGENT_MODEL", "MODEL_TRIAGE", "MODEL_TRIAGE_CHECK", "MODEL_NOTE", "MODEL_AGENT", "TRIAGE_CHECK", "TRIAGE_CHECK_BELOW", "AI_DAILY_BUDGET_USD", "AI_MONTHLY_BUDGET_USD"]) delete process.env[k];

const { modelFor, callClaude, callClaudeMessages } = await import("../lib/claude.js");
const { costOf, metered, spend, BudgetExceeded } = await import("../lib/usage.js");
const { assessEnquiry, needsCheck } = await import("../lib/triage.js");
const { defaultSettings } = await import("../lib/settings.js");
const guard = await import("../lib/guard.js");
const { default: handler } = await import("../api/triage.js");

// ---------- fake Anthropic API ----------
let sent = [];
let reply = () => ({ practice_area: "employment", confidence: 0.95, urgency: "standard" });
const usage = { input_tokens: 1000, output_tokens: 200, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body);
  sent.push(body);
  const out = reply(body);
  return new Response(JSON.stringify({ model: body.model, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(out) }], usage }), { status: 200 });
};

beforeEach(() => {
  sent = [];
  reply = () => ({ practice_area: "employment", confidence: 0.95, urgency: "standard" });
  process.env.ANTHROPIC_API_KEY = "test-key";
  delete process.env.AI_DAILY_BUDGET_USD;
  delete process.env.MODEL_TRIAGE;
  delete process.env.TRIAGE_CHECK;
  spend.reset();
  guard.resetGuard();
});

const ENQUIRY = "I was dismissed from my job last week after raising a grievance about my manager.";

// ---------- routing ----------
test("each step has its own model, and each can be overridden from the environment", () => {
  assert.equal(modelFor("triage"), "claude-haiku-5-5");
  assert.equal(modelFor("triage_check"), "claude-sonnet-5-5");
  assert.equal(modelFor("note"), "claude-sonnet-5-5");
  assert.equal(modelFor("agent"), "claude-sonnet-5-5");
  process.env.MODEL_TRIAGE = "claude-sonnet-5-5";
  assert.equal(modelFor("triage"), "claude-sonnet-5-5");
});

test("a confident, in-scope, non-emergency triage stays on the small model", async () => {
  const a = await assessEnquiry(ENQUIRY);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].model, "claude-haiku-5-5");
  assert.equal(a.practice_area, "employment");
  assert.equal(a.rechecked, undefined);
});

for (const [label, small, why] of [
  ["low confidence", { practice_area: "employment", confidence: 0.5, urgency: "standard" }, "low confidence"],
  ["turning the client away", { practice_area: "other", confidence: 0.99, urgency: "standard" }, "would refer the client elsewhere"],
  ["a possible emergency", { practice_area: "family", confidence: 0.99, urgency: "emergency" }, "possible emergency"],
  ["an unknown practice area", { practice_area: "tax", confidence: 0.99, urgency: "standard" }, "unknown practice area"],
]) {
  test(`triage is re-checked on the bigger model for ${label}`, async () => {
    reply = (body) => (body.model === "claude-haiku-5-5" ? small : { practice_area: "employment", confidence: 0.9, urgency: "urgent" });
    const a = await assessEnquiry(ENQUIRY);
    assert.deepEqual(sent.map((b) => b.model), ["claude-haiku-5-5", "claude-sonnet-5-5"]);
    assert.equal(a.rechecked, why);
    assert.equal(a.urgency, "urgent", "the bigger model's answer is the one used");
  });
}

test("TRIAGE_CHECK=off keeps a parsed answer on the small model", async () => {
  process.env.TRIAGE_CHECK = "off";
  reply = () => ({ practice_area: "employment", confidence: 0.3, urgency: "standard" });
  await assessEnquiry(ENQUIRY);
  assert.equal(sent.length, 1);
});

test("needsCheck passes a good answer", () => {
  assert.equal(needsCheck({ practice_area: "family", confidence: 0.9, urgency: "urgent" }, defaultSettings()), null);
  assert.equal(needsCheck(null, defaultSettings()), "no answer");
});

// ---------- caching ----------
test("the agent loop marks its instructions and conversation for caching", async () => {
  await callClaudeMessages({ system: "Instructions", messages: [{ role: "user", content: "hi" }], tools: [] });
  const body = sent[0];
  assert.equal(body.model, "claude-sonnet-5-5");
  assert.deepEqual(body.system, [{ type: "text", text: "Instructions", cache_control: { type: "ephemeral" } }]);
  assert.deepEqual(body.cache_control, { type: "ephemeral" });
});

test("one-off calls (triage, note) don't pay to write a cache", async () => {
  await callClaude({ system: "s", user: "u", step: "note" });
  assert.equal(sent[0].cache_control, undefined);
  assert.equal(typeof sent[0].system, "string");
});

test("the agent's instructions don't change between enquiries, so the cache can be reused", async () => {
  const { agentSystemPrompt } = await import("../lib/agent.js");
  assert.equal(agentSystemPrompt(defaultSettings()), agentSystemPrompt(defaultSettings()));
  assert.doesNotMatch(agentSystemPrompt(defaultSettings()), /\b20\d\d\b/, "no dates in the cached instructions");
});

// ---------- metering ----------
test("costs are priced per model and added up per enquiry", async () => {
  assert.equal(costOf("claude-sonnet-5-5", { input_tokens: 1e6 }), 2);
  assert.equal(costOf("claude-haiku-5-5", { output_tokens: 1e6 }), 0.5);
  assert.equal(costOf("claude-sonnet-5-5", { cache_read_input_tokens: 1e6 }), 0.1);
  reply = (body) => (body.model === "claude-haiku-5-5" ? { practice_area: "other", confidence: 1, urgency: "low" } : { practice_area: "employment", confidence: 1, urgency: "standard" });
  const { usage: u } = await metered(() => assessEnquiry(ENQUIRY));
  assert.equal(u.calls, 2);
  assert.deepEqual(Object.keys(u.by_step).sort(), ["triage", "triage_check"]);
  const expected = costOf("claude-haiku-5-5", usage) + costOf("claude-sonnet-5-5", usage);
  assert.ok(Math.abs(u.usd - expected) < 1e-12);
});

// ---------- spend guard ----------
test("once the daily cap is used up, no more calls are made and triage falls back to rules", async () => {
  process.env.AI_DAILY_BUDGET_USD = "0.001";
  spend.add(0.002);
  const a = await assessEnquiry(ENQUIRY);
  assert.equal(sent.length, 0, "no API call");
  assert.equal(a.ai_unavailable, true);
  assert.equal(a.practice_area, "employment");
  await assert.rejects(() => callClaude({ system: "s", user: "u" }), BudgetExceeded);
});

test("the agent hands the enquiry to a person when the budget runs out mid-run", async () => {
  process.env.AI_DAILY_BUDGET_USD = "0.001";
  spend.add(0.002);
  const { runAgent } = await import("../lib/agent.js");
  const summary = { headline: "x", practice_area: "employment", urgency: "standard", other_parties: [], key_facts: [], key_dates: [], risk_flags: [], recommended_next_step: "", questions_for_call: [] };
  const r = await runAgent({ enquiry: ENQUIRY, contact: { name: "Sam", email: "sam@example.com" }, summary });
  assert.equal(r.outcome, "escalated");
  assert.equal(r.safety_net_used, true);
});

// ---------- spam and rate limits ----------
test("rate limits: per sender per hour, and one cap for everyone", () => {
  process.env.RATE_LIMIT_PER_HOUR = "3";
  process.env.AI_REQUESTS_PER_HOUR = "5";
  const now = Date.now();
  assert.equal(guard.checkRate(["ip:a"], now), null);
  assert.equal(guard.checkRate(["ip:a"], now), null);
  assert.equal(guard.checkRate(["ip:a"], now), null);
  assert.equal(guard.checkRate(["ip:a"], now), "sender_hourly");
  assert.equal(guard.checkRate(["ip:a"], now + 3600_001), null, "the hour moves on");
  assert.equal(guard.checkRate(["ip:b"], now + 3600_002), null);
  for (const ip of ["c", "d", "e", "f"]) guard.checkRate([`ip:${ip}`], now + 3600_003);
  assert.equal(guard.checkRate(["ip:g"], now + 3600_004), "busy", "a bot on many addresses still hits the overall cap");
  delete process.env.RATE_LIMIT_PER_HOUR;
  delete process.env.AI_REQUESTS_PER_HOUR;
});

test("junk filter: links and gibberish, but not real enquiries", () => {
  assert.ok(guard.looksLikeJunk("buy now http://a.com http://b.com www.c.com cheap"));
  assert.ok(guard.looksLikeJunk("$$$$ 1234 5678 #### !!!! ????"));
  assert.equal(guard.looksLikeJunk(ENQUIRY), null);
  assert.equal(guard.looksLikeJunk("Cefais fy niswyddo o'r gwaith wythnos diwethaf."), null, "Welsh is fine");
  assert.equal(guard.looksLikeJunk("Completion is 12/01/2027, buying 14 High St, CF10 1AA, price £215,000."), null);
});

// ---------- the endpoint ----------
function call(body, ip = "1.2.3.4") {
  return new Promise((resolve) => {
    const res = {
      statusCode: 0,
      headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      end(s) { resolve({ status: this.statusCode, body: JSON.parse(s) }); },
    };
    handler({ method: "POST", body: JSON.stringify(body), headers: { "x-forwarded-for": ip } }, res);
  });
}

test("a filled spam trap gets no AI call", async () => {
  const r = await call({ action: "assess", enquiry: ENQUIRY, website: "http://spam.example" });
  assert.equal(r.status, 400);
  assert.equal(sent.length, 0);
});

test("the same enquiry sent twice is only triaged once", async () => {
  const a = await call({ action: "assess", enquiry: ENQUIRY });
  const b = await call({ action: "assess", enquiry: ENQUIRY });
  assert.equal(a.status, 200);
  assert.deepEqual(b.body.assessment, a.body.assessment);
  assert.equal(sent.length, 1);
});

test("too many enquiries from one connection are refused before any AI call", async () => {
  process.env.RATE_LIMIT_PER_HOUR = "2";
  for (let i = 0; i < 2; i++) assert.equal((await call({ action: "assess", enquiry: `${ENQUIRY} (${i})` }, "9.9.9.9")).status, 200);
  const before = sent.length;
  const r = await call({ action: "assess", enquiry: `${ENQUIRY} (again)` }, "9.9.9.9");
  assert.equal(r.status, 429);
  assert.equal(sent.length, before);
  delete process.env.RATE_LIMIT_PER_HOUR;
});
