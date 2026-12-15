// The follow-up agent: speed to lead, post-consultation follow-up, gone cold, the report,
// and the guardrails. Runs offline with no API key: `npm test`.

import { test } from "node:test";
import assert from "node:assert/strict";

delete process.env.ANTHROPIC_API_KEY;
delete process.env.INTEGRATIONS_LIVE;

const F = await import("../lib/followup.js");
const { defaultSettings } = await import("../lib/settings.js");
const { default: handler } = await import("../api/pipeline.js");
const S = defaultSettings();

// Mon 11 Jan 2027 is a normal working week.
const contact = { name: "Nia Powell", email: "nia@example.com", phone: "07700 900201" };
const lead = (extra = {}) => F.newLead({ id: "L-1", contact, area: "conveyancing", headline: "Buying first home in Bridgend", source: "web", received: "2027-01-11T09:00", ...extra });
// Every run of the agent from one moment to another, as the demo clock does it.
function runTo(l, from, to) {
  const emails = [];
  for (let t = F.nextRun(from); t <= to; t = F.nextRun(t)) emails.push(...F.run(l, t, S).emails);
  return emails;
}
const NO_LINKS = /https?:|www\.|@(?!example\.com)|£/i;

test("working minutes only count office hours on working days", () => {
  assert.equal(F.workingMinutes("2027-01-11T09:00", "2027-01-11T11:00"), 120);
  assert.equal(F.workingMinutes("2027-01-08T16:30", "2027-01-11T10:00"), 120); // Fri 4:30pm to Mon 10am
  assert.equal(F.workingMinutes("2027-01-10T21:00", "2027-01-11T09:00"), 0);  // Sunday night enquiry
});

test("speed to lead: fee earner nudged at 2 working hours, supervisor at 4, then quiet", () => {
  const l = lead();
  const emails = runTo(l, "2027-01-11T09:00", "2027-01-12T17:00");
  assert.equal(emails.length, 2);
  assert.equal(emails[0].kind, "staff");
  assert.match(emails[0].subject, /Call back waiting/);
  assert.equal(emails[1].to, S.supervisor.email);
  assert.equal(l.nudges, 2);
});

test("a prompt call back means no nudge", () => {
  const l = lead();
  F.staffAction(l, { op: "called", consult_date: "2027-01-13", now: "2027-01-11T10:30" }, S);
  assert.equal(l.stage, "booked");
  assert.equal(runTo(l, "2027-01-11T10:30", "2027-01-13T17:00").length, 0);
});

test("after the consultation the fee earner is asked, then reminded once; the client hears nothing", () => {
  const l = lead({ booking_date: "2027-01-12" });
  const emails = runTo(l, "2027-01-11T09:00", "2027-01-29T17:00");
  assert.equal(l.stage, "deciding");
  assert.deepEqual(emails.map((e) => e.kind), ["staff", "staff"]);
  assert.match(emails[0].subject, /How did it go/);
});

test("thinking about it: two check-ins, then gone cold and the fee earner is told", () => {
  const l = lead({ booking_date: "2027-01-12" });
  runTo(l, "2027-01-11T09:00", "2027-01-13T09:00");
  F.staffAction(l, { op: "thinking", now: "2027-01-13T10:00" }, S);
  const emails = runTo(l, "2027-01-13T10:00", "2027-02-05T17:00");
  const client = emails.filter((e) => e.kind === "client");
  assert.equal(client.length, 2);
  assert.equal(l.stage, "lost");
  assert.equal(l.lost_reason, "no_response");
  assert.match(emails.at(-1).subject, /Gone cold/);
  for (const e of client) {
    assert.doesNotMatch(e.text.replace(contact.email, ""), NO_LINKS);
    assert.match(e.text, /not legal advice/);
  }
});

test("a client who replies after a check-in counts as won back", () => {
  const l = lead({ booking_date: "2027-01-12" });
  runTo(l, "2027-01-11T09:00", "2027-01-13T09:00");
  F.staffAction(l, { op: "thinking", now: "2027-01-13T10:00" }, S);
  runTo(l, "2027-01-13T10:00", "2027-01-15T17:00");
  assert.equal(l.checkins, 1);
  F.staffAction(l, { op: "client_instructed", now: "2027-01-18T10:00" }, S);
  assert.equal(l.stage, "instructed");
  assert.equal(l.won_back, true);
  assert.equal(runTo(l, "2027-01-18T10:00", "2027-02-10T17:00").length, 0); // follow-up stopped
});

