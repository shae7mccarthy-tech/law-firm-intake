// Minimal client for the Anthropic Messages API. No SDK needed (Node 18+ has fetch).

const API_URL = "https://api.anthropic.com/v1/messages";

// Data protection: Anthropic keeps prompts and outputs for 30 days on its "covered" models
// (the Fable and Mythos families), instead of not retaining them. Client enquiries must not go
// to those models by accident (e.g. a mistyped MODEL setting), so they are refused here.
// See the compliance pack. Set ALLOW_RETAINED_MODELS=1 only with the firm's written agreement.
const RETAINED_MODELS = /fable|mythos/i;
export function chooseModel(...candidates) {
  const model = candidates.find(Boolean) || "claude-sonnet-5-5";
  if (RETAINED_MODELS.test(model) && process.env.ALLOW_RETAINED_MODELS !== "1") {
    throw new Error(`Model ${model} keeps data for 30 days at Anthropic; not allowed for client enquiries`);
  }
  return model;
}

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

export async function callClaude({ system, user, maxTokens = 1200 }) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set");
  const model = chooseModel(process.env.MODEL);

  const res = await post({ model, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] }, apiKey);

  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Anthropic API error ${res.status}: ${detail.slice(0, 300)}`);
  }

  const data = await res.json();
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
export async function callClaudeMessages({ system, messages, tools, maxTokens = 1500 }) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set");
  const model = chooseModel(process.env.AGENT_MODEL, process.env.MODEL);

  const res = await post({ model, max_tokens: maxTokens, system, messages, tools }, apiKey);
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Anthropic API error ${res.status}: ${detail.slice(0, 300)}`);
  }
  return res.json();
}
