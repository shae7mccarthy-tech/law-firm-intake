// The scheduled agents, for a live deployment (DATABASE_URL set).
//
// In the demo the follow-up and document chasing agents run on a simulated clock in the
// browser. Here they run on the real clock, against the firm's stored data, whether or not
// anyone has the back office open:
//
//   documents   The document chasing agent's morning run (lib/documents.js runDay), once a
//               day from DOCS_RUN_AT (default 09:00 UK time). Weekends and bank holidays are
//               logged but send nothing, exactly as in the demo.
//   updates     The progress-update agent and complaints desk (lib/updates.js, lib/complaints.js),
//               at the same time as documents, so "no news" updates and complaint deadlines
//               don't depend on someone opening the Updates tab.
//   followup    The follow-up agent (lib/followup.js run), every 15 minutes. New booked and
//               call-back enquiries are added to the pipeline first. Outside office hours
//               the agent's own rules make a run do nothing.
//   retention   Once a day: deletes enquiries from people who never became clients
//               RETENTION_DAYS (default 90) after they came in, plus expired sessions and
//               old rate-limit counters.
//
// runDue() is called by /api/cron (Vercel Cron or any other scheduler, with CRON_SECRET) and,
// on a long-running server, by a one-minute timer in server.js. Each run claims its slot in
// the database first (agent_runs), so overlapping calls or a restart never run a slot twice,
// and every run is idempotent anyway (the agents skip a file or lead that already ran then).
//
// Emails the agents write go into the firm's Inbox, as in the demo. They are not sent: the
// agents' email wording says "simulated" until real sending is switched on in a later step.

import { getState, updateState, claimRun, finishRun, audit, q } from "./db.js";
import { FIRM } from "./firm.js";
import { cleanSettings } from "./settings.js";
import { cleanFile, runDay, todayInLondon, addDays } from "./documents.js";
import { cleanLead, newLead, run as runLead, addWorkingDays, isWorkingDay } from "./followup.js";
import { cleanUpdateFile, runUpdateDay } from "./updates.js";
import { cleanComplaint, runComplaintDay, nextComplaintStep } from "./complaints.js";
import { crmDocumentUpdate, crmPipelineUpdate } from "./integrations.js";

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DOCS_RUN_AT = HHMM.test(process.env.DOCS_RUN_AT || "") ? process.env.DOCS_RUN_AT : "09:00";
export const RETENTION_DAYS = Math.max(30, Number(process.env.RETENTION_DAYS) || 90);
const WHO = "scheduler";

// UK wall-clock time as "YYYY-MM-DDTHH:MM", the format the follow-up agent uses.
export function londonStamp(at = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(at).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
const slot15 = (stamp) => `${stamp.slice(0, 14)}${String(Math.floor(Number(stamp.slice(14, 16)) / 15) * 15).padStart(2, "0")}`;
const short = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });

async function firmContext(firmId) {
  const [s, i] = await Promise.all([getState(firmId, "settings"), getState(firmId, "integrations")]);
  return { settings: cleanSettings(s.data).settings, integrations: { crm: i.data?.crm || null } };
}

// Put the agents' emails in the firm's Inbox (the "firm" section), newest first.
async function toInbox(firmId, emails, label) {
  if (!emails.length) return;
  const at = new Date().toISOString();
  await updateState(firmId, "firm", (s) => {
    s = s && Array.isArray(s.entries) ? s : { entries: [], matters: [], outbox: [], seededFor: null, nextMatter: 1 };
    for (const e of emails) s.outbox.unshift({ ...e, at, simTime: label, by: WHO });
    s.outbox = s.outbox.slice(0, 2000);
    return s;
  }, WHO);
}

// ---------- the document chasing agent ----------
export async function runDocuments(firmId, at = new Date()) {
  const stamp = londonStamp(at);
  const today = stamp.slice(0, 10);
  if (stamp.slice(11) < DOCS_RUN_AT) return { skipped: `before ${DOCS_RUN_AT}` };
  if (!(await claimRun(firmId, "documents", today))) return { skipped: "already ran" };
  const { settings, integrations } = await firmContext(firmId);
  let emails = [], changes = [];
  await updateState(firmId, "docs", (st) => {
    emails = []; changes = [];
    if (!st || !Array.isArray(st.files)) return undefined;
    st.files = st.files.map((raw) => {
      const f = cleanFile(raw);
      if (!f || f.status === "complete") return raw;
      const from = f.status;
      const r = runDay(f, today, settings);
      emails.push(...r.emails.map((e) => ({ ...e, file_id: f.id, matter_id: f.matter_id || f.id })));
      if (f.status !== from) changes.push({ id: f.id, from });
      return r.file;
    });
    st.today = today;
    return st;
  }, WHO);
  // Tell the CRM about files that changed status, and note it on the file.
  if (integrations.crm && changes.length) {
    const notes = [];
    for (const c of changes) {
      const file = cleanFile((await getState(firmId, "docs")).data.files.find((x) => x.id === c.id));
      try {
        const r = await crmDocumentUpdate({ integrations, file, from: c.from });
        if (r) notes.push({ id: c.id, text: `${r.name}: ${r.summary}${r.status === "simulated" ? " (demo)" : ""}` });
      } catch (err) { console.error("CRM update failed:", err); }
    }
    if (notes.length) await updateState(firmId, "docs", (st) => {
      for (const n of notes) st.files.find((x) => x.id === n.id)?.events.push({ date: today, type: "crm", text: n.text });
      return st;
    }, WHO);
  }
  await toInbox(firmId, emails, short(today));
  const summary = { date: today, emails: emails.length, status_changes: changes.length };
  await finishRun(firmId, "documents", today, summary);
  return summary;
}

