// Diary and case system links: what gets copied where, and what never does.
// Runs offline with no API key: `npm test`.

import { test } from "node:test";
import assert from "node:assert/strict";

delete process.env.ANTHROPIC_API_KEY;
delete process.env.SHEET_WEBHOOK_URL;
delete process.env.INTEGRATIONS_LIVE;

const { cleanIntegrations, syncToFirmSystems, importBusyTimes, connectorList, noteText } = await import("../lib/integrations.js");
const { defaultSettings } = await import("../lib/settings.js");
const { diaryWindow } = await import("../lib/calendar.js");
const { default: handler } = await import("../api/triage.js");

const settings = defaultSettings();
const contact = { name: "Kieran Ashby", email: "kieran@example.com", phone: "07700 900103" };
const summary = {
  practice_area: "family", urgency: "standard", headline: "Separation: finances and child arrangements",
  other_parties: ["Mark Ashby"], key_dates: [], risk_flags: [], recommended_next_step: "Initial call",
};
const booking = { booking_id: "BK-TEST1", slot_id: "2027-01-05T11:00", label: "Tue 5 Jan, 11:00" };
const run = (agent, integrations = { diary: "outlook", case: "clio" }) =>
  syncToFirmSystems({ integrations, settings, contact, enquiry: "We have agreed to separate.", summary, agent });

test("only known connectors of the right kind are accepted from the browser", () => {
  assert.deepEqual(cleanIntegrations({ diary: "clio", case: "outlook", crm: "leap" }), { diary: null, case: null, crm: null });
  assert.deepEqual(cleanIntegrations({ diary: "google", case: "leap", crm: "hubspot", live: true, token: "x" }), { diary: "google", case: "leap", crm: "hubspot" });
  assert.deepEqual(cleanIntegrations(undefined), { diary: null, case: null, crm: null });
});

test("nothing connected means nothing synced", async () => {
  assert.deepEqual(await run({ outcome: "booked", booking }, {}), []);
});

test("a booking goes to the diary and the case system, simulated in the demo", async () => {
  const out = await run({ outcome: "booked", booking });
  const diary = out.find((x) => x.kind === "diary");
  const cms = out.find((x) => x.kind === "case");
  assert.equal(diary.status, "simulated");
  assert.equal(cms.status, "simulated");
  const ev = diary.requests[0];
  assert.match(ev.url, /^https:\/\/graph\.microsoft\.com\/v1\.0\/users\/.+\/events$/);
  assert.equal(ev.body.start.dateTime, "2027-01-05T11:00:00");
  assert.equal(ev.body.end.dateTime, "2027-01-05T11:45:00");
  assert.equal(cms.requests.length, 3);
  assert.ok(cms.requests.every((r) => r.url.startsWith("https://eu.app.clio.com/api/v4/")));
  assert.equal(cms.requests[1].body.data.status, "Pending");
});

test("the diary event never carries the fee-earner note or the client's words", async () => {
  const out = await run({ outcome: "booked", booking });
  const ev = JSON.stringify(out.find((x) => x.kind === "diary").requests[0].body);
  assert.ok(!ev.includes("agreed to separate"));
  assert.ok(!ev.includes("Mark Ashby"));
  assert.ok(!ev.includes("kieran@example.com"));
  const note = out.find((x) => x.kind === "case").requests[2].body.data.detail;
  assert.ok(note.includes("agreed to separate"));
});

test("escalated enquiries are never copied anywhere", async () => {
  const out = await run({ outcome: "escalated", booking: null, escalated: { to: "PM" } });
  assert.equal(out.length, 2);
  assert.ok(out.every((x) => x.status === "skipped" && !x.requests));
});

test("referred enquiries are not copied (data minimisation)", async () => {
  const out = await run({ outcome: "referred", booking: null });
  assert.ok(out.every((x) => x.status === "skipped" && !x.requests));
});

test("awaiting callback: matter filed, no diary event", async () => {
  const out = await run({ outcome: "awaiting_callback", booking: null }, { diary: "google", case: "leap" });
  assert.equal(out.find((x) => x.kind === "diary").status, "skipped");
  const cms = out.find((x) => x.kind === "case");
  assert.equal(cms.status, "simulated");
  assert.match(cms.requests[2].body.text, /call the client back/);
});

test("a browser can't switch on live sending", async () => {
  process.env.CLIO_TOKEN = "secret";
  try {
    assert.ok(connectorList().every((c) => !c.live && !("tokenEnv" in c)));
    const out = await run({ outcome: "booked", booking });
    assert.ok(out.every((x) => x.status === "simulated"));
  } finally {
    delete process.env.CLIO_TOKEN;
  }
});

test("a connected diary brings in busy times inside the booking window", () => {
  const w = diaryWindow();
  const busy = importBusyTimes("outlook", w);
  assert.ok(busy.length >= 5);
  const days = new Set(w.days.map((d) => d.date));
  assert.ok(busy.every((b) => b.kind === "busy" && b.source === "outlook" && days.has(b.slot_id.slice(0, 10))));
  assert.deepEqual(importBusyTimes("clio", w), []);
});

test("the full submit flow attaches sync results, and imported busy times are booked around", async () => {
  const busy = importBusyTimes("google", diaryWindow()).filter((b) => b.area === "family");
  const res = await call({ action: "simulate", enquiry: "My husband and I have agreed to separate. We own a house and have two children and want to sort out finances.",
    contact, diary: busy, integrations: { diary: "google", case: "clio" } });
  assert.equal(res.status, 200);
  const { agent } = res.body;
  assert.equal(agent.outcome, "booked");
  assert.ok(!busy.some((b) => b.slot_id === agent.booking.slot_id));
  assert.deepEqual(agent.sync.map((x) => [x.connector, x.status]), [["google", "simulated"], ["clio", "simulated"]]);
});

test("the note says when the conflict check must be re-run", () => {
  const t = noteText({ summary: { ...summary, other_parties: [] }, contact, enquiry: "x", agent: { booking: null }, ref: "R1" });
  assert.match(t, /Re-run the conflict check/);
});

async function call(body) {
  return new Promise((resolve) => {
    const res = { statusCode: 0, headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(s) { resolve({ status: this.statusCode, body: JSON.parse(s) }); } };
    handler({ method: "POST", body, headers: {}, socket: {} }, res);
  });
}
