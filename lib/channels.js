// What a real enquiry looks like from the outside, in live mode (DATABASE_URL set): what the
// client's browser is allowed to see, and the note staff are emailed. lib/intake.js runs the
// enquiry itself; lib/live.js is the gate every request goes through.

import { areaLabel, areaFor } from "./settings.js";

// Live mode doesn't book unless LIVE_BOOKING=1. The back office's diary isn't connected to a
// real one yet, so staff book the consultation themselves and nobody gets a confirmation for
// a slot a solicitor doesn't know about.
export const liveBookingOn = () => process.env.LIVE_BOOKING === "1";

// Where staff log in, for links in their emails. Vercel sets the second one itself.
export function backOfficeUrl() {
  const base = process.env.APP_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "");
  return base ? `${base.replace(/\/+$/, "")}/firm` : "";
}
const where = () => backOfficeUrl() || "the back office";

// The parts of the triage the client's browser needs to carry on with the form.
export function clientAssessment(a) {
  return {
    follow_up_questions: a.follow_up_questions,
    safety_message: a.safety_message,
    out_of_scope: a.out_of_scope,
    language: a.language,
  };
}

// What the thank-you message needs, and nothing more.
export function clientResult(summary, agent, settings) {
  return {
    practice_area: summary.practice_area,
    area_label: areaLabel(settings, summary.practice_area),
    priority: summary.urgency === "urgent" || summary.urgency === "emergency",
    client_language: summary.client_language,
    booking: agent?.booking ? { label: agent.booking.label, slot_id: agent.booking.slot_id } : null,
  };
}

const CHANNEL_NAMES = { web: "website form", email: "email to the enquiries inbox" };
const OUTCOMES = {
  booked: "Consultation booked",
  awaiting_callback: "Needs a call back: please book the consultation",
  referred: "Outside our areas",
  escalated: "Escalated: needs a person now",
};

// The note emailed to staff for every live enquiry. It leaves out the client's own words and
// any conflict details: those are in the database, behind the staff login, not in an inbox.
export function intakeCopy({ settings, id, contact, summary, agent, source = {} }) {
  const urgency = summary.urgency.toUpperCase();
  const list = (xs) => (xs?.length ? xs.map((x) => `  - ${x}`).join("\n") : "  (none)");
  const messages = (agent?.outbox || []).filter((m) => m.kind === "client").map((m) => `  - "${m.subject}" [${m.delivery}]`);
  const waiting = (agent?.outbox || []).filter((m) => m.approval_id).length;
  const lines = [
    `New enquiry ${id} via ${CHANNEL_NAMES[source.channel] || "website form"}${source.after_hours ? ", out of hours" : ""}.`,
    ``,
    `OUTCOME: ${OUTCOMES[agent?.outcome] || "Needs review"}`,
    agent?.booking ? `Booked: ${agent.booking.label} (${agent.booking.booking_id})` : "",
    agent?.conflicts?.length ? `Possible conflict of interest: see the matter in the back office before anyone contacts them.` : "",
    agent?.conflict_list_missing ? `The firm's conflict list hasn't been imported, so conflicts have NOT been checked.` : "",
    waiting ? `TO APPROVE: ${waiting === 1 ? "a reply to the client is" : `${waiting} replies to the client are`} waiting. Nothing goes to them until someone approves it: ${where()}` : "",
    ``,
    `${summary.headline}`,
    `Area: ${areaLabel(settings, summary.practice_area) || "Not one of ours"} · Urgency: ${urgency}${summary.client_language === "cy" ? " · Client wrote in Welsh" : ""}`,
    `Client: ${contact.name || "(no name)"} · ${contact.email || "(no email)"}${contact.phone ? " · " + contact.phone : ""}`,
    ``,
    `Key facts:\n${list(summary.key_facts)}`,
    `Key dates (to verify):\n${list(summary.key_dates.map((d) => `${d.date}: ${d.significance}`))}`,
    `Risk flags:\n${list(summary.risk_flags)}`,
    `Recommended next step: ${summary.recommended_next_step || "(none)"}`,
    `Questions for the first call:\n${list(summary.questions_for_call)}`,
    ``,
    `Messages to the client:\n${messages.length ? messages.join("\n") : "  (none)"}`,
    ``,
    `Their own words and the full record: ${where()}`,
    `This is an automated triage. A person should read the enquiry before advising.`,
  ];
  const tag = agent?.outcome === "escalated" ? "ACTION NEEDED" : urgency;
  return {
    subject: `[New enquiry · ${tag}] ${summary.headline}`.slice(0, 200),
    text: lines.filter((l, i, all) => l !== "" || all[i - 1] !== "").join("\n"),
  };
}

// When the automatic triage fails, staff still hear about the enquiry, so nothing is lost.
export function failureCopy({ id, contact, source = {} }) {
  return {
    subject: `[ACTION NEEDED] Enquiry ${id} could not be processed automatically`,
    text: [
      `An enquiry arrived via ${CHANNEL_NAMES[source.channel] || "website form"} but the automatic triage failed.`,
      `Nothing has been sent to the client, and conflicts have not been checked. Please read it and reply by hand.`,
      ``,
      `Client: ${contact.name || "(no name)"} · ${contact.email || "(no email)"}${contact.phone ? " · " + contact.phone : ""}`,
      `Their own words: ${where()} (matter ${id})`,
    ].join("\n"),
  };
}

// Who gets the note: the intake inbox if the firm has one, otherwise the head of the
// department. Anything escalated (a possible conflict, someone in danger), outside the firm's
// areas or not triaged goes to the practice manager.
export function noteRecipient(settings, summary, agent) {
  if (process.env.INTAKE_NOTIFY_TO) return process.env.INTAKE_NOTIFY_TO;
  const dept = summary && agent && agent.outcome !== "escalated" ? areaFor(settings, summary.practice_area) : null;
  return dept?.email || settings.supervisor.email;
}