// ---------- progress updates and complaints ----------
export async function runUpdates(firmId, at = new Date()) {
  const stamp = londonStamp(at);
  const today = stamp.slice(0, 10);
  if (stamp.slice(11) < DOCS_RUN_AT) return { skipped: `before ${DOCS_RUN_AT}` };
  if (!(await claimRun(firmId, "updates", today))) return { skipped: "already ran" };
  const { settings } = await firmContext(firmId);
  let emails = [];
  await updateState(firmId, "updates", (st) => {
    emails = [];
    if (!st || !Array.isArray(st.files)) return undefined;
    st.files = st.files.map((raw) => {
      const f = cleanUpdateFile(raw);
      if (!f || f.status === "complete") return raw;
      const r = runUpdateDay(f, today, settings);
      emails.push(...r.emails.map((e) => ({ ...e, file_id: f.id, matter_id: f.matter_id || f.id })));
      return r.file;
    });
    st.complaints = (st.complaints || []).map((raw) => {
      const c = cleanComplaint(raw);
      if (!c) return raw;
      const r = runComplaintDay(c, today, settings);
      emails.push(...r.emails.map((e) => ({ ...e, file_id: c.id, matter_id: c.matter_id || c.id })));
      return { ...r.complaint, next: nextComplaintStep(r.complaint) };
    });
    st.today = today;
    return st;
  }, WHO);
  await toInbox(firmId, emails, short(today));
  const summary = { date: today, emails: emails.length };
  await finishRun(firmId, "updates", today, summary);
  return summary;
}

// ---------- the follow-up agent ----------
// New booked or call-back enquiries become leads, as the Pipeline tab does in the demo.
function leadsFromMatters(st, firm, now) {
  const have = new Set(st.leads.map((l) => l.matter_id).filter(Boolean));
  let added = 0;
  for (const m of firm?.matters || []) {
    if (!["booked", "awaiting_callback"].includes(m.agent?.outcome) || have.has(m.id)) continue;
    const bookDay = m.agent.booking?.slot_id?.slice(0, 10);
    const received = m.at ? londonStamp(new Date(m.at)) : now;
    const lead = newLead({
      id: `P-${String(st.nextId++).padStart(3, "0")}`, matter_id: m.id, contact: m.contact || {},
      area: m.summary?.practice_area, headline: m.summary?.headline,
      source: m.agent.channel === "sms" ? "sms" : "web", after_hours: !!m.agent.after_hours, received: received <= now ? received : now,
      booking_date: bookDay ? (bookDay >= now.slice(0, 10) ? bookDay : addWorkingDays(now.slice(0, 10), 1)) : null,
    });
    if (lead) { st.leads.push(lead); have.add(m.id); added++; }
  }
  return added;
}

export async function runFollowUp(firmId, at = new Date()) {
  const now = londonStamp(at);
  const slot = slot15(now);
  if (!(await claimRun(firmId, "followup", slot))) return { skipped: "already ran" };
  const { settings, integrations } = await firmContext(firmId);
  const firm = (await getState(firmId, "firm")).data;
  let emails = [], changes = [], added = 0;
  await updateState(firmId, "pipeline", (st) => {
    emails = []; changes = [];
    st = st && Array.isArray(st.leads) ? st : { now, start: now, leads: [], nextId: 1, demo: false, report: null };
    added = leadsFromMatters(st, firm, now);
    st.leads = st.leads.map((raw) => {
      const l = cleanLead(raw);
      if (!l) return raw;
      const from = l.stage;
      const r = runLead(l, now, settings);
      emails.push(...r.emails.map((e) => ({ ...e, lead_id: l.id, matter_id: l.matter_id || l.id })));
      if (l.stage !== from) changes.push({ id: l.id, from });
      return r.lead;
    });
    st.now = now;
    return st;
  }, WHO);
  if (integrations.crm && changes.length) {
    const notes = [];
    const leads = (await getState(firmId, "pipeline")).data.leads;
    for (const c of changes) {
      const lead = cleanLead(leads.find((x) => x.id === c.id));
      try {
        const r = await crmPipelineUpdate({ integrations, lead, from: c.from, lostReason: lead.lost_reason });
        if (r) notes.push({ id: c.id, text: `${r.name}: ${r.summary}${r.status === "simulated" ? " (demo)" : ""}` });
      } catch (err) { console.error("CRM update failed:", err); }
    }
    if (notes.length) await updateState(firmId, "pipeline", (st) => {
      for (const n of notes) st.leads.find((x) => x.id === n.id)?.events.push({ at: now, type: "crm", text: n.text });
      return st;
    }, WHO);
  }
  await toInbox(firmId, emails, `${short(now.slice(0, 10))}, ${now.slice(11)}`);
  const summary = { at: now, new_leads: added, emails: emails.length, stage_changes: changes.length, working_day: isWorkingDay(now.slice(0, 10)) };
  await finishRun(firmId, "followup", slot, summary);
  return summary;
}

