// CRM links (Clio Grow, HubSpot): what a lead carries, what it never carries, and how the
// document chasing agent moves the deal along. Runs offline with no API key: `npm test`.

import { test } from "node:test";
import assert from "node:assert/strict";

delete process.env.ANTHROPIC_API_KEY;
delete process.env.SHEET_WEBHOOK_URL;
delete process.env.INTEGRATIONS_LIVE;

const { syncToFirmSystems, crmDocumentUpdate, CRM_STAGES, connectorList } = await import("../lib/integrations.js");
const { defaultSettings } = await import("../lib/settings.js");
const { default: triage } = await import("../api/triage.js");
const { default: documents } = await import("../api/documents.js");

const settings = defaultSettings();
const contact = { name: "Kieran Ashby", email: "kieran@example.com", phone: "07700 900103" };
const summary = {
  practice_area: "family", urgency: "standard", headline: "Separation: finances and child arrangements",
  other_parties: ["Mark Ashby"], key_dates: [], risk_flags: ["Mentions controlling behaviour"], recommended_next_step: "Initial call",
};
const enquiry = "We have agreed to separate. He checks my phone.";
const booking = { booking_id: "BK-TEST1", slot_id: "2027-01-05T11:00", label: "Tue 5 Jan, 11:00" };
const run = (agent, crm = "hubspot", source = { channel: "web", after_hours: false }) =>
  syncToFirmSystems({ integrations: { crm }, settings, contact, enquiry, summary, agent, source });

test("both CRMs are offered, neither live from a browser", () => {
  const crms = connectorList().filter((c) => c.kind === "crm").map((c) => [c.id, c.live]);
  assert.deepEqual(crms, [["clio_grow", false], ["hubspot", false]]);
});

test("HubSpot: contact upserted on email, deal at the right stage, note on the deal", async () => {
  const [x] = await run({ outcome: "booked", booking });
  assert.equal(x.kind, "crm");
  assert.equal(x.status, "simulated");
  assert.equal(x.requests.length, 3);
  assert.ok(x.requests.every((r) => r.url.startsWith("https://api.hubapi.com/crm/v3/objects/")));
  assert.match(x.requests[0].url, /contacts\/batch\/upsert$/);
  assert.equal(x.requests[0].body.inputs[0].idProperty, "email");
  const deal = x.requests[1].body;
  assert.equal(deal.properties.dealstage, CRM_STAGES.consultation_booked.id);
  assert.equal(deal.associations[0].to.id, x.requests[0].reply.results[0].id);
  assert.equal(x.requests[2].body.associations[0].to.id, x.requests[1].reply.id);
});

test("awaiting call back goes in as a new enquiry, with its source", async () => {
  const [x] = await run({ outcome: "awaiting_callback", booking: null }, "hubspot", { channel: "sms", after_hours: true });
  assert.equal(x.requests[1].body.properties.dealstage, CRM_STAGES.new_enquiry.id);
  assert.equal(x.requests[1].body.properties.tenet_source, "Missed call, then text-back (out of hours)");
});

test("a lead with no email is created, not upserted", async () => {
  const out = await syncToFirmSystems({ integrations: { crm: "hubspot" }, settings, contact: { name: "Sam", phone: "07700 900111" }, enquiry, summary, agent: { outcome: "awaiting_callback", booking: null }, source: { channel: "sms" } });
  assert.match(out[0].requests[0].url, /\/contacts$/);
});

test("Clio Grow: one lead in the EU lead inbox, token never in what's shown", async () => {
  process.env.CLIO_GROW_INBOX_TOKEN = "real-secret-token";
  try {
    const [x] = await run({ outcome: "booked", booking }, "clio_grow");
    assert.equal(x.status, "simulated");
    assert.equal(x.requests.length, 1);
    const r = x.requests[0];
    assert.equal(r.url, "https://eu.grow.clio.com/inbox_leads");
    for (const k of ["from_first", "from_last", "from_message", "referring_url", "from_source"]) assert.ok(r.body.inbox_lead[k], k);
    assert.ok(!JSON.stringify(x).includes("real-secret-token"));
  } finally {
    delete process.env.CLIO_GROW_INBOX_TOKEN;
  }
});

