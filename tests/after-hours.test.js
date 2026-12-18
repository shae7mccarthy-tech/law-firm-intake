// Out-of-hours cover and missed-call text-back (lib/hours.js). Offline: `npm test`.

import { test } from "node:test";
import assert from "node:assert/strict";

delete process.env.ANTHROPIC_API_KEY;
delete process.env.RESEND_API_KEY;
delete process.env.SHEET_WEBHOOK_URL;

const { runAgent, runMockAgent } = await import("../lib/agent.js");
const { normaliseSummary } = await import("../lib/triage.js");
const { officeStatus, receivedAt, missedCallText, arrivalBrief, ON_CALL } = await import("../lib/hours.js");

const summary = (over) => normaliseSummary({ headline: "Test", practice_area: "employment", urgency: "standard", other_parties: [], ...over });
const night = officeStatus(new Date("2026-12-15T21:47:00Z")); // Tuesday, 9:47pm
const weekend = officeStatus(new Date("2026-12-19T10:00:00Z")); // Saturday
const office = officeStatus(new Date("2026-12-15T10:30:00Z")); // Tuesday, 10:30am

function scripted(calls) {
  let i = 0;
  return async () => {
    const next = calls[i++];
    if (!next) return { content: [{ type: "text", text: "Done." }], stop_reason: "end_turn" };
    return { content: [{ type: "tool_use", id: `t${i}`, name: next[0], input: next[1] || {} }], stop_reason: "tool_use" };
  };
}

test("office hours: weekday daytime is open; evenings, weekends and bank holidays are not", () => {
  assert.equal(office.open, true);
  assert.equal(night.after_hours, true);
  assert.match(night.reopens, /^9am tomorrow \(Wednesday 16 December\)$/);
  assert.match(weekend.reopens, /Monday 21 December/);
  assert.match(officeStatus(new Date("2026-12-24T18:00:00Z")).reopens, /Tuesday 29 December/); // Christmas and Boxing Day (moved)
  assert.equal(officeStatus(new Date("2026-12-16T08:59:00Z")).reopens, "9am this morning");
  assert.equal(officeStatus(new Date("2026-12-16T17:30:00Z")).after_hours, true);
});

test("the demo's chosen arrival time is only accepted near now", () => {
  const now = Date.parse("2026-12-15T10:30:00Z");
  assert.equal(receivedAt("2026-12-15T21:47:00Z", now).toISOString(), "2026-12-15T21:47:00.000Z");
  assert.equal(receivedAt("2030-01-01T00:00:00Z", now).getTime(), now);
  assert.equal(receivedAt("not a date", now).getTime(), now);
});

test("missed-call text has fixed wording, no links, and the 999 line", () => {
  const t = missedCallText({ firmName: "Harbour & Co Solicitors", office: night });
  assert.match(t, /Sorry we missed your call/);
  assert.match(t, /closed until 9am tomorrow/);
  assert.match(t, /call 999/);
  assert.doesNotMatch(t, /https?:|www\.|@/);
});

test("an ordinary web enquiry in office hours adds nothing to the agent's prompt", () => {
  assert.equal(arrivalBrief({ office, channel: "web" }), "");
  assert.equal(arrivalBrief({}), "");
  assert.match(arrivalBrief({ office: night, channel: "sms" }), /outside office hours[\s\S]*by text message/);
});

test("out of hours, the acknowledgement says when the office reopens, never 'today'", async () => {
  const r = await runMockAgent({
    enquiry: "My employer has given me a final written warning and I want advice",
    contact: { name: "Sam Jones", email: "sam@example.com" },
    summary: summary(), office: night,
    diary: [], // diary has free slots, so it books; force an acknowledgement instead:
  });
  // The demo agent books, so check the booking confirmation went out by email as normal.
  assert.equal(r.outcome, "booked");
  assert.equal(r.after_hours.reopens, night.reopens);

  const ack = await runAgent(
    { enquiry: "Please call me about my redundancy", contact: { name: "Sam Jones", email: "sam@example.com" }, summary: summary(), office: night },
    { model: scripted([["check_conflicts", { names: [] }], ["send_client_message", { template: "acknowledgement_standard" }], ["create_matter", { status: "awaiting_callback", note: "x" }], ["finish", { staff_summary: "x" }]]) }
  );
  const mail = ack.outbox.find((m) => m.kind === "client");
  assert.match(mail.text, /Our office is closed at the moment/);
  assert.match(mail.text, /9am tomorrow \(Wednesday 16 December\)/);
  assert.match(mail.text, /not legal advice/);
  assert.doesNotMatch(mail.text, /today/i);
});

test("urgent out of hours: the alert is marked out of hours and the client gets the 999 line", async () => {
  const r = await runMockAgent({
    enquiry: "I was dismissed today and I think it's unfair",
    contact: { name: "Sam Jones", email: "sam@example.com" },
    summary: summary({ urgency: "urgent", risk_flags: ["Tribunal time limit"] }), office: night,
    diary: Array.from({ length: 0 }),
  });
  const alert = r.outbox.find((m) => m.kind === "staff");
  assert.match(alert.subject, /OUT OF HOURS/);
  assert.match(alert.text, /Received out of hours/);
  assert.ok(r.alerted);
});

