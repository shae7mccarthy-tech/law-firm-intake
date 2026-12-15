// POST /api/triage
// Every action also takes "settings": the firm's settings from the settings page (optional;
// checked by lib/settings.js, defaults used if missing).
// { action: "firm" }                                                    -> { firm, window, demo }
// { action: "settings", settings }                                      -> { settings, warnings, previews, defaults, ... }
// { action: "assess", enquiry }                                         -> { assessment, demo }
// { action: "submit", enquiry, answers, contact, assessment, diary }    -> { summary, agent, demo }
// { action: "simulate", enquiry, contact, diary }                       -> { assessment, summary, agent, demo }
//
// "submit" writes the fee-earner note AND runs the agent in one server-side request, so an
// enquiry can't be lost if the visitor closes the tab halfway, and the note is never taken
// from the browser. "diary" is the visitor's own simulated diary (see lib/calendar.js).
// Works as a Vercel serverless function and with the local server.js.

import { assessEnquiry, summariseEnquiry, isDemoMode } from "../lib/triage.js";
import { logToSheet } from "../lib/sheet.js";
import { runAgent, runMockAgent } from "../lib/agent.js";
import { diaryWindow } from "../lib/calendar.js";
import { FIRM } from "../lib/firm.js";
import { checkRate, clientIp, isHoneypotFilled, looksLikeJunk, fingerprint, recall, remember, REFUSAL_MESSAGES } from "../lib/guard.js";
import { metered, fmtUsd } from "../lib/usage.js";
import { cleanSettings, defaultSettings, previewTemplates, enabledAreas, PLACEHOLDERS, TEMPLATE_RULES, TEMPLATE_NAMES, FOOTER, POLICE_STATION_LINE, LIMITS } from "../lib/settings.js";

const MAX_ENQUIRY = 4000;
const MAX_ANSWER = 1000;
// Vercel stops the function at 60s (vercel.json). Finish the agent well before that.
const TIME_BUDGET_MS = 50_000;

// Spam, bots and rate limits: see lib/guard.js. Cost of each request: see lib/usage.js.
export default async function handler(req, res) {
  const started = Date.now();
  if (req.method !== "POST") return send(res, 405, { error: "Use POST" });

  let body = req.body;
  try {
    if (typeof body === "string") body = JSON.parse(body || "{}");
  } catch {
    return send(res, 400, { error: "Invalid JSON" });
  }
  body = body || {};
  const { settings, warnings } = cleanSettings(body.settings);

  // Firm details for the back-office view. Cheap and uses no AI, so not rate limited.
  if (body.action === "firm") {
    return send(res, 200, {
      firm: {
        name: settings.firm_name,
        departments: Object.fromEntries(enabledAreas(settings).map((a) => [a.key, { label: a.label, head: a.head }])),
        areas: Object.fromEntries(settings.practice_areas.map((a) => [a.key, a.label])),
        supervisor: settings.supervisor.name,
        conflict_records: FIRM.conflictRecords,
      },
      window: diaryWindow(),
      demo: isDemoMode(),
    });
  }

  // Check settings from the settings page and show what the client emails will look like.
  // Uses no AI, so not rate limited.
  if (body.action === "settings") {
    return send(res, 200, {
      settings,
      warnings,
      previews: previewTemplates(settings),
      defaults: defaultSettings(),
      placeholders: PLACEHOLDERS,
      template_placeholders: Object.fromEntries(Object.entries(TEMPLATE_RULES).map(([k, r]) => [k, r.allowed])),
      template_names: TEMPLATE_NAMES,
      fixed_text: { footer: FOOTER, police_station: POLICE_STATION_LINE },
      limits: LIMITS,
      demo: isDemoMode(),
    });
  }

  // Everything below can call the AI, so it goes through the spam checks first.
  if (isHoneypotFilled(body)) return send(res, 400, { error: REFUSAL_MESSAGES.honeypot });

  const enquiry = String(body.enquiry || "").trim().slice(0, MAX_ENQUIRY);
  if (enquiry.length < 10) {
    return send(res, 400, { error: "Please tell us a little more about your enquiry." });
  }
  if (looksLikeJunk(enquiry)) return send(res, 400, { error: REFUSAL_MESSAGES.junk });

  // The same enquiry triaged again within 10 minutes (refresh, double click, back button)
  // gets the earlier answer, with no new AI call and without counting against the limits.
  const assessKey = body.action === "assess" ? fingerprint("assess", enquiry, settings) : null;
  const repeat = assessKey && recall(assessKey);
  if (repeat) return send(res, 200, { assessment: repeat, demo: isDemoMode() });

  const refused = checkRate([`ip:${clientIp(req)}`]);
  if (refused) return send(res, 429, { error: REFUSAL_MESSAGES[refused] });

  const answers = (Array.isArray(body.answers) ? body.answers : []).slice(0, 3).map((a) => ({
    question: String(a?.question || "").slice(0, 300),
    answer: String(a?.answer || "").slice(0, MAX_ANSWER),
  }));
  const contact = {
    name: String(body.contact?.name || "").slice(0, 120),
    email: String(body.contact?.email || "").slice(0, 200),
    phone: String(body.contact?.phone || "").slice(0, 40),
  };
  const diary = Array.isArray(body.diary) ? body.diary : [];

  try {
    if (body.action === "assess") {
      const { result: assessment, usage } = await metered(() => assessEnquiry(enquiry, { settings }));
      logCost("assess", usage);
      if (!assessment.ai_unavailable) remember(assessKey, assessment);
      return send(res, 200, { assessment, demo: isDemoMode() });
    }

    if (body.action === "submit" || body.action === "simulate") {
      const { result, usage } = await metered(() => submit(body, { enquiry, answers, contact, diary, settings, started }));
      logCost(body.action, usage);
      return send(res, result.status, result.payload);
    }

    return send(res, 400, { error: "Unknown action" });
  } catch (err) {
    console.error(err);
    return send(res, 500, { error: "Sorry, something went wrong. Please call the office instead." });
  }
}

// One log line per AI request with what it cost, so spend per enquiry shows in the hosting logs.
function logCost(action, u) {
  if (!u.calls) return;
  const steps = Object.entries(u.by_step).map(([k, v]) => `${k}=${fmtUsd(v.usd)}`).join(" ");
  console.log(`[ai-cost] ${action} ${fmtUsd(u.usd)} calls=${u.calls} in=${u.input_tokens} out=${u.output_tokens} cache_read=${u.cache_read_tokens} cache_write=${u.cache_write_tokens} ${steps}`);
}

async function submit(body, { enquiry, answers, contact, diary, settings, started }) {
  const assessment = body.action === "simulate" ? await assessEnquiry(enquiry, { settings }) : body.assessment;
  const summary = await summariseEnquiry({ enquiry, answers, contact, assessment }, { settings });
  const input = { enquiry, answers, contact, summary, diary, settings: body.settings, deadline: started + TIME_BUDGET_MS };
  let agent;
  try {
    agent = isDemoMode() ? await runMockAgent(input) : await runAgent(input);
  } catch (err) {
    // Never lose an enquiry: if the agent itself crashes, still record it for a person.
    console.error("Agent failed:", err);
    await logToSheet({ contact, enquiry, summary, status: "needs_review", agent_note: `Agent failed: ${err.message}` });
    return { status: 500, payload: { error: "Your enquiry has been received, but something went wrong. We'll be in touch." } };
  }
  return { status: 200, payload: { assessment: body.action === "simulate" ? assessment : undefined, summary, agent, demo: isDemoMode() } };
}

function send(res, status, payload) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(payload));
}