test("no emails at weekends, on bank holidays or outside office hours", () => {
  const l = lead({ received: "2026-12-24T16:00" });
  const emails = runTo(l, "2026-12-24T16:00", "2026-12-28T17:00"); // Christmas, weekend, Boxing Day bank holiday Monday
  assert.equal(emails.length, 0);
  assert.equal(F.run(l, "2027-01-04T19:00", S).emails.length, 0);
});

test("only a person can record an outcome, once", () => {
  const l = lead({ booking_date: "2027-01-12" });
  F.staffAction(l, { op: "lost", reason: "price", now: "2027-01-12T15:00" }, S);
  assert.equal(l.stage, "lost");
  assert.ok(F.staffAction(l, { op: "instructed", now: "2027-01-12T16:00" }, S).error);
  assert.equal(l.lost_reason, "price");
});

test("the report counts value won, lost and won back, by source", () => {
  const a = lead({ id: "A", booking_date: "2027-01-12" });
  F.staffAction(a, { op: "instructed", now: "2027-01-12T15:00" }, S);
  const b = lead({ id: "B", area: "family", source: "sms", after_hours: true, booking_date: "2027-01-12" });
  F.staffAction(b, { op: "lost", reason: "went_elsewhere", now: "2027-01-12T15:00" }, S);
  const c = lead({ id: "C", area: "wills_probate", booking_date: "2027-01-12" });
  runTo(c, "2027-01-11T09:00", "2027-01-13T09:00");
  F.staffAction(c, { op: "thinking", now: "2027-01-13T10:00" }, S);
  runTo(c, "2027-01-13T10:00", "2027-01-15T17:00");
  F.staffAction(c, { op: "client_instructed", now: "2027-01-18T10:00" }, S);
  const r = F.report([a, b, c], S);
  assert.equal(r.instructed, 2);
  assert.equal(r.lost, 1);
  assert.equal(r.conversion, 67);
  assert.equal(r.value_won, 1500 + 1650);
  assert.equal(r.value_lost, 2500);
  assert.equal(r.won_back, 1);
  assert.equal(r.value_won_back, 1650);
  assert.equal(r.by_source["Missed call, then text-back (out of hours)"].enquiries, 1);
  assert.deepEqual(r.lost_reasons, [{ reason: "Went to another firm", n: 1 }]);
});

test("the browser can't smuggle in a stage or fields", () => {
  const l = F.cleanLead({ received: "2027-01-11T09:00", stage: "paid", won_back: "yes", nudges: 99, evil: 1 });
  assert.equal(l.stage, "awaiting_callback");
  assert.equal(l.nudges, 2);
  assert.ok(!("evil" in l));
  assert.equal(F.cleanLead({ stage: "booked" }), null);
});

test("API: a lead's stage change moves the HubSpot deal and is noted on the lead", async () => {
  const added = await call({ action: "add", lead: { id: "L-9", contact, area: "conveyancing", received: "2027-01-11T09:00", booking_date: "2027-01-12" } });
  assert.equal(added.status, 200);
  const r = await call({ action: "staff", lead: added.body.lead, op: "lost", reason: "price", now: "2027-01-12T15:00", integrations: { crm: "hubspot" } });
  assert.equal(r.status, 200);
  assert.match(r.body.lead.events.at(-1).text, /HubSpot: Deal moved to "Not instructed" \(demo\)/);
  const none = await call({ action: "staff", lead: added.body.lead, op: "instructed", now: "2027-01-12T15:00", integrations: { crm: "clio_grow" } });
  assert.ok(!none.body.lead.events.some((e) => e.type === "crm"));
});

function call(body) {
  return new Promise((resolve) => {
    const res = { statusCode: 0, headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(s) { resolve({ status: this.statusCode, body: JSON.parse(s) }); } };
    handler({ method: "POST", body, headers: {}, socket: {} }, res);
  });
}