test("an emergency out of hours also texts the on-call solicitor, even if the model never asks", async () => {
  const r = await runAgent(
    { enquiry: "My ex has just threatened me and is outside", contact: { name: "Leah Morris", email: "leah@example.com", phone: "07700 900105" }, summary: summary({ practice_area: "family", urgency: "emergency" }), office: night },
    { model: scripted([["check_conflicts", { names: [] }], ["finish", { staff_summary: "x" }]]) }
  );
  assert.equal(r.outcome, "escalated");
  assert.equal(r.booking, null);
  const sms = r.outbox.find((m) => m.channel === "sms" && m.kind === "staff");
  assert.equal(sms.to, ON_CALL.phone);
  assert.match(sms.text, /EMERGENCY/);
  assert.ok(r.on_call);
  const client = r.outbox.find((m) => m.kind === "client");
  assert.match(client.text, /call 999/);
});

test("in office hours an emergency is escalated as before, with no on-call text", async () => {
  const r = await runAgent(
    { enquiry: "My ex has just threatened me", contact: { name: "Leah Morris", email: "leah@example.com" }, summary: summary({ practice_area: "family", urgency: "emergency" }), office },
    { model: scripted([["check_conflicts", { names: [] }]]) }
  );
  assert.equal(r.outcome, "escalated");
  assert.equal(r.on_call, null);
  assert.ok(!r.outbox.some((m) => m.channel === "sms"));
});

test("a missed-call client with no email is messaged by text, with the same guardrails", async () => {
  const r = await runMockAgent({
    enquiry: "Hi I'm buying a house in Bridgend and need a solicitor",
    contact: { name: "Gwen Thomas", email: "", phone: "07700 900321" },
    summary: summary({ practice_area: "conveyancing" }), channel: "sms", office: night,
  });
  assert.equal(r.outcome, "booked");
  const texts = r.outbox.filter((m) => m.kind === "client");
  assert.ok(texts.length >= 1);
  assert.ok(texts.every((m) => m.channel === "sms" && m.to === "07700 900321"));
  assert.match(texts[0].text, /not legal advice/);
  assert.doesNotMatch(texts[0].text, /this email/);
});

test("a text client still can't be sent free text or more than three messages", async () => {
  const r = await runAgent(
    { enquiry: "Buying a flat", contact: { name: "Gwen Thomas", phone: "07700 900321" }, summary: summary({ practice_area: "conveyancing" }), channel: "sms" },
    { model: scripted([
      ["send_client_message", { template: "free_text", text: "You'll definitely win" }],
      ["send_client_message", { template: "acknowledgement_standard" }],
      ["send_client_message", { template: "acknowledgement_standard" }],
    ]) }
  );
  const refused = r.trail.filter((t) => t.by === "agent" && t.result.refused).map((t) => t.tool);
  assert.equal(refused.length, 2);
  assert.equal(r.outbox.filter((m) => m.kind === "client").length, 1);
});

test("the safety net acknowledges a text client if the agent stops early", async () => {
  const r = await runAgent(
    { enquiry: "Need a will", contact: { name: "Gwen Thomas", phone: "07700 900321" }, summary: summary({ practice_area: "wills_probate" }), channel: "sms", office: night },
    { model: scripted([]) }
  );
  const net = r.trail.find((t) => t.by === "safety-net" && t.tool === "send_client_message");
  assert.ok(net);
  assert.equal(r.outbox.find((m) => m.kind === "client").channel, "sms");
});

test("a Welsh client out of hours gets the reopening time in both languages, never 'heddiw' (today)", async () => {
  const r = await runAgent(
    { enquiry: "Rwy angen help gyda fy swydd", contact: { name: "Gwen Thomas", email: "gwen@example.com" }, summary: { ...summary({ urgency: "urgent" }), client_language: "cy" }, office: night },
    { model: scripted([["check_conflicts", { names: [] }], ["send_client_message", { template: "acknowledgement_priority" }], ["create_matter", { status: "awaiting_callback", note: "x" }], ["finish", { staff_summary: "x" }]]) }
  );
  const mail = r.outbox.find((m) => m.kind === "client");
  const [cy, en] = mail.text.split("--- English ---");
  assert.match(cy, /Mae ein swyddfa ar gau/);
  assert.match(cy, /9am, Dydd Mercher 16 Rhagfyr/);
  assert.match(cy, /ffoniwch 999/);
  assert.doesNotMatch(cy, /heddiw/);
  assert.match(en, /9am tomorrow \(Wednesday 16 December\)/);
  assert.doesNotMatch(en, /today/i);
});

test("a Welsh text client sees 'reply to this message', not 'this email'", async () => {
  const r = await runMockAgent({
    enquiry: "Rwy'n prynu tŷ ym Mhencoed",
    contact: { name: "Gwen Thomas", email: "", phone: "07700 900321" },
    summary: { ...summary({ practice_area: "conveyancing" }), client_language: "cy" }, channel: "sms",
  });
  const t = r.outbox.find((m) => m.kind === "client" && m.channel === "sms");
  assert.doesNotMatch(t.text, /e-bost hwn|this email/);
});
