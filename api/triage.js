// POST /api/triage
// Every action also takes "settings": the firm's settings from the settings page (optional;
// checked by lib/settings.js, defaults used if missing).
// { action: "firm" }                                                    -> { firm, window, demo }
// { action: "settings", settings }                                      -> { settings, warnings, previews, defaults, ... }
// { action: "assess", enquiry, language }                               -> { assessment, demo }
// { action: "submit", enquiry, answers, contact, assessment, diary }    -> { summary, agent, demo }
// { action: "simulate", enquiry, contact, diary }                       -> { assessment, summary, agent, demo }
// { action: "missed_call", phone, received_at }                         -> { text, office, firm_name }
// "submit" and "simulate" also take "channel" ("web" or "sms": the client replied to our
// missed-call text) and "received_at" (when the enquiry arrived; the demo uses this to show
// out-of-hours handling during the day). See lib/hours.js.
// { action: "integrations", connect? }                                   -> { connectors, busy? }
// "submit" and "simulate" also take "integrations": { diary, case, crm }, the firm's connected
// systems (lib/integrations.js). The agent's result is then copied there: agent.sync.
//
// "submit" writes the fee-earner note AND runs the agent in one server-side request, so an
// enquiry can't be lost if the visitor closes the tab halfway, and the note is never taken
// from the browser. "diary" is the visitor's own simulated diary (see lib/calendar.js).
// "language" (optional, "en" or "cy") is the language the visitor picked on the form. A visitor
// who writes in Welsh is treated as Welsh-speaking even without it (lib/language.js).
//
// Live mode (LIVE_MODE=1, see lib/live.js) is for a real firm's website, through the embedded
// form (embed.html). Then "assess" only returns what the client needs to carry on, "submit"
// ignores everything the browser sends except the client's own words and contact details,
// and both "submit" and "simulate"-style staff detail never reach the browser. Every "submit"
// response has "result": just what the thank-you message needs.
// Works as a Vercel serverless function and with the local server.js.

import { assessEnquiry, summariseEnquiry, isDemoMode } from "../lib/triage.js";
import { logToSheet } from "../lib/sheet.js";
import { runAgent, runMockAgent } from "../lib/agent.js";
import { diaryWindow } from "../lib/calendar.js";
import { FIRM } from "../lib/firm.js";
import { officeStatus, receivedAt, missedCallText, OFFICE_HOURS, ON_CALL } from "../lib/hours.js";
import { connectorList, importBusyTimes, syncToFirmSystems, CONNECTORS } from "../lib/integrations.js";
import { isLiveMode, clientAssessment, clientResult } from "../lib/live.js";
import { processEnquiry } from "../lib/intake.js";
import { isEmailAddress } from "../lib/notify.js";
import { cleanSettings, defaultSettings, previewTemplates, enabledAreas, PLACEHOLDERS, TEMPLATE_RULES, TEMPLATE_NAMES, FOOTER, POLICE_STATION_LINE, LIMITS } from "../lib/settings.js";

const MAX_ENQUIRY = 4000;
const MAX_ANSWER = 1000;
// Vercel stops the function at 60s (vercel.json). Finish the agent well before that.
const TIME_BUDGET_MS = 50_000;

// Best-effort rate limit so a public demo can't run up the API bill.
// In-memory, so it resets when the serverless instance restarts. A real deployment would use Redis or similar.
const RATE_LIMIT = Number(process.env.RATE_LIMIT_PER_HOUR) || 20;
const hits = new Map();

