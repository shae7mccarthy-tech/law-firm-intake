// The complaints first-response desk.
//
// Any agent that reads a client's words (progress-update replies today; document replies and
// enquiries could feed it too) can spot a complaint. When it does, this module:
//
//   1. acknowledges the complaint to the client the same day, from a fixed template: who is
//      handling it, the date they will have a final response by, and how to reach the Legal
//      Ombudsman (LeO) if they are still unhappy
//   2. alerts the firm's complaints handler with the client's words
//   3. keeps the 8-week clock: reminders to the handler at weeks 2, 4, 6 and 7, and an
//      "overdue" alert if no final response has been recorded by the deadline
//   4. keeps a register the COLP can read
//
// Guardrails, enforced here in code:
//   - The agent never replies to the substance of a complaint, never apologises for anything
//     specific, never offers anything and never decides whether a complaint is upheld. The
//     acknowledgement is the only client email it sends, and it is fixed wording.
//   - A complaint is never closed by the agent. Only the handler records a final response.
//   - Every complaint is logged, however small (the SRA found firms leaving spoken and minor
//     complaints out of their records).
//
// Why: in 2025 the SRA found 30% of complaint files took longer than 8 weeks, and many final
// responses left out the client's right to go to LeO. See the ideas doc for sources.
//
// Every function here is deterministic. A complaint is plain JSON stored in the visitor's
// browser in the demo, so cleanComplaint rebuilds it from known fields on every request.

import { addDays, dateLabel, longDate, isWorkingDay } from "./documents.js";
import { checkLine } from "./settings.js";
import { FIRM } from "./firm.js";

// A firm's folder (firms/<firm-id>/complaints.json) can name its complaints handler (often
// the COLP or a partner; otherwise the practice manager handles complaints) and set a
// deadline for its final response that is SHORTER than 8 weeks, never longer. Everything
// else here (the acknowledgement wording, LeO's details, the checklist) is fixed.
export const MAX_RESPONSE_DAYS = 56; // 8 weeks, the SRA/LeO limit for a final response
const EMAIL = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[a-z]{2,}$/i;

// Reminders at a quarter, half and three-quarters of the way, and a week before the deadline.
// For 8 weeks that is days 14, 28, 42 and 49.
export const reminderDays = (days) => [...new Set([Math.round(days / 4), Math.round(days / 2), Math.round((3 * days) / 4), days - 7])]
  .filter((n) => n > 0 && n < days).sort((a, b) => a - b);

export function complaintsSetup(raw) {
  const warnings = [];
  let days = MAX_RESPONSE_DAYS;
  let handler = null;
  if (raw && typeof raw === "object") {
    if (raw.final_response_days !== undefined) {
      const n = Number(raw.final_response_days);
      if (Number.isInteger(n) && n >= 14 && n <= MAX_RESPONSE_DAYS) days = n;
      else warnings.push(`complaints.json final_response_days: use a whole number of days from 14 to ${MAX_RESPONSE_DAYS} (8 weeks is the legal maximum). Using ${MAX_RESPONSE_DAYS}.`);
    }
    if (raw.handler !== undefined) {
      const name = checkLine(raw.handler?.name, 80);
      const email = String(raw.handler?.email || "").trim();
      if (!name.problem && EMAIL.test(email)) handler = { name: name.value, email };
      else warnings.push("complaints.json handler: needs a name and a valid email. Complaints go to the practice manager.");
    }
  }
  return { limits: { final_response_days: days, reminder_days: reminderDays(days) }, handler, warnings };
}
const FIRM_COMPLAINTS = complaintsSetup(FIRM.complaints);
export const LIMITS = FIRM_COMPLAINTS.limits;
export const firmComplaintsWarnings = FIRM_COMPLAINTS.warnings;

// LeO's published signposting details (legalombudsman.org.uk, checked 15 Dec 2026).
// A firm must check these against its own complaints procedure before going live.
export const LEO = {
  web: "www.legalombudsman.org.uk",
  phone: "0300 555 0333",
  email: "enquiries@legalombudsman.org.uk",
  post: "Legal Ombudsman, PO Box 6167, Slough, SL1 0EH",
};

