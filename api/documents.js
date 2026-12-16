// POST /api/documents: the document chasing agent (lib/documents.js).
// Every action takes "settings" (the firm's settings, checked by lib/settings.js) and returns
// { file, emails, next } where emails are what the agent sent (always simulated in the demo).
//
// { action: "catalogue" }                                          -> what can be asked for, schedule, problems
// { action: "open", matter_id, contact, area, date }               -> new file, first request sent
// { action: "day", files: [file], date }                           -> { files, emails } the morning run for each file
// { action: "upload", file, item, problem, date }                  -> the client sends a document
// { action: "reply", file, text, date }                            -> the client replies; Claude reads it
// { action: "staff", file, op: "received"|"resume"|"hold", item, date }
//
// Every action also takes "integrations" (which CRM is connected). When a file changes status
// (opened, complete, stalled, with the fee earner) the client's deal is moved along in the CRM
// and the result is written on the file as a "crm" event (lib/integrations.js).
//
// The file lives in the visitor's browser and is rebuilt from known fields on every request
// (cleanFile), so the rules here hold whatever the browser sends.

import { cleanSettings } from "../lib/settings.js";
import { isDemoMode } from "../lib/triage.js";
import { crmDocumentUpdate } from "../lib/integrations.js";
import { catalogue, cleanFile, openFile, runDay, receiveDocument, classifyReply, applyReply, staffAction, todayInLondon, addDays } from "../lib/documents.js";
import { withLive } from "../lib/live-gate.js";

const ISO = /^\d{4}-\d{2}-\d{2}$/;

// Only replies use the AI, so only replies are rate limited. In-memory, like the triage limit.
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

export default withLive(handler);

async function handler(req, res) {
  if (req.method !== "POST") return send(res, 405, { error: "Use POST" });
  let body = req.body;
  try {
    if (typeof body === "string") body = JSON.parse(body || "{}");
  } catch {
    return send(res, 400, { error: "Invalid JSON" });
  }
  body = body || {};
  const { settings } = cleanSettings(body.settings);
  // The simulated clock. The demo can run ahead of today, but not wildly.
  const today = todayInLondon();
  const date = ISO.test(String(body.date)) && body.date >= addDays(today, -60) && body.date <= addDays(today, 120) ? body.date : today;

  // Tell the CRM about a status change, and note it on the file. Never fails the action.
  const crm = async (out, from) => {
    if (!out?.file) return out;
    try {
      const r = await crmDocumentUpdate({ integrations: body.integrations, file: out.file, from });
      if (r) out.file.events.push({ date, type: "crm", text: `${r.name}: ${r.summary}${r.status === "simulated" ? " (demo)" : ""}` });
    } catch (err) {
      console.error("CRM update failed:", err);
    }
    return out;
  };

  try {
    switch (body.action) {
      case "catalogue":
        return send(res, 200, { ...catalogue(), today, demo: isDemoMode() });

      case "open": {
        const contact = { name: String(body.contact?.name || "").slice(0, 120), email: String(body.contact?.email || "").slice(0, 200) };
        if (!contact.name || !contact.email) return send(res, 400, { error: "The file needs the client's name and email." });
        const out = openFile({ id: String(body.id || "").slice(0, 20), matter_id: String(body.matter_id || "").slice(0, 20), contact, area: String(body.area || ""), date }, settings);
        return send(res, 200, await crm(out, null));
      }

      case "day": {
        const files = (Array.isArray(body.files) ? body.files : []).slice(0, 30).map(cleanFile).filter(Boolean);
        const emails = [];
        const out = [];
        for (const f of files) {
          const from = f.status; // runDay changes the file in place
          const r = runDay(f, date, settings);
          emails.push(...r.emails.map((e) => ({ ...e, file_id: f.id, matter_id: f.matter_id })));
          out.push((await crm(r, from)).file);
        }
        return send(res, 200, { files: out, emails });
      }

      case "upload": {
        const file = cleanFile(body.file);
        if (!file) return send(res, 400, { error: "Unknown file." });
        const from = file.status;
        const out = receiveDocument(file, { item: String(body.item || ""), problem: body.problem ? String(body.problem) : null, date }, settings);
        return send(res, out.error ? 400 : 200, out.error ? out : await crm(out, from));
      }

      case "reply": {
        const file = cleanFile(body.file);
        if (!file) return send(res, 400, { error: "Unknown file." });
        const text = String(body.text || "").trim().slice(0, 2000);
        if (text.length < 2) return send(res, 400, { error: "Type the client's reply first." });
        if (rateLimited(req)) return send(res, 429, { error: "Too many replies from this connection. Please try again later." });
        const classification = await classifyReply(text, date);
        const from = file.status;
        return send(res, 200, { ...(await crm(applyReply(file, { text, date, classification }, settings), from)), classification });
      }

      case "staff": {
        const file = cleanFile(body.file);
        if (!file) return send(res, 400, { error: "Unknown file." });
        const from = file.status;
        return send(res, 200, await crm(staffAction(file, { op: String(body.op || ""), item: String(body.item || ""), date }, settings), from));
      }

      default:
        return send(res, 400, { error: "Unknown action" });
    }
  } catch (err) {
    console.error(err);
    return send(res, 500, { error: "Sorry, something went wrong." });
  }
}

function send(res, status, payload) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(payload));
}