function rateLimited(req) {
  const ip = String(req.headers?.["x-forwarded-for"] || req.socket?.remoteAddress || "unknown").split(",")[0].trim();
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < 3600_000);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > RATE_LIMIT;
}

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
  const live = isLiveMode();
  // Live: the firm's folder is the only source of settings. Nothing from the browser.
  if (live) { delete body.settings; delete body.diary; delete body.integrations; delete body.received_at; delete body.channel; }
  const { settings, warnings } = cleanSettings(body.settings);

  // Firm details for the back-office view. Cheap and uses no AI, so not rate limited.
  if (body.action === "firm") {
    return send(res, 200, {
      firm: {
        name: settings.firm_name,
        departments: Object.fromEntries(enabledAreas(settings).map((a) => [a.key, { label: a.label, head: a.head }])),
        areas: Object.fromEntries(settings.practice_areas.map((a) => [a.key, a.label])),
        supervisor: settings.supervisor.name,
        // The demo shows its fictional conflict list. A live firm's is its client list: never.
        ...(live ? {} : { conflict_records: FIRM.conflictRecords }),
      },
      live,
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

  // A call to the firm that nobody answered: text the caller straight back. Fixed wording,
  // no AI, so not rate limited. In the demo the call and the text are simulated.
  if (body.action === "missed_call") {
    const office = officeStatus(receivedAt(body.received_at));
    return send(res, 200, {
      text: missedCallText({ firmName: settings.firm_name, office }),
      office, firm_name: settings.firm_name, hours: OFFICE_HOURS, on_call: ON_CALL.name, demo: isDemoMode(),
    });
  }

  // Diary, case system and CRM connections: what's available, and the busy times read from a
  // diary when it's first connected. Uses no AI, so not rate limited.
  if (body.action === "integrations") {
    const id = CONNECTORS[body.connect] ? body.connect : null;
    return send(res, 200, { connectors: connectorList(), busy: id ? importBusyTimes(id, diaryWindow()) : undefined });
  }

  if (live && body.action === "simulate") return send(res, 400, { error: "Not available on a live deployment." });

  // Spam trap: the embedded form has a hidden "website" field that people never see or fill in.
  // Bots do. Pretend it worked and do nothing.
  if (body.action === "submit" && String(body.website || "").trim()) {
    return send(res, 200, { result: null, received: true });
  }

  if (rateLimited(req)) {
    return send(res, 429, { error: "Too many enquiries from this connection. Please try again later or call the office." });
  }

  const enquiry = String(body.enquiry || "").trim().slice(0, MAX_ENQUIRY);
  if (enquiry.length < 10) {
    return send(res, 400, { error: "Please tell us a little more about your enquiry." });
  }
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
  const language = body.language === "cy" ? "cy" : undefined;

  try {
    if (body.action === "assess") {
      const assessment = await assessEnquiry(enquiry, { settings, language });
      return send(res, 200, { assessment: live ? clientAssessment(assessment) : assessment, demo: isDemoMode() });
    }

    if (live && body.action === "submit") {
      if (!contact.name.trim() || !isEmailAddress(contact.email)) {
        return send(res, 400, { error: "Please give your name and a valid email address." });
      }
      // Triage runs again here, on the server, rather than trusting the browser's copy.
      const out = await processEnquiry({ enquiry, answers, contact, language, channel: "web", deadline: started + TIME_BUDGET_MS });
      if (!out.ok) return send(res, 200, { result: null, received: true });
      return send(res, 200, { result: clientResult(out.summary, out.agent, out.settings), demo: isDemoMode() });
    }

    if (body.action === "submit" || body.action === "simulate") {
      const assessment = body.action === "simulate" ? await assessEnquiry(enquiry, { settings, language }) : body.assessment;
      const summary = await summariseEnquiry({ enquiry, answers, contact, assessment }, { settings, language });
      const at = receivedAt(body.received_at);
      const office = officeStatus(at);
      const channel = body.channel === "sms" ? "sms" : "web";
      const input = { enquiry, answers, contact, summary, diary, settings: body.settings, deadline: started + TIME_BUDGET_MS, office, channel, receivedAt: body.received_at ? at : null };
      let agent;
      try {
        agent = isDemoMode() ? await runMockAgent(input) : await runAgent(input);
      } catch (err) {
        // Never lose an enquiry: if the agent itself crashes, still record it for a person.
        console.error("Agent failed:", err);
        await logToSheet({ contact, enquiry, summary, status: "needs_review", agent_note: `Agent failed: ${err.message}` });
        return send(res, 500, { error: "Your enquiry has been received, but something went wrong. We'll be in touch." });
      }
      // Copy the result to the firm's diary and case system. Never fails the enquiry.
      try {
        agent.sync = await syncToFirmSystems({ integrations: body.integrations, settings, contact, enquiry, summary, agent, source: { channel, after_hours: office.after_hours } });
      } catch (err) {
        console.error("Sync failed:", err);
        agent.sync = [];
      }
      return send(res, 200, { assessment: body.action === "simulate" ? assessment : undefined, summary, agent, result: clientResult(summary, agent, settings), demo: isDemoMode() });
    }

    return send(res, 400, { error: "Unknown action" });
  } catch (err) {
    console.error(err);
    return send(res, 500, { error: "Sorry, something went wrong. Please call the office instead." });
  }
}

function send(res, status, payload) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(payload));
}