// What the handler's final response letter must include. Shown as a checklist; the agent
// never writes the letter.
export const FINAL_RESPONSE_CHECKLIST = [
  "Answer each point the client raised, in plain English",
  "Say what you will do to put things right, if anything",
  "Tell the client they can go to the Legal Ombudsman if they are still unhappy",
  "Say they must contact LeO within six months of this final response (and within one year of the problem, or of when they should have known about it)",
  `Give LeO's contact details: ${LEO.web}, ${LEO.phone}, ${LEO.email}, ${LEO.post}`,
  "Where relevant, tell the client they may also complain to the SRA about professional conduct",
];

const STATUSES = ["open", "responded"];
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const str = (v, n) => String(v ?? "").slice(0, n);
const isoOr = (v, d = null) => (ISO.test(String(v)) ? String(v) : d);
const safeFirstName = (name) => (String(name || "").trim().split(/\s+/)[0] || "there").replace(/[^\p{L}\p{M}'-]/gu, "").slice(0, 30) || "there";

export const FOOTER = "This is an automated acknowledgement. It is not legal advice and it does not respond to the points you raised: your complaint is with a person, who will reply in full.";

export function cleanComplaint(raw) {
  if (!raw || typeof raw !== "object") return null;
  const received = isoOr(raw.received);
  if (!received) return null;
  return {
    id: str(raw.id, 20),
    file_id: str(raw.file_id, 20),
    matter_id: str(raw.matter_id, 20),
    client: { name: str(raw.client?.name, 120), email: str(raw.client?.email, 200) },
    area: str(raw.area, 40),
    received,
    source: str(raw.source, 60),
    words: str(raw.words, 1500),
    summary: str(raw.summary, 300),
    status: STATUSES.includes(raw.status) ? raw.status : "open",
    due: addDays(received, LIMITS.final_response_days),
    reminders: (Array.isArray(raw.reminders) ? raw.reminders : []).filter((n) => LIMITS.reminder_days.includes(n)),
    overdue_alerted: !!raw.overdue_alerted,
    responded: isoOr(raw.responded),
    last_run: isoOr(raw.last_run),
    events: (Array.isArray(raw.events) ? raw.events : []).slice(-60).map((e) => ({
      date: isoOr(e?.date, received), type: str(e?.type, 30), text: str(e?.text, 600),
      ...(e?.email ? { email: { to: str(e.email.to, 200), to_name: str(e.email.to_name, 120), kind: e.email.kind === "staff" ? "staff" : "client", subject: str(e.email.subject, 200), text: str(e.email.text, 3000), delivery: str(e.email.delivery, 120) } } : {}),
    })),
  };
}

const DELIVERY = "simulated (demo: nothing is sent)";
const deadlineName = () => (LIMITS.final_response_days === MAX_RESPONSE_DAYS ? "8 weeks" : `The firm's ${LIMITS.final_response_days}-day deadline`);
const handler = (settings) => FIRM_COMPLAINTS.handler || { name: settings.supervisor.name, email: settings.supervisor.email };

function ackEmail(c, settings) {
  const h = handler(settings);
  const text = `Dear ${safeFirstName(c.client.name)},

Thank you for telling us you are unhappy. We take this seriously and have logged it as a complaint under our complaints procedure.

${h.name} will look into it and will send you a full written response by ${longDate(c.due)} at the latest. They may contact you before then if they need more information.

If you are still unhappy after our final response, or we have not responded within 8 weeks, you can ask the Legal Ombudsman to look into it:
- Website: ${LEO.web}
- Phone: ${LEO.phone}
- Email: ${LEO.email}
- Post: ${LEO.post}

Kind regards,
${settings.firm_name}

${FOOTER}`;
  return { to: c.client.email, to_name: c.client.name, kind: "client", subject: "We have received your complaint", text, delivery: DELIVERY };
}

function staffEmail(c, settings, subject, body) {
  const h = handler(settings);
  return { to: h.email, to_name: h.name, kind: "staff", subject, text: `${body}\n\nClient: ${c.client.name} <${c.client.email}>\nMatter: ${c.matter_id || c.file_id}\nReceived: ${dateLabel(c.received)} · Final response due: ${dateLabel(c.due)}`, delivery: DELIVERY };
}

// A complaint has been spotted. Acknowledge it and tell the handler, both the same day.
export function openComplaint({ id, file_id, matter_id, client, area, date, source, words, summary }, settings) {
  const c = cleanComplaint({ id, file_id, matter_id, client, area, received: date, source, words, summary, status: "open", events: [] });
  const emails = [];
  const ack = ackEmail(c, settings);
  const alert = staffEmail(c, settings, `New complaint: ${c.client.name}`,
    `The agent has logged a complaint from ${c.client.name} (spotted in ${c.source || "a client message"}).\n\nTheir words:\n"${c.words}"\n\n${c.summary}\n\nThe client has had a fixed acknowledgement with your name, the response date and the Legal Ombudsman's details. The agent has not replied to anything they raised. Please send the final response by ${longDate(c.due)}.\n\nThe final response must:\n${FINAL_RESPONSE_CHECKLIST.map((x) => `- ${x}`).join("\n")}`);
  emails.push(ack, alert);
  c.events.push({ date, type: "opened", text: `Complaint logged from ${c.source || "a client message"}. Final response due ${dateLabel(c.due)}.` });
  c.events.push({ date, type: "ack", text: "Sent the client a fixed acknowledgement with the handler's name, the response date and LeO's details.", email: ack });
  c.events.push({ date, type: "staff", text: `Alerted ${handler(settings).name}.`, email: alert });
  return { complaint: c, emails };
}

// The morning run: remind the handler on schedule, and flag it if the deadline passes.
export function runComplaintDay(complaint, date, settings) {
  const c = complaint;
  const emails = [];
  if (!ISO.test(date) || c.status !== "open" || (c.last_run && date <= c.last_run)) return { complaint: c, emails };
  c.last_run = date;
  const age = Math.round((new Date(`${date}T12:00:00Z`) - new Date(`${c.received}T12:00:00Z`)) / 86400000);
  if (age >= LIMITS.final_response_days) {
    if (!c.overdue_alerted) {
      c.overdue_alerted = true;
      const e = staffEmail(c, settings, `OVERDUE complaint: ${c.client.name}`, LIMITS.final_response_days === MAX_RESPONSE_DAYS
        ? `No final response has been recorded and the 8-week limit passed on ${dateLabel(c.due)}. The client can now go straight to the Legal Ombudsman. Please send the final response today and record it.`
        : `No final response has been recorded and the firm's own ${LIMITS.final_response_days}-day deadline passed on ${dateLabel(c.due)}. The 8-week legal limit, after which the client can go straight to the Legal Ombudsman, is ${dateLabel(addDays(c.received, MAX_RESPONSE_DAYS))}. Please send the final response today and record it.`);
      emails.push(e);
      c.events.push({ date, type: "overdue", text: `${deadlineName()} passed with no final response recorded. Alerted the handler.`, email: e });
    }
    return { complaint: c, emails };
  }
  // Remind on the first working day on or after each reminder point.
  for (const n of LIMITS.reminder_days) {
    if (c.reminders.includes(n) || age < n || !isWorkingDay(date)) continue;
    c.reminders.push(n);
    const left = LIMITS.final_response_days - age;
    const e = staffEmail(c, settings, `Complaint reminder (${Math.round(n / 7)} weeks): ${c.client.name}`, `This complaint is ${Math.floor(age / 7)} weeks old. The final response is due in ${left} days, by ${longDate(c.due)}.`);
    emails.push(e);
    c.events.push({ date, type: "reminder", text: `Week ${Math.round(n / 7)} reminder to the handler: ${left} days left.`, email: e });
    break; // one reminder a day at most
  }
  return { complaint: c, emails };
}

// The handler records that the final response has gone. Only a person can do this.
export function recordResponse(complaint, { date }, settings) {
  const c = complaint;
  if (c.status === "responded") return { complaint: c, emails: [], error: "Already recorded." };
  c.status = "responded";
  c.responded = date;
  const late = date > c.due;
  c.events.push({ date, type: "responded", text: `${handler(settings).name} recorded the final response${late ? `, after the ${LIMITS.final_response_days === MAX_RESPONSE_DAYS ? "8-week limit" : "deadline"}` : `, ${Math.round((new Date(`${c.due}T12:00:00Z`) - new Date(`${date}T12:00:00Z`)) / 86400000)} days inside the limit`}.` });
  return { complaint: c, emails: [] };
}

// For the register view.
export const nextComplaintStep = (c) => {
  if (c.status === "responded") return null;
  const n = LIMITS.reminder_days.find((d) => !c.reminders.includes(d));
  return n ? { date: addDays(c.received, n), text: `Reminder to the handler (week ${Math.round(n / 7)})` } : { date: c.due, text: "Final response due" };
};

