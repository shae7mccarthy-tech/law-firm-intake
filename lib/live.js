// Live mode: what changes when the system takes real enquiries for a real firm, instead of
// running as the public demo. Switched on with LIVE_MODE=1.
//
// The demo keeps everything in the visitor's browser (diary, settings, connections) and shows
// the visitor the staff view. None of that is right for real clients, so in live mode:
//
//  - The firm's settings come from its folder only (firms/<FIRM_ID>/). Settings, diary,
//    connections and arrival time sent from a browser are ignored.
//  - Nothing is booked, unless a real diary is connected (LIVE_BOOKING=1, which needs the diary
//    connector to actually write; it doesn't yet). Staff book the consultation, so nobody gets
//    a confirmation for a slot that only exists in a simulation.
//  - The browser only gets what the client should see: the follow-up questions, the 999 message
//    and a thank-you. The fee-earner note, urgency reasons, conflict results and staff emails
//    stay on the server.
//  - Every enquiry, from any channel, is copied to the firm's intake inbox (INTAKE_NOTIFY_TO,
//    or the practice manager), with the note and what the agent did. Until there's a database,
//    that email (and the Google Sheet, if set up) is the firm's record of the enquiry.
//  - Demo-only actions (the scripted morning, the simulated firm's conflict list) are refused.

import { areaLabel } from "./settings.js";

export const isLiveMode = () => process.env.LIVE_MODE === "1";
export const liveBookingOn = () => process.env.LIVE_BOOKING === "1";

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

const CHANNEL_NAMES = { web: "website form", embed: "website form", email: "email to the enquiries inbox", sms: "text after a missed call" };
const OUTCOMES = {
  booked: "Consultation booked",
  awaiting_callback: "Needs a call back: please book the consultation",
  referred: "Outside our areas: referral sent",
  escalated: "Escalated: needs a person now",
};

// The copy of every live enquiry that goes to the firm's intake inbox.
export function intakeCopy({ settings, contact, enquiry, answers = [], summary, agent, source = {} }) {
  const urgency = summary.urgency.toUpperCase();
  const list = (xs) => (xs?.length ? xs.map((x) => `  - ${x}`).join("\n") : "  (none)");
  const sent = (agent?.outbox || []).map((m) => `  - To ${m.to_name || m.to} (${m.kind}): "${m.subject}" [${m.delivery}]`);
  const lines = [
    `New enquiry via ${CHANNEL_NAMES[source.channel] || "website form"}${source.after_hours ? ", out of hours" : ""}.`,
    ``,
    `OUTCOME: ${OUTCOMES[agent?.outcome] || "Needs review"}`,
    agent?.booking ? `Booked: ${agent.booking.label} (${agent.booking.booking_id})` : "",
    agent?.escalated ? `Escalated to ${agent.escalated.to}: ${agent.escalated.reason}` : "",
    agent?.conflicts?.length ? `Possible conflict: ${agent.conflicts.map((c) => `${c.record} (${c.relationship})`).join("; ")}` : "",
    ``,
    `${summary.headline}`,
    `Area: ${areaLabel(settings, summary.practice_area) || "Not one of ours"} · Urgency: ${urgency}${summary.client_language === "cy" ? " · Client wrote in Welsh" : ""}`,
    `Client: ${contact.name || "(no name)"} · ${contact.email || "(no email)"}${contact.phone ? " · " + contact.phone : ""}`,
    source.subject ? `Their email subject: ${source.subject}` : "",
    ``,
    `Other parties (for the conflict check):\n${list(summary.other_parties)}`,
    `Key facts:\n${list(summary.key_facts)}`,
    `Key dates (to verify):\n${list(summary.key_dates.map((d) => `${d.date}: ${d.significance}`))}`,
    `Risk flags:\n${list(summary.risk_flags)}`,
    `Recommended next step: ${summary.recommended_next_step || "(none)"}`,
    `Questions for the first call:\n${list(summary.questions_for_call)}`,
    ``,
    `What the agent did: ${agent?.staff_summary || "(no summary)"}${agent?.safety_net_used ? " (the safety net finished some steps)" : ""}`,
    `Messages sent:\n${sent.length ? sent.join("\n") : "  (none)"}`,
    ``,
    `THEIR OWN WORDS`,
    `"""`,
    enquiry,
    `"""`,
    ...answers.filter((a) => a.answer).flatMap((a) => [`Q: ${a.question}`, `A: ${a.answer}`]),
    ``,
    `This is an automated triage. A person should read the enquiry before advising.`,
  ];
  const tag = agent?.outcome === "escalated" ? "ACTION NEEDED" : urgency;
  return {
    subject: `[New enquiry · ${tag}] ${summary.headline}`.slice(0, 200),
    text: lines.filter((l, i, all) => l !== "" || all[i - 1] !== "").join("\n"),
  };
}

// When processing fails part way, staff still get the enquiry, so nothing is lost.
export function failureCopy({ contact, enquiry, source = {}, error }) {
  return {
    subject: `[ACTION NEEDED] Enquiry could not be processed automatically`,
    text: [
      `An enquiry arrived via ${CHANNEL_NAMES[source.channel] || "the website form"} but the automatic triage failed (${error}).`,
      `Nothing has been sent to the client. Please read it and reply by hand.`,
      ``,
      `Client: ${contact.name || "(no name)"} · ${contact.email || "(no email)"}${contact.phone ? " · " + contact.phone : ""}`,
      source.subject ? `Subject: ${source.subject}` : "",
      ``,
      `"""`,
      enquiry,
      `"""`,
    ].filter((l) => l !== "").join("\n"),
  };
}

export const intakeInbox = (settings) => process.env.INTAKE_NOTIFY_TO || settings.supervisor.email;
