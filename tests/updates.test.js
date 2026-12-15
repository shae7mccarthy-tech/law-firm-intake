// Progress-update agent and complaints desk tests. Offline, no API key: `npm test`.
// Each test checks a rule the agents must keep whatever happens.

import { test } from "node:test";
import assert from "node:assert/strict";

delete process.env.ANTHROPIC_API_KEY;

const { defaultSettings } = await import("../lib/settings.js");
const U = await import("../lib/updates.js");
const C = await import("../lib/complaints.js");
const { addDays, isWorkingDay } = await import("../lib/documents.js");
const { openUpdateFile, runUpdateDay, updateStaffAction, applyUpdateReply, cleanUpdateFile, mockClassifyUpdate, classifyUpdateReply, FOOTER, WAITING } = U;

const S = defaultSettings();
const contact = { name: "Hannah Price", email: "hannah.price@example.com" };
const START = "2026-12-15"; // a Tuesday
const open = (area = "conveyancing") => openUpdateFile({ id: "U-1", matter_id: "M-0001", contact, area, date: START }, S);
const copy = (f) => cleanUpdateFile(JSON.parse(JSON.stringify(f)));

function runTo(file, from, to) {
  const emails = [];
  let f = file;
  for (let d = addDays(from, 1); d <= to; d = addDays(d, 1)) {
    const r = runUpdateDay(copy(f), d, S);
    f = r.file;
    emails.push(...r.emails.map((e) => ({ ...e, date: d })));
  }
  return { file: f, emails };
}
const NO_LINKS = /https?:|www\.|@[a-z0-9-]+\.[a-z]/i;

test("opening a file sends one 'file opened' update with the footer and no links", () => {
  const { file, emails } = open();
  assert.equal(emails.length, 1);
  assert.match(emails[0].text, /opened your file/);
  assert.ok(emails[0].text.endsWith(FOOTER));
  assert.doesNotMatch(emails[0].text, NO_LINKS);
  assert.equal(file.done.length, 1);
  assert.equal(runUpdateDay(file, START, S).emails.length, 0, "running the same day twice does nothing");
});

test("only conveyancing and probate are supported", () => {
  const r = openUpdateFile({ id: "U-2", contact, area: "family", date: START }, S);
  assert.ok(r.error);
});

test("no news for five working days still produces exactly one weekly update, never at weekends or on bank holidays", () => {
  const { file } = open();
  const { emails } = runTo(file, START, addDays(START, 42));
  assert.ok(emails.length >= 5 && emails.length <= 7, `got ${emails.length}`);
  for (const e of emails) {
    assert.ok(isWorkingDay(e.date), `${e.date} is not a working day`);
    assert.equal(e.subject, "Your weekly update");
  }
  // Gaps between updates are a working week.
  const dates = emails.map((e) => e.date);
  assert.equal(new Set(dates).size, dates.length, "never two in a day");
});

test("a ticked milestone is told to the client next working morning, once, and can be undone before then", () => {
  let { file } = open();
  file = runUpdateDay(copy(file), "2026-12-16", S).file; // the morning run, before the tick
  file = updateStaffAction(copy(file), { op: "stage", stage: "searches_ordered", date: "2026-12-16" }, S).file;
  assert.equal(runUpdateDay(copy(file), "2026-12-16", S).emails.length, 0, "not the same day");
  const undone = updateStaffAction(copy(file), { op: "undo", stage: "searches_ordered", date: "2026-12-16" }, S).file;
  assert.equal(undone.done.length, 1);
  const r = runUpdateDay(copy(file), "2026-12-17", S);
  assert.equal(r.emails.length, 1);
  assert.match(r.emails[0].text, /ordered the local authority/);
  assert.match(r.emails[0].text, /What happens next/);
  assert.equal(runUpdateDay(copy(r.file), "2026-12-18", S).emails.length, 0);
});

test("the weekly update says what we're waiting for and when we chased, from the fixed list only", () => {
  let { file } = open();
  file = updateStaffAction(copy(file), { op: "waiting", waiting_on: "council", date: START }, S).file;
  file = updateStaffAction(copy(file), { op: "chased", date: START }, S).file;
  const bogus = updateStaffAction(copy(file), { op: "waiting", waiting_on: "<script>", date: START }, S).file;
  assert.equal(bogus.waiting_on, null, "unknown waiting-on is refused");
  const { emails } = runTo(file, START, addDays(START, 9));
  assert.equal(emails.length, 1);
  assert.match(emails[0].text, new RegExp(WAITING.conveyancing.council));
  assert.match(emails[0].text, /last chased this on Tuesday 15 December/);
});

test("ticking the stage that resolves the wait clears it", () => {
  let { file } = open();
  file = updateStaffAction(copy(file), { op: "waiting", waiting_on: "lender", date: START }, S).file;
  file = updateStaffAction(copy(file), { op: "stage", stage: "mortgage_offer", date: START }, S).file;
  assert.equal(file.waiting_on, null);
});

