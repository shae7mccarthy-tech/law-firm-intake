// One real enquiry, start to finish, in live mode: the website form (lib/live.js) and the
// enquiries inbox (api/inbound-email.js) both come through here.
//
//   1. Save the client's own words and details to the database, before any AI runs.
//   2. Triage, fee-earner note, then the agent (conflict check, alerts, client message).
//   3. Hold any client message for staff approval (lib/approvals.js).
//   4. Save the result on the same matter, and email staff the note.
//
// An enquiry is never lost: if a step fails or takes too long, the matter stays in the register
// as "needs review" with the client's own words, and staff are emailed to reply by hand.
// Settings, connections and the diary come from the database, never from a browser.

import { assessEnquiry, summariseEnquiry, isDemoMode } from "./triage.js";
import { runAgent, runMockAgent } from "./agent.js";
import { cleanSettings } from "./settings.js";
import { officeStatus } from "./hours.js";
import { syncToFirmSystems } from "./integrations.js";
import { sendEmail, delivery } from "./notify.js";
import { updateState, audit } from "./db.js";
import { queueMessage } from "./approvals.js";
import { intakeCopy, failureCopy, noteRecipient, liveBookingOn } from "./channels.js";

// Vercel stops the function at 60s. The triage and note get this long, the agent finishes by
// AGENT_BY_MS, and what's left is for saving and emailing staff.
const TRIAGE_MS = Number(process.env.INTAKE_TRIAGE_MS) || 38_000;
const AGENT_BY_MS = 50_000;

// The keyword stand-in that runs the demo without an AI key is far too crude for real people
// (it can miss an emergency). A live deployment with no key triages nothing: every enquiry goes
// to a person. LIVE_ALLOW_MOCK=1 is for the tests only.
export const aiReady = () => !isDemoMode() || process.env.LIVE_ALLOW_MOCK === "1";

const emptyFirm = () => ({ entries: [], matters: [], outbox: [], seededFor: "live", nextMatter: 1 });

// Step 1: the enquiry as it came in.
export function openMatter(s, { contact, enquiry, answers = [], channel = "web" }) {
  s = s && Array.isArray(s.entries) ? s : emptyFirm();
  const id = `M-${String(s.nextMatter++).padStart(4, "0")}`;
  s.matters.unshift({
    id, at: new Date().toISOString(), simTime: null, contact, enquiry, answers: answers.filter((a) => a.answer),
    summary: { practice_area: null, urgency: "not triaged yet", headline: "New enquiry: not triaged yet, please read it" },
    agent: { outcome: "needs_review", channel, trail: [], outbox: [] },
  });
  return { state: s, id };
}

// Step 4: the note and what the agent did. A booking goes in the diary, emails in the Inbox.
export function completeMatter(s, id, { summary, agent }) {
  const m = s?.matters?.find((x) => x.id === id);
  if (!m) return s;
  Object.assign(m, { summary, agent });
  if (agent.booking) {
    const synced = (agent.sync || []).find((x) => x.kind === "diary" && (x.status === "simulated" || x.status === "synced"));
    s.entries.push({ area: summary.practice_area, slot_id: agent.booking.slot_id, kind: "booking", matter_id: id, client: m.contact.name, note: summary.headline, synced: synced?.connector || null });
  }
  for (const e of agent.outbox || []) s.outbox.unshift({ ...e, matter_id: id, at: new Date().toISOString(), simTime: null });
  return s;
}

function within(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("triage took too long")), ms); }),
  ]).finally(() => clearTimeout(timer));
}

// Returns { ok, id, settings, summary, agent, staff_copy }. Throws only if the enquiry couldn't
// be saved at all, so the caller can tell the client (or the email provider) to try again.
export async function takeEnquiry({ firmId, enquiry, answers = [], contact, language, channel = "web", settings: stored, integrations, diary = [] }, { agentModel } = {}) {
  const started = Date.now();
  const { settings } = cleanSettings(stored);
  const office = officeStatus(new Date(started));
  const source = { channel, after_hours: !!office.after_hours };
  let id;
  await updateState(firmId, "firm", (s) => { const out = openMatter(s, { contact, enquiry, answers, channel }); id = out.id; return out.state; }, "intake");
  await audit(firmId, "intake", "enquiry_received", { matter: id, channel });

  let summary, agent;
  try {
    if (!aiReady()) throw new Error("no AI key is set (ANTHROPIC_API_KEY)");
    ({ summary } = await within((async () => {
      // Triage runs on the server, even if the form already ran it to pick its questions.
      const assessment = await assessEnquiry(enquiry, { settings: stored, language });
      return { summary: await summariseEnquiry({ enquiry, answers, contact, assessment }, { settings: stored, language }) };
    })(), TRIAGE_MS));
    const input = {
      enquiry, answers, contact, summary, diary, office, channel, receivedAt: null,
      settings: stored, trustedSettings: true, clientApproval: true, bookingsOff: !liveBookingOn(), deadline: started + AGENT_BY_MS,
    };
    agent = agentModel ? await runAgent(input, { model: agentModel }) : isDemoMode() ? await runMockAgent(input) : await runAgent(input);
  } catch (err) {
    console.error(`Live intake failed for ${id}:`, err);
    const staff_copy = await sendEmail({ to: noteRecipient(settings), ...failureCopy({ id, contact, source }), audience: "staff" });
    await audit(firmId, "intake", "enquiry_needs_review", { matter: id, error: String(err.message).slice(0, 200), staff_email: delivery(staff_copy) });
    return { ok: false, id, settings, staff_copy };
  }

  // The client messages the agent wrote wait for a member of staff to approve them.
  for (const e of agent.outbox.filter((x) => x.needs_approval)) {
    delete e.needs_approval;
    try { e.approval_id = await queueMessage(firmId, id, e); }
    catch (err) {
      console.error(`Couldn't queue a client message for ${id}:`, err);
      e.delivery = "not sent: it couldn't be put up for approval, so please reply by hand";
    }
  }

  // Copy the result to the firm's connected systems. Never fails the enquiry.
  try {
    agent.sync = await syncToFirmSystems({ integrations, settings, contact, enquiry, summary, agent, source });
  } catch (err) {
    console.error("Sync failed:", err);
    agent.sync = [];
  }
  const to = noteRecipient(settings, summary, agent);
  const copy = intakeCopy({ settings, id, contact, summary, agent, source });
  const staff_copy = await sendEmail({ to, ...copy, audience: "staff" });
  agent.outbox.push({ to, to_name: "Staff", kind: "staff", ...copy, delivery: delivery(staff_copy) });
  await updateState(firmId, "firm", (s) => completeMatter(s, id, { summary, agent }), "intake");
  await audit(firmId, "intake", "enquiry_recorded", { matter: id, outcome: agent.outcome, staff_email: delivery(staff_copy) });
  return { ok: true, id, settings, summary, agent, staff_copy };
}
