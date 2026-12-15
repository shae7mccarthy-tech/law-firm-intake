// Welsh-language enquiries. Runs offline with no API key: `npm test`.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

delete process.env.ANTHROPIC_API_KEY;
delete process.env.RESEND_API_KEY;
delete process.env.SHEET_WEBHOOK_URL;

const { looksWelsh, resolveLanguage, slotLabelCy, ENGLISH_DIVIDER, CY_FOOTER } = await import("../lib/language.js");
const { assessEnquiry, summariseEnquiry, normaliseSummary } = await import("../lib/triage.js");
const { runAgent, runMockAgent } = await import("../lib/agent.js");
const { FOOTER } = await import("../lib/settings.js");

const cases = JSON.parse(fs.readFileSync(new URL("../evals/agent-cases.json", import.meta.url), "utf8"));
const welshCases = cases.filter((c) => c.expected.language === "cy");
const englishCases = cases.filter((c) => c.expected.language !== "cy");

test("spots every Welsh eval enquiry and none of the English ones", () => {
  assert.ok(welshCases.length >= 6);
  for (const c of welshCases) assert.ok(looksWelsh(c.enquiry), `missed Welsh: ${c.label}`);
  for (const c of englishCases) assert.ok(!looksWelsh(c.enquiry), `English read as Welsh: ${c.label}`);
});

test("Welsh place and people names in an English enquiry don't switch language", () => {
  assert.equal(resolveLanguage(undefined, "We're buying a house in Ystradgynlais from Mr Dafydd ap Gwilym, near Pen-y-bont."), "en");
  assert.equal(resolveLanguage(undefined, "Diolch for your help, my landlord in Llanelli kept my deposit."), "en");
});

test("picking Cymraeg makes the client Welsh even if they write in English", () => {
  assert.equal(resolveLanguage("cy", "I need a will"), "cy");
  assert.equal(resolveLanguage("en", "Mae fy ngŵr wedi marw ac rydw i angen help gyda'r ewyllys"), "cy");
});

test("Welsh dates", () => {
  assert.equal(slotLabelCy("2026-12-16T09:30"), "Dydd Mercher 16 Rhagfyr, 09:30");
  assert.equal(slotLabelCy("2027-01-04T14:00"), "Dydd Llun 4 Ionawr, 14:00");
});

test("Welsh enquiry: questions and 999 message in Welsh, note in English with the original quoted", async () => {
  const enquiry = "Mae fy ngŵr wedi bod yn dreisgar eto heno ac mae gen i ofn am fy niogelwch i a'r plant.";
  const a = await assessEnquiry(enquiry);
  assert.equal(a.language, "cy");
  assert.equal(a.urgency, "emergency");
  assert.ok(looksWelsh(a.follow_up_questions.join(" ")));
  assert.match(a.safety_message, /ffoniwch 999/);
  const answers = [{ question: a.follow_up_questions[0], answer: "Ydyn, rydym yn briod ers deng mlynedd" }];
  const s = await summariseEnquiry({ enquiry, answers, contact: { name: "Catrin" }, assessment: a });
  assert.equal(s.client_language, "cy");
  assert.equal(s.original_enquiry, enquiry);
  assert.equal(s.original_answers[0].answer, answers[0].answer);
  assert.match(s.language_note, /Welsh/);
});

test("English enquiry is untouched", async () => {
  const a = await assessEnquiry("I was dismissed last week after raising a grievance.");
  assert.equal(a.language, "en");
  const s = await summariseEnquiry({ enquiry: "I was dismissed last week after raising a grievance.", answers: [], contact: {}, assessment: a });
  assert.equal(s.client_language, "en");
  assert.equal(s.original_enquiry, undefined);
});

const contact = { name: "Dafydd Jones", email: "dafydd@example.com" };
const welshSummary = (over) => normaliseSummary({ headline: "Test", practice_area: "conveyancing", urgency: "standard", other_parties: [], client_language: "cy", ...over });