test("the final stage sends a completion email and stops updates", () => {
  let { file } = open("wills_probate");
  file = updateStaffAction(copy(file), { op: "stage", stage: "distributed", date: START }, S).file;
  const r = runUpdateDay(copy(file), "2026-12-16", S);
  assert.equal(r.file.status, "complete");
  assert.match(r.emails[0].text, /paid out to the beneficiaries/);
  assert.equal(runTo(r.file, "2026-12-16", "2027-02-01").emails.length, 0);
});

test("'any news?' is answered straight back once a day; a second ask goes to a person", () => {
  const { file } = open();
  const r1 = applyUpdateReply(copy(file), { text: "Hi, any news?", date: "2026-12-16", classification: { ...mockClassifyUpdate("Hi, any news?"), by: "rules" } }, S);
  assert.equal(r1.emails.length, 1);
  assert.equal(r1.emails[0].kind, "client");
  assert.equal(r1.emails[0].subject, "Where your matter is up to");
  assert.equal(r1.file.stats.answered, 1);
  const r2 = applyUpdateReply(copy(r1.file), { text: "any update?", date: "2026-12-16", classification: { intent: "status_request", by: "rules" } }, S);
  assert.ok(r2.emails.some((e) => e.kind === "staff"));
});

test("questions go to the fee earner and the client is told; thanks does nothing", () => {
  const { file } = open();
  const q = applyUpdateReply(copy(file), { text: "Can we move completion to March?", date: "2026-12-16", classification: mockClassifyUpdate("Can we move completion to March?") }, S);
  assert.deepEqual(q.emails.map((e) => e.kind).sort(), ["client", "staff"]);
  const t = applyUpdateReply(copy(file), { text: "Thanks!", date: "2026-12-16", classification: mockClassifyUpdate("Thanks!") }, S);
  assert.equal(t.emails.length, 0);
});

test("the demo rules lean towards complaint and towards a person", () => {
  assert.equal(mockClassifyUpdate("Any news? Frankly this is not good enough, nobody calls me back").intent, "complaint");
  assert.equal(mockClassifyUpdate("The buyer has pulled out, what now").intent, "other");
  assert.equal(mockClassifyUpdate("any news").intent, "status_request");
  assert.equal(mockClassifyUpdate("asdf").intent, "other");
});

test("without an API key, replies are read by the rules, never guessed by a model", async () => {
  const c = await classifyUpdateReply("any news?");
  assert.equal(c.by, "rules");
});

test("a complaint in a reply is handed to the complaints desk, with no automated reply on the substance", () => {
  const { file } = open();
  const r = applyUpdateReply(copy(file), { text: "I want to complain, this is taking forever", date: "2026-12-16", classification: mockClassifyUpdate("I want to complain") }, S);
  assert.ok(r.complaint);
  assert.equal(r.emails.length, 0, "the update agent itself sends nothing; the desk acknowledges");
});

test("complaints: same-day acknowledgement with LeO details and the 8-week date; handler alerted", () => {
  const { complaint, emails } = C.openComplaint({ id: "C-1", file_id: "U-1", matter_id: "M-1", client: contact, area: "conveyancing", date: START, source: "test", words: "I want to complain", summary: "Unhappy" }, S);
  assert.equal(complaint.due, addDays(START, 56));
  const ack = emails.find((e) => e.kind === "client");
  const staff = emails.find((e) => e.kind === "staff");
  assert.match(ack.text, /0300 555 0333/);
  assert.match(ack.text, /Tuesday 9 February/);
  assert.match(staff.text, /six months/);
  assert.match(staff.text, /I want to complain/);
});

test("complaints: reminders at weeks 2, 4, 6 and 7 on working days, overdue alert once, nothing after a response", () => {
  let { complaint } = C.openComplaint({ id: "C-1", client: contact, area: "conveyancing", date: START, words: "x" }, S);
  const sent = [];
  for (let d = addDays(START, 1); d <= addDays(START, 70); d = addDays(d, 1)) {
    const r = C.runComplaintDay(C.cleanComplaint(JSON.parse(JSON.stringify(complaint))), d, S);
    complaint = r.complaint;
    for (const e of r.emails) { sent.push({ d, s: e.subject }); assert.equal(e.kind, "staff", "the desk never chases the client"); }
  }
  assert.equal(sent.filter((x) => /reminder/.test(x.s)).length, 4);
  assert.equal(sent.filter((x) => /OVERDUE/.test(x.s)).length, 1);
  for (const x of sent.filter((y) => /reminder/.test(y.s))) assert.ok(isWorkingDay(x.d));
  // A recorded response stops everything.
  let c2 = C.openComplaint({ id: "C-2", client: contact, date: START, words: "x" }, S).complaint;
  c2 = C.recordResponse(c2, { date: addDays(START, 20) }, S).complaint;
  assert.equal(c2.status, "responded");
  assert.equal(C.runComplaintDay(c2, addDays(START, 60), S).emails.length, 0);
});

test("complaints: the browser can't shorten the deadline", () => {
  const c = C.cleanComplaint({ id: "C-1", received: START, due: START, client: contact });
  assert.equal(c.due, addDays(START, 56));
});