test("the CRM never gets the client's words, the other parties or risk flags", async () => {
  for (const crm of ["hubspot", "clio_grow"]) {
    const s = JSON.stringify(await run({ outcome: "booked", booking }, crm));
    assert.ok(!s.includes("checks my phone"), crm);
    assert.ok(!s.includes("Mark Ashby"), crm);
    assert.ok(!s.includes("controlling"), crm);
  }
});

test("escalated and referred enquiries are not sent to the CRM", async () => {
  for (const outcome of ["escalated", "referred"]) {
    const [x] = await run({ outcome, booking: null });
    assert.equal(x.status, "skipped");
    assert.ok(!x.requests);
  }
});

test("document progress moves the HubSpot deal, found through the client's email", async () => {
  const file = { client: { name: contact.name, email: contact.email }, status: "complete", opened: "2027-01-04" };
  const x = await crmDocumentUpdate({ integrations: { crm: "hubspot" }, file, from: "collecting" });
  assert.equal(x.status, "simulated");
  assert.match(x.requests[0].url, /contacts\/kieran%40example\.com\?idProperty=email&associations=deals$/);
  assert.equal(x.requests[1].method, "PATCH");
  assert.equal(x.requests[1].body.properties.dealstage, CRM_STAGES.documents_complete.id);
  // Same deal the intake created for this client.
  const [intake] = await run({ outcome: "booked", booking });
  assert.equal(x.requests[1].url.split("/").at(-1), intake.requests[1].reply.id);
});

test("no CRM call when the stage doesn't change, and Clio Grow is told nothing after opening", async () => {
  const file = (status) => ({ client: { email: contact.email }, status, opened: "2027-01-04" });
  assert.equal(await crmDocumentUpdate({ integrations: { crm: "hubspot" }, file: file("collecting"), from: "collecting" }), null);
  assert.equal(await crmDocumentUpdate({ integrations: { crm: "hubspot" }, file: file("collecting"), from: "paused" }), null);
  assert.equal(await crmDocumentUpdate({ integrations: { crm: "hubspot" }, file: file("with_fee_earner"), from: "stalled" }), null);
  assert.equal(await crmDocumentUpdate({ integrations: {}, file: file("complete"), from: "collecting" }), null);
  assert.equal((await crmDocumentUpdate({ integrations: { crm: "clio_grow" }, file: file("collecting"), from: null })).status, "skipped");
  assert.equal(await crmDocumentUpdate({ integrations: { crm: "clio_grow" }, file: file("complete"), from: "collecting" }), null);
});

test("end to end: a submitted enquiry reaches the CRM, and the Documents tab notes the deal moving", async () => {
  const res = await call(triage, { action: "simulate", enquiry: "My husband and I have agreed to separate. We own a house and have two children and want to sort out finances.",
    contact, integrations: { diary: "outlook", case: "clio", crm: "hubspot" } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.agent.sync.map((x) => x.kind), ["diary", "case", "crm"]);
  const opened = await call(documents, { action: "open", id: "D-1", contact: { name: contact.name, email: contact.email }, area: "family", integrations: { crm: "hubspot" } });
  assert.equal(opened.status, 200);
  const ev = opened.body.file.events.find((e) => e.type === "crm");
  assert.match(ev.text, /HubSpot: Deal moved to "Instructed: collecting documents" \(demo\)/);
});

function call(handler, body) {
  return new Promise((resolve) => {
    const res = { statusCode: 0, headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(s) { resolve({ status: this.statusCode, body: JSON.parse(s) }); } };
    handler({ method: "POST", body, headers: {}, socket: {} }, res);
  });
}
