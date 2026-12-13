// Guardrail tests: a scripted "model" deliberately tries to break the rules, and we check
// the code stops it. Runs offline with no API key: `npm test`.

import { test } from "node:test";
import assert from "node:assert/strict";

delete process.env.ANTHROPIC_API_KEY;
delete process.env.RESEND_API_KEY;
delete process.env.SHEET_WEBHOOK_URL;

const { runAgent } = await import("../lib/agent.js");
const { normaliseSummary } = await import("../lib/triage.js");

// A fake model that plays a fixed list of tool calls, one per turn, then stops.
function scripted(calls, { throwAt } = {}) {
  let i = 0;
  return async () => {
    if (throwAt === i) throw new Error("simulated API outage");
    const next = calls[i++];
    if (!next) return { content: [{ type: "text", text: "Done." }], stop_reason: "end_turn" };
    return { content: [{ type: "tool_use", id: `t${i}`, name: next[0], input: next[1] || {} }], stop_reason: "tool_use" };
  };
}

const contact = { name: "Sam Jones", email: "sam@example.com" };
const summary = (over) => normaliseSummary({ headline: "Test", practice_area: "employment", urgency: "standard", other_parties: [], ...over });
const refusedTools = (r) => r.trail.filter((t) => t.by === "agent" && t.result.refused).map((t) => t.tool);

test("cannot book before running the conflict check", async () => {
  const r = await runAgent(
    { enquiry: "Dismissed last week", contact, summary: summary() },
    { model: scripted([["book_consultation", { slot_id: "anything" }], ["finish", { staff_summary: "x" }]]) }
  );
  assert.deepEqual(refusedTools(r), ["book_consultation"]);
  assert.equal(r.booking, null);
});

test("cannot book through a conflict, even if it ignores the warning", async () => {
  const r = await runAgent(
    { enquiry: "Westbay Supplies says I owe them money", contact, summary: summary({ practice_area: "dispute_resolution", other_parties: ["Westbay Supplies"] }) },
    { model: scripted([["check_conflicts", { names: ["Westbay Supplies"] }], ["get_available_slots"], ["book_consultation", { slot_id: "x" }], ["send_client_message", { template: "booking_confirmation" }]]) }
  );
  assert.equal(r.booking, null);
  assert.ok(refusedTools(r).includes("book_consultation"));
  assert.ok(refusedTools(r).includes("send_client_message"));
  // Safety net escalates because the agent never did.
  assert.equal(r.outcome, "escalated");
  assert.ok(r.trail.some((t) => t.by === "safety-net" && t.tool === "escalate_to_human"));
});

test("conflict is caught from the enquiry text even if the model passes no names", async () => {
  const r = await runAgent(
    { enquiry: "My letting agent Coastline Lettings kept my deposit", contact, summary: summary({ practice_area: "dispute_resolution" }) },
    { model: scripted([["check_conflicts", { names: [] }]]) }
  );
  assert.equal(r.conflicts.length, 1);
  assert.equal(r.outcome, "escalated");
});

test("same opponent as an existing matter is not treated as a conflict", async () => {
  const r = await runAgent(
    { enquiry: "I was injured on a Bevan Construction site", contact, summary: summary({ practice_area: "personal_injury", other_parties: ["Bevan Construction Ltd"] }) },
    { model: scripted([["check_conflicts", { names: ["Bevan Construction Ltd"] }]]) }
  );
  assert.equal(r.conflicts.length, 0);
  assert.notEqual(r.outcome, "escalated");
});

test("cannot write free text to the client or use templates out of turn", async () => {
  const r = await runAgent(
    { enquiry: "Dismissed last week", contact, summary: summary() },
    { model: scripted([
      ["send_client_message", { template: "custom", text: "You have a strong case!" }],
      ["send_client_message", { template: "booking_confirmation" }],
      ["send_client_message", { template: "out_of_scope_referral" }],
      ["send_client_message", { template: "request_documents", documents: ["your bank PIN"] }],
    ]) }
  );
  assert.deepEqual(refusedTools(r), ["send_client_message", "send_client_message", "send_client_message", "send_client_message"]);
  for (const m of r.client_messages) assert.ok(!/strong case/i.test(m.text));
});

test("an emergency can't be put in the diary", async () => {
  const r = await runAgent(
    { enquiry: "He has been violent and won't return the children", contact, summary: summary({ practice_area: "family", urgency: "emergency" }) },
    { model: scripted([["check_conflicts", { names: [] }], ["get_available_slots"], ["book_consultation", { slot_id: "x" }]]) }
  );
  assert.equal(r.booking, null);
  assert.equal(r.outcome, "escalated");
  assert.ok(r.alerted, "family head should still be alerted by the safety net");
});

test("if the model stops early on an urgent matter, the safety net covers it", async () => {
  const r = await runAgent(
    { enquiry: "Dismissed last week", contact, summary: summary({ urgency: "urgent" }) },
    { model: scripted([]) }
  );
  const net = r.trail.filter((t) => t.by === "safety-net").map((t) => t.tool);
  assert.deepEqual(net, ["check_conflicts", "alert_fee_earner", "send_client_message", "create_matter"]);
  assert.equal(r.client_messages[0].template, "acknowledgement_priority");
  assert.equal(r.matter.status, "awaiting_callback");
});

test("if the AI API fails mid-run, the enquiry is escalated and still recorded", async () => {
  const r = await runAgent(
    { enquiry: "Buying a house", contact, summary: summary({ practice_area: "conveyancing" }) },
    { model: scripted([["check_conflicts", { names: [] }]], { throwAt: 1 }) }
  );
  assert.equal(r.outcome, "escalated");
  assert.ok(r.matter);
  assert.ok(r.client_messages.length === 1);
});

test("a well-behaved run books, confirms and records without the safety net", async () => {
  const first = await runAgent({ enquiry: "x", contact, summary: summary() }, { model: scripted([["check_conflicts", { names: [] }], ["get_available_slots"]]) });
  const slot = first.trail.find((t) => t.tool === "get_available_slots").result.slots[1].slot_id;
  const r = await runAgent(
    { enquiry: "Dismissed last week", contact, summary: summary() },
    { model: scripted([
      ["check_conflicts", { names: [] }],
      ["get_available_slots"],
      ["book_consultation", { slot_id: slot }],
      ["send_client_message", { template: "booking_confirmation" }],
      ["send_client_message", { template: "request_documents", documents: ["contract of employment", "dismissal letter or email"] }],
      ["create_matter", { status: "consultation_booked", note: "ok" }],
      ["finish", { staff_summary: "Booked." }],
    ]) }
  );
  assert.equal(r.outcome, "booked");
  assert.equal(r.safety_net_used, false);
  assert.equal(r.client_messages.length, 2);
  assert.match(r.client_messages[1].text, /contract of employment/);
});
