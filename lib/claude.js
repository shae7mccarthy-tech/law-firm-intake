// Minimal client for the Anthropic Messages API. No SDK needed (Node 18+ has fetch).
//
// Cost controls live here, because every AI call in the app comes through this file:
//   - modelFor(step): each step uses the cheapest model that does it well (see STEP_MODELS).
//   - prompt caching on the agent loop, which re-sends the same instructions and tools each step.
//   - every call's token usage is priced and counted (lib/usage.js), and the spend guard stops
//     calls once this deployment's daily or monthly cap is reached.

import { recordUsage, spend } from "./usage.js";

// Which model each step uses by default. Override any of them without a code change with an
// environment variable: MODEL_TRIAGE, MODEL_TRIAGE_CHECK, MODEL_NOTE, MODEL_AGENT.
//   triage        sorts the enquiry (practice area, urgency, follow-up questions): a short,
//                 well-defined job that the small model does well, at about a twentieth of the price.
//   triage_check  re-runs triage on the bigger model when the small one is unsure (lib/triage.js).
//   note          the fee-earner note: the solicitor reads it, so it stays on the bigger model.
//   agent         the actions (conflict check, booking, alerts): stays on the bigger model.
// Anything else (MODEL, or claude-sonnet-5-5) is the fallback for steps not listed here.
export const STEP_MODELS = {
  triage: "claude-haiku-5-5",
  triage_check: "claude-sonnet-5-5",
  note: "claude-sonnet-5-5",
  agent: "claude-sonnet-5-5",
};

export function modelFor(step) {
  const env = process.env[`MODEL_${String(step).toUpperCase()}`];
  if (env) return env;
  if (step === "agent" && process.env.AGENT_MODEL) return process.env.AGENT_MODEL; // older name, still honoured
  return STEP_MODELS[step] || process.env.MODEL || "claude-sonnet-5-5";
}

// Optional effort per step (EFFORT_TRIAGE=low etc.). Unset = the model's own default.
function effortFor(step) {
  const e = process.env[`EFFORT_${String(step).toUpperCase()}`];
  return ["low", "medium", "high"].includes(e) ? { output_config: { effort: e } } : {};
}

const API_URL = "https://api.anthropic.com/v1/messages";

// Retry errors that are usually temporary (rate limited, overloaded, server error, network
// blip), so a brief API hiccup doesn't turn every enquiry into an escalation. Waits as long as
// the API asks (retry-after), capped so a live request still fits the hosting time limit.
const RETRYABLE = new Set([429, 500, 502, 503, 529]);
const MAX_RETRIES = 2;
const MAX_WAIT_MS = 8000;
async function post(body, apiKey) {
  const send = () => fetch(API_URL, {
    method: "POST",
    headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  for (let attempt = 0; ; attempt++) {
    let res = null;
    try {
      res = await send();
      if (!RETRYABLE.has(res.status) || attempt >= MAX_RETRIES) return res;
    } catch (err) {
      if (attempt >= MAX_RETRIES) throw err;
    }
    const asked = Number(res?.headers?.get("retry-after")) * 1000;
    const wait = Math.min(MAX_WAIT_MS, asked > 0 ? asked : 1500 * 2 ** attempt);
    await new Promise((r) => setTimeout(r, wait));
  }
}

// One request, with the spend guard checked first and the usage counted after.
async function request(step, body) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set");
  spend.check();
  const model = body.model || modelFor(step);
  const res = await post({ ...body, ...effortFor(step), model }, apiKey);
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Anthropic API error ${res.status}: ${detail.slice(0, 300)}`);
  }
  const data = await res.json();
  recordUsage({ step, model: data.model || model, usage: data.usage });
  return data;
}

// step: which job this call is for (see STEP_MODELS); picks the model and labels the cost.
export async function callClaude({ system, user, maxTokens = 1200, step = "default", model }) {
  const data = await request(step, { model, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] });
  if (data.stop_reason === "max_tokens") {
    throw new Error(`Model response hit max_tokens (${maxTokens}) and was cut off`);
  }
  const text = (data.content || [])
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("");
  return parseJson(text);
}

// Models sometimes wrap JSON in a code fence or a sentence. Take the outermost object.
export function parseJson(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1) throw new Error("Model did not return JSON");
  return JSON.parse(text.slice(start, end + 1));
}

// Lower-level call used by the agent: full conversation plus tools, returns the raw response
// so the agent loop can read tool_use blocks and stop_reason.
//
// Prompt caching: the agent sends the same tools and instructions on every step, plus the
// conversation so far. Two cache markers:
//   - on the instructions, so the tools + instructions are read from cache on every later step
//     (and by the next enquiry for the same firm, if it comes within 5 minutes);
//   - automatic caching on the conversation, so each step reads the previous steps from cache
//     and only pays full price for the newest tool results.
// A cached token costs a tenth (or less) of a normal one; writing it costs 1.25x once.
// The instructions must stay byte-identical between steps for this to work, so nothing that
// changes per enquiry (dates, names) goes in the system prompt.
export async function callClaudeMessages({ system, messages, tools, maxTokens = 1500, step = "agent", model }) {
  return request(step, {
    model,
    max_tokens: maxTokens,
    system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
    messages,
    tools,
    cache_control: { type: "ephemeral" },
  });
}
