// Firm settings tests: settings change how the agent works for a firm, but can't weaken the
// guardrails. Runs offline with no API key: `npm test`.

import { test } from "node:test";
import assert from "node:assert/strict";

delete process.env.ANTHROPIC_API_KEY;
delete process.env.SHEET_WEBHOOK_URL;
delete process.env.SEND_WITH_CUSTOM_SETTINGS;

const { cleanSettings, defaultSettings, applyUrgencyRules, renderTemplate, FOOTER, POLICE_STATION_LINE } = await import("../lib/settings.js");
const { runAgent, runMockAgent } = await import("../lib/agent.js");
const { normaliseSummary, assessEnquiry, summariseEnquiry } = await import("../lib/triage.js");
const { assessSystemPrompt } = await import("../lib/prompts.js");

const contact = { name: "Sam Jones", email: "sam@example.com" };
const withChanges = (fn) => { const s = defaultSettings(); fn(s); return s; };
const scripted = (calls) => { let i = 0; return async () => {
  const next = calls[i++];
  if (!next) return { content: [{ type: "text", text: "Done." }], stop_reason: "end_turn" };
  return { content: [{ type: "tool_use", id: `t${i}`, name: next[0], input: next[1] || {} }], stop_reason: "tool_use" };
}; };

// ---------- validation ----------
test("no settings, or default settings, change nothing", () => {
  assert.deepEqual(cleanSettings(undefined).settings, defaultSettings());
  const r = cleanSettings(defaultSettings());
  assert.equal(r.customised, false);
  assert.deepEqual(r.warnings, []);
});

test("templates can't contain links, email addresses or unknown placeholders", () => {
  for (const body of [
    "Dear {first_name}, pay your deposit at https://evil.example now please.",
    "Dear {first_name}, visit www.harbour-pay.com to continue with us.",
    "Dear {first_name}, email deposits@harbour.example to continue please.",
    "Dear {first_name}, your case {case_value} looks strong, call us today.",
  ]) {
    const r = cleanSettings(withChanges((s) => { s.templates.acknowledgement_standard.body = body; }));
    assert.equal(r.settings.templates.acknowledgement_standard.body, defaultSettings().templates.acknowledgement_standard.body, body);
    assert.equal(r.warnings.length, 1, body);
  }
});

test("a booking confirmation must say when the booking is", () => {
  const r = cleanSettings(withChanges((s) => { s.templates.booking_confirmation = { subject: "Booked", body: "Dear {first_name}, you're booked in with us. Speak soon." }; }));
  assert.match(r.warnings[0], /\{booking_time\}/);
  assert.equal(r.settings.templates.booking_confirmation.subject, "Your consultation: {booking_time}");
});

test("bad emails are rejected and at least one practice area stays on", () => {
  const r = cleanSettings(withChanges((s) => {
    s.practice_areas[0].email = "not an email";
    for (const a of s.practice_areas) a.enabled = false;
  }));
  assert.equal(r.settings.practice_areas[0].email, defaultSettings().practice_areas[0].email);
  assert.ok(r.settings.practice_areas.every((a) => a.enabled));
  assert.equal(r.warnings.length, 2);
});

test("a firm's own practice area needs a description, and can't reuse a built-in name", () => {
  const r = cleanSettings(withChanges((s) => {
    s.practice_areas.push({ key: "immigration", label: "Immigration", enabled: true, description: "" });
    s.practice_areas.push({ key: "family", label: "Family 2", enabled: true, description: "x" });
  }));
  assert.equal(r.settings.practice_areas.length, 6);
  assert.equal(r.warnings.length, 2);
});

