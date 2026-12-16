// POST /api/pipeline: the follow-up agent (lib/followup.js).
// Every action takes "settings" (checked by lib/settings.js) and "integrations" (which CRM is
// connected). Leads live in the visitor's browser and are rebuilt by cleanLead on every request.
//
// { action: "catalogue" }                                  -> stages, reasons, rules, fees
// { action: "add", lead: { id, matter_id, contact, area, headline, source, after_hours, received, booking_date } }
//                                                          -> { lead }
// { action: "run", leads: [lead], now }                    -> { leads, emails } one run of the agent
// { action: "staff", lead, op, consult_date?, reason?, now } -> { lead }
//                     op: "called" | "instructed" | "client_instructed" | "thinking" | "lost"
// { action: "report", leads, from?, to? }                  -> the weekly report
//
// Uses no AI, so nothing here is rate limited. When a lead changes stage the client's deal is
// moved in the CRM and the result is noted on the lead as a "crm" event.

import { cleanSettings } from "../lib/settings.js";
import { isDemoMode } from "../lib/triage.js";
import { crmPipelineUpdate } from "../lib/integrations.js";
import { catalogue, cleanLead, newLead, run, staffAction, report } from "../lib/followup.js";
import { withLive } from "../lib/live-gate.js";

const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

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
  const now = STAMP.test(String(body.now)) ? body.now : null;

  // Tell the CRM about a stage change, and note it on the lead. Never fails the action.
  const crm = async (lead, from, at) => {
    try {
      const r = await crmPipelineUpdate({ integrations: body.integrations, lead, from, lostReason: lead.lost_reason });
      if (r) lead.events.push({ at, type: "crm", text: `${r.name}: ${r.summary}${r.status === "simulated" ? " (demo)" : ""}` });
    } catch (err) {
      console.error("CRM update failed:", err);
    }
    return lead;
  };

  try {
    switch (body.action) {
      case "catalogue":
        return send(res, 200, { ...catalogue(), demo: isDemoMode() });

      case "add": {
        const x = body.lead || {};
        const lead = newLead({
          id: String(x.id || "").slice(0, 20), matter_id: String(x.matter_id || "").slice(0, 20),
          contact: { name: String(x.contact?.name || "").slice(0, 120), email: String(x.contact?.email || "").slice(0, 200), phone: String(x.contact?.phone || "").slice(0, 40) },
          area: String(x.area || "").slice(0, 40), headline: String(x.headline || "").slice(0, 200),
          source: x.source, after_hours: !!x.after_hours, received: x.received,
          booking_date: /^\d{4}-\d{2}-\d{2}$/.test(String(x.booking_date)) ? x.booking_date : null,
        });
        if (!lead) return send(res, 400, { error: "The lead needs the time the enquiry came in." });
        return send(res, 200, { lead });
      }

      case "run": {
        if (!now) return send(res, 400, { error: "No time given." });
        const leads = (Array.isArray(body.leads) ? body.leads : []).slice(0, 60).map(cleanLead).filter(Boolean);
        const emails = [];
        const out = [];
        for (const l of leads) {
          const from = l.stage;
          const r = run(l, now, settings);
          emails.push(...r.emails.map((e) => ({ ...e, lead_id: l.id, matter_id: l.matter_id })));
          out.push(await crm(r.lead, from, now));
        }
        return send(res, 200, { leads: out, emails });
      }

      case "staff": {
        const lead = cleanLead(body.lead);
        if (!lead) return send(res, 400, { error: "Unknown lead." });
        if (!now) return send(res, 400, { error: "No time given." });
        const from = lead.stage;
        const r = staffAction(lead, { op: String(body.op || ""), consult_date: body.consult_date, reason: body.reason, now }, settings);
        if (r.error) return send(res, 400, { error: r.error, lead: r.lead });
        return send(res, 200, { lead: await crm(r.lead, from, now), emails: r.emails });
      }

      case "report": {
        const leads = (Array.isArray(body.leads) ? body.leads : []).slice(0, 500).map(cleanLead).filter(Boolean);
        return send(res, 200, report(leads, settings, { from: STAMP.test(String(body.from)) ? body.from : null, to: STAMP.test(String(body.to)) ? body.to : null }));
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