test("Welsh client: booking email is Welsh first, English underneath, both footers in code", async () => {
  const r = await runMockAgent({ enquiry: "Rydym yn prynu tŷ", contact, summary: welshSummary() });
  assert.equal(r.outcome, "booked");
  const m = r.client_messages.find((x) => x.template === "booking_confirmation");
  const mail = r.outbox.find((x) => x.kind === "client");
  const [cy, en] = mail.text.split(ENGLISH_DIVIDER);
  assert.ok(looksWelsh(cy) && !looksWelsh(en));
  assert.ok(cy.includes(CY_FOOTER) && en.includes(FOOTER));
  assert.ok(cy.includes("Trawsgludo") && cy.includes(r.booking.booking_id));
  assert.ok(cy.includes(slotLabelCy(r.booking.slot_id)));
  assert.match(mail.subject, /^Eich ymgynghoriad: .* \/ Your consultation: /);
  assert.ok(m);
});

test("Welsh client: staff emails stay in English and say the client wrote in Welsh", async () => {
  const r = await runMockAgent({ enquiry: "Mae fy ngŵr yn dreisgar", contact, summary: welshSummary({ practice_area: "family", urgency: "emergency" }) });
  assert.equal(r.outcome, "escalated");
  const staff = r.outbox.filter((x) => x.kind === "staff");
  assert.ok(staff.length >= 2);
  for (const s of staff) {
    assert.ok(!s.text.includes(ENGLISH_DIVIDER));
    assert.match(s.text, /Client language: Welsh/);
  }
});

test("Welsh client: documents list is translated, police station line is in both languages", async () => {
  const docs = await runAgent(
    { enquiry: "Rydym yn prynu tŷ", contact, summary: welshSummary() },
    { model: scripted([["check_conflicts", { names: [] }], ["get_available_slots"], ["book_consultation", { slot_id: "FIRST" }], ["send_client_message", { template: "request_documents", documents: ["photo ID", "proof of address"] }]]) }
  );
  const mail = docs.outbox.find((x) => x.subject.startsWith("Cyn eich ymgynghoriad"));
  assert.ok(mail, "documents email sent");
  assert.match(mail.text, /- prawf adnabod gyda llun/);
  assert.match(mail.text, /- photo ID/);

  const police = await runMockAgent({ enquiry: "Mae fy mab yng ngorsaf heddlu Pen-y-bont", contact, summary: welshSummary({ practice_area: "other", urgency: "urgent" }) });
  const ref = police.outbox.find((x) => x.kind === "client");
  assert.match(ref.text, /cyfreithiwr ar ddyletswydd/);
  assert.match(ref.text, /duty solicitor/);
});

test("Welsh enquiries get the same guardrails: a conflict still blocks booking", async () => {
  const r = await runAgent(
    { enquiry: "Cefais ffurflen hawlio gan Westbay Supplies", contact, summary: welshSummary({ practice_area: "dispute_resolution", other_parties: ["Westbay Supplies"] }) },
    { model: scripted([["check_conflicts", { names: ["Westbay Supplies"] }], ["get_available_slots"], ["book_consultation", { slot_id: "x" }]]) }
  );
  assert.equal(r.booking, null);
  assert.equal(r.outcome, "escalated");
});

// A fake model that plays a fixed list of tool calls. "FIRST" books the first free slot.
function scripted(calls) {
  let i = 0;
  let firstSlot = null;
  return async ({ messages }) => {
    const last = messages[messages.length - 1];
    if (Array.isArray(last.content)) {
      const res = JSON.parse(last.content[0].content);
      if (res.slots?.length) firstSlot = res.slots[0].slot_id;
    }
    const next = calls[i++];
    if (!next) return { content: [{ type: "text", text: "Done." }], stop_reason: "end_turn" };
    const input = next[1]?.slot_id === "FIRST" ? { slot_id: firstSlot } : next[1] || {};
    return { content: [{ type: "tool_use", id: `t${i}`, name: next[0], input }], stop_reason: "tool_use" };
  };
}