// ---------- retention ----------
// Someone who became a client has a document chasing file, a progress-update file or an
// instructed lead. Everyone else's enquiry is deleted RETENTION_DAYS after it came in, unless
// the follow-up is still open (waiting for a call back, booked or deciding).
export function purgeOldEnquiries({ firm, docs, updates, pipeline }, cutoffIso) {
  const clients = new Set([
    ...(docs?.files || []).map((f) => f.matter_id),
    ...(updates?.files || []).map((f) => f.matter_id),
    ...(updates?.complaints || []).map((c) => c.matter_id),
    ...(pipeline?.leads || []).filter((l) => l.stage === "instructed").map((l) => l.matter_id),
  ].filter(Boolean));
  const open = new Set((pipeline?.leads || []).filter((l) => !["instructed", "lost"].includes(l.stage)).map((l) => l.matter_id).filter(Boolean));
  const gone = new Set((firm?.matters || []).filter((m) => m.at && m.at < cutoffIso && !clients.has(m.id) && !open.has(m.id)).map((m) => m.id));
  return gone;
}

export async function runRetention(firmId, at = new Date()) {
  const today = londonStamp(at).slice(0, 10);
  if (!(await claimRun(firmId, "retention", today))) return { skipped: "already ran" };
  const cutoff = new Date(at.getTime() - RETENTION_DAYS * 86400_000).toISOString();
  const [docs, updates, pipeline] = await Promise.all(["docs", "updates", "pipeline"].map((k) => getState(firmId, k).then((s) => s.data)));
  let gone = new Set();
  await updateState(firmId, "firm", (firm) => {
    if (!firm?.matters) return undefined;
    gone = purgeOldEnquiries({ firm, docs, updates, pipeline }, cutoff);
    if (!gone.size) return undefined;
    firm.matters = firm.matters.filter((m) => !gone.has(m.id));
    firm.entries = firm.entries.filter((e) => !gone.has(e.matter_id));
    firm.outbox = firm.outbox.filter((e) => !gone.has(e.matter_id));
    return firm;
  }, WHO);
  // Client messages go with their enquiry. Checked against what's left, not against this run's
  // deletions, so a run that failed half way is tidied up by the next one.
  const kept = ((await getState(firmId, "firm")).data?.matters || []).map((m) => m.id);
  await q("DELETE FROM messages WHERE firm_id = $1 AND created_at < $2 AND NOT (matter_id = ANY($3))", [firmId, cutoff, kept]);
  if (gone.size) await updateState(firmId, "pipeline", (st) => {
    if (!st?.leads) return undefined;
    st.leads = st.leads.filter((l) => !gone.has(l.matter_id));
    return st;
  }, WHO);
  await q("DELETE FROM sessions WHERE expires_at < now()");
  await q("DELETE FROM rate_hits WHERE at < now() - interval '1 day'");
  await q("DELETE FROM agent_runs WHERE firm_id = $1 AND agent = 'followup' AND ran_at < now() - interval '30 days'", [firmId]);
  await q("DELETE FROM agent_runs WHERE firm_id = $1 AND agent = 'inbound' AND ran_at < now() - interval '30 days'", [firmId]);
  const summary = { date: today, deleted_enquiries: gone.size, older_than_days: RETENTION_DAYS };
  if (gone.size) await audit(firmId, WHO, "retention_delete", { matters: [...gone] }); // ids only, no personal details
  await finishRun(firmId, "retention", today, summary);
  return summary;
}

// Everything that's due now. Each part is independent: one failing doesn't stop the others,
// and a failed run gives its slot back so the next call tries again.
export async function runDue(at = new Date(), firmId = FIRM.id) {
  const out = {};
  const stamp = londonStamp(at);
  const slots = { documents: stamp.slice(0, 10), updates: stamp.slice(0, 10), followup: slot15(stamp), retention: stamp.slice(0, 10) };
  for (const [name, fn] of [["documents", runDocuments], ["updates", runUpdates], ["followup", runFollowUp], ["retention", runRetention]]) {
    try { out[name] = await fn(firmId, at); }
    catch (err) {
      console.error(`Scheduled ${name} run failed:`, err);
      out[name] = { error: err.message };
      await q("DELETE FROM agent_runs WHERE firm_id = $1 AND agent = $2 AND slot = $3", [firmId, name, slots[name]]).catch(() => {});
      await audit(firmId, WHO, "run_failed", { agent: name, error: String(err.message).slice(0, 300) }).catch(() => {});
    }
  }
  return out;
}

export { addDays };