// ---------- templates ----------
test("the firm's wording is used, and the not-legal-advice footer is always added", () => {
  const s = cleanSettings(withChanges((x) => {
    x.firm_name = "Bridgend Law";
    x.templates.acknowledgement_standard = { subject: "Thanks, {first_name}", body: "Hi {first_name},\n\nThanks for getting in touch with {firm_name}. We'll ring you within two hours." };
  })).settings;
  const m = renderTemplate(s, "acknowledgement_standard", { first_name: "Sam", firm_name: s.firm_name });
  assert.equal(m.subject, "Thanks, Sam");
  assert.match(m.text, /^Hi Sam,\n\nThanks for getting in touch with Bridgend Law\. We'll ring you within two hours\./);
  assert.ok(m.text.endsWith(FOOTER));
});

test("the duty solicitor line is added to police station referrals whatever the wording", () => {
  const s = cleanSettings(withChanges((x) => { x.templates.out_of_scope_referral.body = "Dear {first_name}, sorry, we don't do this kind of work at {firm_name}."; })).settings;
  assert.ok(renderTemplate(s, "out_of_scope_referral", { first_name: "Sam" }, { policeStation: true }).text.includes(POLICE_STATION_LINE));
});

test("a client's name can't inject another placeholder", () => {
  const m = renderTemplate(defaultSettings(), "booking_confirmation", { first_name: "{booking_ref}", booking_ref: "BK-1", booking_time: "Tue" });
  assert.match(m.text, /^Dear \{booking_ref\},/);
});

// ---------- practice areas in the agent ----------
test("a practice area the firm switches off is referred, not booked", async () => {
  const settings = withChanges((s) => { s.practice_areas.find((a) => a.key === "employment").enabled = false; });
  assert.equal(normaliseSummary({ practice_area: "employment" }, cleanSettings(settings).settings).practice_area, "other");
  // Even if the note still says employment, the tools treat it as out of scope.
  const r = await runAgent(
    { enquiry: "I was dismissed", contact, settings, summary: normaliseSummary({ headline: "Dismissal", practice_area: "employment", urgency: "standard" }) },
    { model: scripted([["check_conflicts", { names: [] }], ["get_available_slots"], ["book_consultation", { slot_id: "x" }]]) }
  );
  assert.equal(r.booking, null);
  assert.equal(r.outcome, "referred");
  assert.ok(r.trail.some((t) => t.tool === "get_available_slots" && t.result.refused));
});

test("a firm's own practice area is triaged, booked, and alerts its own head", async () => {
  const settings = withChanges((s) => s.practice_areas.push({
    key: "immigration", label: "Immigration", enabled: true, description: "visas, settlement, citizenship, appeals",
    head: "Ana Silva", email: "ana.silva@harbour.example", documents: ["passport", "current visa or BRP"], keywords: ["visa", "home office"],
  }));
  const assessment = await assessEnquiry("My visa runs out and the Home Office hasn't replied to my application", { settings });
  assert.equal(assessment.practice_area, "immigration");
  assert.match(assessSystemPrompt(cleanSettings(settings).settings), /- immigration: visas, settlement, citizenship, appeals/);

  const summary = normaliseSummary({ headline: "Visa expiring", practice_area: "immigration", urgency: "urgent" }, cleanSettings(settings).settings);
  const r = await runMockAgent({ enquiry: "My visa runs out", contact, summary, settings });
  assert.equal(r.outcome, "booked");
  assert.equal(r.alerted.to, "Ana Silva");
  assert.ok(r.outbox.some((m) => m.to === "ana.silva@harbour.example"));
});

test("documents the agent may request come from the firm's list", async () => {
  const settings = withChanges((s) => { s.practice_areas.find((a) => a.key === "employment").documents = ["P45"]; });
  const r = await runAgent(
    { enquiry: "Dismissed", contact, settings, summary: normaliseSummary({ headline: "Dismissal", practice_area: "employment" }) },
    { model: scripted([["check_conflicts", { names: [] }], ["get_available_slots"]]) }
  );
  const slot = r.trail.find((t) => t.tool === "get_available_slots").result.slots[0].slot_id;
  const r2 = await runAgent(
    { enquiry: "Dismissed", contact, settings, summary: normaliseSummary({ headline: "Dismissal", practice_area: "employment" }) },
    { model: scripted([["check_conflicts", { names: [] }], ["book_consultation", { slot_id: slot }],
      ["send_client_message", { template: "request_documents", documents: ["contract of employment"] }],
      ["send_client_message", { template: "request_documents", documents: ["P45"] }]]) }
  );
  const sends = r2.trail.filter((t) => t.tool === "send_client_message");
  assert.equal(sends[0].result.refused, true);
  assert.equal(sends[1].result.ok, true);
  assert.match(r2.outbox.find((m) => m.subject === "Before your consultation").text, /- P45/);
});

// ---------- urgency rules ----------
test("a firm's urgency phrases raise standard to urgent, but never lower anything", () => {
  const s = cleanSettings(withChanges((x) => { x.urgency.urgent_phrases = ["Completion date"]; })).settings;
  assert.equal(applyUrgencyRules(s, { urgency: "standard", risk_flags: [] }, "Our completion date is next month").urgency, "urgent");
  assert.equal(applyUrgencyRules(s, { urgency: "low" }, "nothing relevant").urgency, "low");
  assert.equal(applyUrgencyRules(s, { urgency: "emergency" }, "completion date").urgency, "emergency");
});

test("urgency phrases are applied to the fee-earner note, so the agent alerts a solicitor", async () => {
  const settings = withChanges((s) => { s.urgency.urgent_phrases = ["section 21"]; });
  const summary = await summariseEnquiry({ enquiry: "My landlord gave me a section 21 notice", answers: [], contact, assessment: { practice_area: "dispute_resolution", urgency: "standard" } }, { settings });
  assert.equal(summary.urgency, "urgent");
  assert.ok(summary.risk_flags.some((f) => /Firm rule/.test(f)));
  const r = await runMockAgent({ enquiry: "section 21", contact, summary, settings });
  assert.ok(r.alerted);
});

// ---------- guardrails still hold ----------
test("with custom settings, an emergency is still escalated and never booked", async () => {
  const settings = withChanges((s) => { s.firm_name = "Bridgend Law"; s.supervisor = { name: "Pat Lee", email: "pat@bridgend.example" }; });
  const r = await runAgent(
    { enquiry: "He hurt me", contact, settings, summary: normaliseSummary({ headline: "Danger", practice_area: "family", urgency: "emergency" }) },
    { model: scripted([["check_conflicts", { names: [] }], ["get_available_slots"], ["book_consultation", { slot_id: "x" }]]) }
  );
  assert.equal(r.booking, null);
  assert.equal(r.outcome, "escalated");
  assert.equal(r.escalated.to, "Pat Lee");
});

test("with custom settings, a conflict still blocks booking", async () => {
  const settings = withChanges((s) => { s.templates.acknowledgement_standard.subject = "Hello from us"; });
  const r = await runAgent(
    { enquiry: "Westbay Supplies says I owe them money", contact, settings, summary: normaliseSummary({ headline: "Debt", practice_area: "dispute_resolution", other_parties: ["Westbay Supplies"] }) },
    { model: scripted([["check_conflicts", { names: ["Westbay Supplies"] }], ["book_consultation", { slot_id: "x" }]]) }
  );
  assert.equal(r.booking, null);
  assert.equal(r.outcome, "escalated");
});

test("emails built from custom settings are never sent for real", async () => {
  process.env.RESEND_API_KEY = "test"; process.env.EMAIL_FROM = "intake@harbour.example";
  const realFetch = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = async () => { fetched++; return { ok: true }; };
  try {
    const settings = withChanges((s) => { s.firm_name = "Anything Ltd"; });
    const r = await runMockAgent({ enquiry: "Buying a house", contact, settings, summary: normaliseSummary({ headline: "Purchase", practice_area: "conveyancing" }) });
    assert.ok(r.outbox.length > 0);
    assert.ok(r.outbox.every((m) => /simulated/.test(m.delivery)));
    assert.equal(fetched, 0);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.RESEND_API_KEY; delete process.env.EMAIL_FROM;
  }
});
