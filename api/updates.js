// POST /api/updates: the progress-update agent (lib/updates.js) and the complaints desk
// (lib/complaints.js). Every action takes "settings" (checked by lib/settings.js).
//
// { action: "catalogue" }                                        -> stages, waiting-on lists, schedule
// { action: "open", id, matter_id, contact, area, date }         -> new file, first update sent
// { action: "day", files: [file], complaints: [complaint], date } -> the morning run for each
// { action: "staff", file, op, stage?, waiting_on?, date }       -> op: stage | undo | waiting | chased | hold | resume
// { action: "reply", file, text, complaint_id, date }            -> Claude reads the reply; may open a complaint
// { action: "respond", complaint, date }                         -> the handler records the final response
//
// Files and complaints live in the visitor's browser in the demo and are rebuilt from known
// fields on every request, so the rules here hold whatever the browser sends.

import { cleanSettings } from "../lib/settings.js";
import { isDemoMode } from "../lib/triage.js";
import { todayInLondon, addDays } from "../lib/documents.js";
import { updatesCatalogue, cleanUpdateFile, openUpdateFile, runUpdateDay, updateStaffAction, classifyUpdateReply, applyUpdateReply } from "../lib/updates.js";
import { cleanComplaint, openComplaint, runComplaintDay, recordResponse, nextComplaintStep, FINAL_RESPONSE_CHECKLIST, LIMITS } from "../lib/complaints.js";
import { withLive } from "../lib/live-gate.js";

const ISO = /^\d{4}-\d{2}-\d{2}$/;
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

const withNext = (c) => ({ ...c, next: nextComplaintStep(c) });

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
  const today = todayInLondon();
  // The demo clock can run ahead (eight weeks of complaints), but not wildly.
  const date = ISO.test(String(body.date)) && body.date >= addDays(today, -60) && body.date <= addDays(today, 150) ? body.date : today;

  try {
    switch (body.action) {
      case "catalogue":
        return send(res, 200, { ...updatesCatalogue(), complaints: { checklist: FINAL_RESPONSE_CHECKLIST, limits: LIMITS }, today, demo: isDemoMode() });

      case "open": {
        const contact = { name: String(body.contact?.name || "").slice(0, 120), email: String(body.contact?.email || "").slice(0, 200) };
        if (!contact.name || !contact.email) return send(res, 400, { error: "The file needs the client's name and email." });
        const out = openUpdateFile({ id: String(body.id || "").slice(0, 20), matter_id: String(body.matter_id || "").slice(0, 20), contact, area: String(body.area || ""), date }, settings);
        return send(res, out.error ? 400 : 200, out);
      }

      case "day": {
        const files = (Array.isArray(body.files) ? body.files : []).slice(0, 30).map(cleanUpdateFile).filter(Boolean);
        const complaints = (Array.isArray(body.complaints) ? body.complaints : []).slice(0, 30).map(cleanComplaint).filter(Boolean);
        const emails = [];
        const outFiles = files.map((f) => { const r = runUpdateDay(f, date, settings); emails.push(...r.emails.map((e) => ({ ...e, file_id: f.id, matter_id: f.matter_id }))); return r.file; });
        const outComplaints = complaints.map((c) => { const r = runComplaintDay(c, date, settings); emails.push(...r.emails.map((e) => ({ ...e, file_id: c.id, matter_id: c.matter_id }))); return withNext(r.complaint); });
        return send(res, 200, { files: outFiles, complaints: outComplaints, emails });
      }

      case "staff": {
        const file = cleanUpdateFile(body.file);
        if (!file) return send(res, 400, { error: "Unknown file." });
        const out = updateStaffAction(file, { op: String(body.op || ""), stage: String(body.stage || ""), waiting_on: body.waiting_on ? String(body.waiting_on) : null, date }, settings);
        return send(res, out.error ? 400 : 200, out);
      }

      case "reply": {
        const file = cleanUpdateFile(body.file);
        if (!file) return send(res, 400, { error: "Unknown file." });
        const text = String(body.text || "").trim().slice(0, 2000);
        if (text.length < 2) return send(res, 400, { error: "Type the client's reply first." });
        if (rateLimited(req)) return send(res, 429, { error: "Too many replies from this connection. Please try again later." });
        const classification = await classifyUpdateReply(text);
        const out = applyUpdateReply(file, { text, date, classification }, settings);
        if (out.complaint) {
          const id = String(body.complaint_id || `C-${file.id}`).slice(0, 20);
          const c = openComplaint({ id, file_id: file.id, matter_id: file.matter_id, client: file.client, area: file.area, date, source: "a reply to a progress update", ...out.complaint }, settings);
          out.file.complaint_id = id;
          out.emails.push(...c.emails);
          out.file.events.push({ date, type: "complaint_ack", text: `Complaint ${id} acknowledged to the client. Final response due ${c.complaint.due}.`, email: c.emails[0] });
          return send(res, 200, { file: out.file, emails: out.emails, complaint: withNext(c.complaint), classification });
        }
        return send(res, 200, { file: out.file, emails: out.emails, classification });
      }

      case "respond": {
        const c = cleanComplaint(body.complaint);
        if (!c) return send(res, 400, { error: "Unknown complaint." });
        const out = recordResponse(c, { date }, settings);
        return send(res, out.error ? 400 : 200, { ...out, complaint: withNext(out.complaint) });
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
