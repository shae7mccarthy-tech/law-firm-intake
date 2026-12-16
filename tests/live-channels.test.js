// Live channels: the embedded form in live mode, the enquiries inbox, and real outbound email.
// Offline: email providers are stubbed, and with no API key the rule-based stand-in triages.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

delete process.env.ANTHROPIC_API_KEY;
delete process.env.SHEET_WEBHOOK_URL;
delete process.env.POSTMARK_SERVER_TOKEN;

const inbound = await import("../lib/inbound.js");
const { sendEmail } = await import("../lib/notify.js");
const { createHandler } = await import("../api/inbound-email.js");
const { default: triage } = await import("../api/triage.js");
const { cleanSettings } = await import("../lib/settings.js");
const { settings } = cleanSettings(undefined);

// ---------- helpers ----------
let sent = [];
const realFetch = globalThis.fetch;
function stubEmail() {
  sent = [];
  globalThis.fetch = async (url, opts) => {
    if (String(url).startsWith("https://api.resend.com/emails")) {
      sent.push(JSON.parse(opts.body));
      return { ok: true, status: 200, json: async () => ({ id: "re_1" }) };
    }
    return realFetch(url, opts);
  };
}
function env(vars) {
  for (const k of ["LIVE_MODE", "EMAIL_REDIRECT_TO", "EMAIL_GO_LIVE", "EMAIL_REPLY_TO", "INBOUND_SECRET", "RESEND_WEBHOOK_SECRET", "LIVE_BOOKING", "INTAKE_NOTIFY_TO"]) delete process.env[k];
  Object.assign(process.env, { RESEND_API_KEY: "re_test", EMAIL_FROM: "Harbour & Co <enquiries@harbourandco.co.uk>" }, vars);
}
function call(handler, { body, url = "/api/x", headers = {} }) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      end(data) { resolve({ status: this.statusCode, body: JSON.parse(data) }); },
    };
    handler({ method: "POST", url, headers, body: typeof body === "string" ? body : JSON.stringify(body) }, res);
  });
}
const postmark = (over = {}) => ({
  FromName: "Sam Jones", FromFull: { Email: "Sam.Jones@example.com", Name: "Sam Jones" }, From: "sam.jones@example.com",
  To: "enquiries@harbourandco.co.uk", Subject: "Unfair dismissal",
  TextBody: "I was dismissed last Thursday after five years, two weeks after I raised a grievance about my manager. My number is 07700 900123.\n\nSent from my iPhone",
  MessageID: "pm-1", Headers: [{ Name: "Message-ID", Value: "<abc-1@example.com>" }], ...over,
});
beforeEach(() => stubEmail());

// ---------- parsing and filtering ----------
test("inbound: a Postmark email becomes one enquiry with the sender's details", () => {
  const msg = inbound.normaliseInbound(postmark());
  assert.equal(msg.from, "sam.jones@example.com");
  assert.equal(msg.message_id, "<abc-1@example.com>");
  assert.equal(inbound.skipReason(msg, { settings }), null);
  const enquiry = inbound.enquiryFromEmail(msg);
  assert.match(enquiry, /^Unfair dismissal\n\nI was dismissed/);
  assert.doesNotMatch(enquiry, /iPhone/);
  assert.deepEqual(inbound.contactFromEmail(msg), { name: "Sam Jones", email: "sam.jones@example.com", phone: "07700 900123" });
});

test("inbound: quoted earlier messages and signatures are dropped, and a generic subject isn't repeated", () => {
  const text = "Hi, my landlord is keeping my whole deposit and won't say why.\n\nOn Mon, 14 Dec 2026 at 10:00, Someone <a@b.com> wrote:\n> old stuff\n> more";
  const msg = inbound.normaliseInbound({ from: "x@example.com", subject: "Enquiry", text });
  assert.equal(inbound.enquiryFromEmail(msg), "Hi, my landlord is keeping my whole deposit and won't say why.");
  assert.equal(inbound.cleanBody("Line one is long enough here\n-- \nJo Bloggs\nAcme"), "Line one is long enough here");
});

test("inbound: automatic mail, the firm's own mail and replies are left for staff", () => {
  const base = inbound.normaliseInbound(postmark());
  const skip = (over) => inbound.skipReason({ ...base, ...over, headers: { ...base.headers, ...(over.headers || {}) } }, { settings });
  assert.match(skip({ headers: { "auto-submitted": "auto-replied" } }), /automatic reply/);
  assert.match(skip({ subject: "Automatic reply: Unfair dismissal" }), /automatic reply/);
  assert.match(skip({ headers: { "precedence": "bulk" } }), /bulk/);
  assert.match(skip({ headers: { "list-unsubscribe": "<mailto:x>" } }), /mailing list/);
  assert.match(skip({ from: "no-reply@courts.example.com" }), /automatic sender/);
  assert.match(skip({ from: "mailer-daemon@example.com" }), /automatic sender/);
  assert.match(skip({ from: "forwarding-noreply@google.com" }), /automatic sender/);
  assert.match(skip({ subject: "RE: Unfair dismissal" }), /existing conversation/);
  assert.match(skip({ in_reply_to: "<our-ack@harbourandco.co.uk>" }), /existing conversation/);
  assert.match(skip({ text: "hi" }), /no message text/);
  process.env.EMAIL_FROM = "Harbour & Co <enquiries@harbourandco.co.uk>";
  assert.match(skip({ from: "helen@harbourandco.co.uk" }), /firm itself/);
  assert.match(inbound.skipReason(base, { settings, seen: new Set(["<abc-1@example.com>"]) }), /duplicate/);
  assert.match(inbound.skipReason(base, { settings, senderCount: 5 }), /too many/);
});

test("inbound: Svix signatures (Resend) and shared tokens are checked", () => {
  const secret = `whsec_${Buffer.from("supersecretkey").toString("base64")}`;
  const now = Date.now();
  const ts = String(Math.floor(now / 1000));
  const body = '{"type":"email.received"}';
  const sig = crypto.createHmac("sha256", Buffer.from("supersecretkey")).update(`msg_1.${ts}.${body}`).digest("base64");
  assert.equal(inbound.verifySvix({ secret, id: "msg_1", timestamp: ts, signature: `v1,bad v1,${sig}`, body, now }), true);
  assert.equal(inbound.verifySvix({ secret, id: "msg_1", timestamp: ts, signature: `v1,${sig}`, body: body + " ", now }), false);
  assert.equal(inbound.verifySvix({ secret, id: "msg_1", timestamp: ts, signature: `v1,${sig}`, body, now: now + 600_000 }), false, "old signatures are refused");
  assert.equal(inbound.verifyToken({ url: "/api/inbound-email?token=abc123", secret: "abc123" }), true);
  assert.equal(inbound.verifyToken({ url: "/api/inbound-email?token=nope", secret: "abc123" }), false);
  const basic = `Basic ${Buffer.from("postmark:abc123").toString("base64")}`;
  assert.equal(inbound.verifyToken({ authorization: basic, secret: "abc123" }), true);
  assert.equal(inbound.verifyToken({ url: "/?token=", secret: "" }), false);
});

// ---------- the inbox webhook end to end ----------
test("inbox webhook: refuses requests without the secret", async () => {
  env({ INBOUND_SECRET: "s3cret", EMAIL_REDIRECT_TO: "pilot@tenet.example.com" });
  const h = createHandler({ mem: inbound.createMemory() });
  assert.equal((await call(h, { body: postmark(), url: "/api/inbound-email" })).status, 401);
  assert.equal((await call(h, { body: postmark(), url: "/api/inbound-email?token=wrong" })).status, 401);
  assert.equal(sent.length, 0);
});

test("inbox webhook: a new enquiry is triaged, acknowledged and copied to staff, and a retry is ignored", async () => {
  env({ INBOUND_SECRET: "s3cret", LIVE_MODE: "1", EMAIL_GO_LIVE: "1", EMAIL_REPLY_TO: "enquiries@harbourandco.co.uk", INTAKE_NOTIFY_TO: "intake@harbourandco.co.uk" });
  const h = createHandler({ mem: inbound.createMemory() });
  const r = await call(h, { body: postmark(), url: "/api/inbound-email?token=s3cret" });
  assert.equal(r.status, 200);
  assert.equal(r.body.handled, true);
  assert.notEqual(r.body.outcome, "booked", "live mode never books into a simulated diary");
  const client = sent.find((m) => m.to[0] === "sam.jones@example.com");
  assert.ok(client, "the client is acknowledged");
  assert.equal(client.reply_to, "enquiries@harbourandco.co.uk", "client replies go to the firm's real inbox");
  assert.equal(client.headers["Auto-Submitted"], "auto-generated");
  assert.match(client.text, /not legal advice/);
  const staff = sent.find((m) => m.to[0] === "intake@harbourandco.co.uk");
  assert.ok(staff, "staff get a copy of every enquiry");
  assert.match(staff.subject, /^\[New enquiry/);
  assert.match(staff.text, /email to the enquiries inbox/);
  assert.match(staff.text, /I was dismissed last Thursday/);
  assert.equal(staff.reply_to, "sam.jones@example.com", "staff can reply straight to the client");

  const before = sent.length;
  const again = await call(h, { body: postmark(), url: "/api/inbound-email?token=s3cret" });
  assert.equal(again.body.handled, false);
  assert.match(again.body.reason, /duplicate/);
  assert.equal(sent.length, before, "a provider retry sends nothing");
});

test("inbox webhook: an out-of-office reply to our acknowledgement is not answered (no mail loop)", async () => {
  env({ INBOUND_SECRET: "s3cret", LIVE_MODE: "1", EMAIL_GO_LIVE: "1" });
  const h = createHandler({ mem: inbound.createMemory() });
  const ooo = postmark({ Subject: "Automatic reply: We've received your enquiry", MessageID: "pm-2", Headers: [{ Name: "Auto-Submitted", Value: "auto-replied" }] });
  const r = await call(h, { body: ooo, url: "/api/inbound-email?token=s3cret" });
  assert.equal(r.body.handled, false);
  assert.equal(sent.length, 0);
});

test("inbox webhook: Resend events are verified, and the body is fetched from Resend", async () => {
  const key = Buffer.from("resend-hook-key");
  env({ RESEND_WEBHOOK_SECRET: `whsec_${key.toString("base64")}`, LIVE_MODE: "1", EMAIL_REDIRECT_TO: "pilot@tenet.example.com" });
  const fetched = [];
  const fetchImpl = async (url) => {
    fetched.push(url);
    return { ok: true, json: async () => ({ from: "Ann Price <ann@example.com>", subject: "Mum's will", text: "My mother died last month and we need help with probate on her house in Swansea.", headers: { "message-id": "<r-1@example.com>" } }) };
  };
  const h = createHandler({ mem: inbound.createMemory(), fetchImpl });
  const body = JSON.stringify({ type: "email.received", data: { email_id: "em_123", from: "ann@example.com", subject: "Mum's will" } });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto.createHmac("sha256", key).update(`msg_9.${ts}.${body}`).digest("base64");
  const r = await call(h, { body, url: "/api/inbound-email", headers: { "svix-id": "msg_9", "svix-timestamp": ts, "svix-signature": `v1,${sig}` } });
  assert.equal(r.status, 200);
  assert.equal(r.body.handled, true);
  assert.deepEqual(fetched, ["https://api.resend.com/emails/receiving/em_123"]);
  assert.ok(sent.length >= 2);
  assert.ok(sent.every((m) => m.to[0] === "pilot@tenet.example.com"), "pilot mode: nothing reaches anyone else");
  assert.ok(sent.some((m) => /^\[PILOT, for ann@example.com\]/.test(m.subject)));

  const forged = await call(h, { body, url: "/api/inbound-email", headers: { "svix-id": "msg_9", "svix-timestamp": ts, "svix-signature": "v1,forged" } });
  assert.equal(forged.status, 401);
});

// ---------- outbound email ----------
test("email: live mode holds real mail until a pilot address or go-live is set", async () => {
  env({ LIVE_MODE: "1" });
  const held = await sendEmail({ to: "client@example.com", subject: "Hi", text: "Body" });
  assert.equal(held.held, true);
  assert.equal(sent.length, 0);
  env({ LIVE_MODE: "1", EMAIL_GO_LIVE: "1" });
  const ok = await sendEmail({ to: "client@example.com", subject: "Hi", text: "Body" });
  assert.equal(ok.sent, true);
  assert.equal(sent[0].to[0], "client@example.com");
  const bad = await sendEmail({ to: "not an address", subject: "Hi", text: "Body" });
  assert.equal(bad.sent, false);
});

test("email: Postmark is used when it's the provider set", async () => {
  env({ EMAIL_REPLY_TO: "enquiries@harbourandco.co.uk" });
  delete process.env.RESEND_API_KEY;
  process.env.POSTMARK_SERVER_TOKEN = "pm-token";
  let req;
  globalThis.fetch = async (url, opts) => { req = { url, opts }; return { ok: true, status: 200 }; };
  const r = await sendEmail({ to: "client@example.com", subject: "Hi", text: "Body" });
  delete process.env.POSTMARK_SERVER_TOKEN;
  assert.equal(r.sent, true);
  assert.equal(req.url, "https://api.postmarkapp.com/email");
  assert.equal(req.opts.headers["X-Postmark-Server-Token"], "pm-token");
  const b = JSON.parse(req.opts.body);
  assert.equal(b.ReplyTo, "enquiries@harbourandco.co.uk");
  assert.deepEqual(b.Headers, [{ Name: "Auto-Submitted", Value: "auto-generated" }]);
});

// ---------- the embedded form in live mode ----------
test("live form: the browser only gets what the client should see", async () => {
  env({ LIVE_MODE: "1", EMAIL_REDIRECT_TO: "pilot@tenet.example.com" });
  const firm = await call(triage, { body: { action: "firm" } });
  assert.equal(firm.body.firm.conflict_records, undefined, "a real firm's client list is never sent to a browser");
  assert.equal(firm.body.live, true);

  const enquiry = "I was dismissed from my job last Thursday after raising a grievance about my manager.";
  const a = await call(triage, { body: { action: "assess", enquiry } });
  assert.deepEqual(Object.keys(a.body.assessment).sort(), ["follow_up_questions", "language", "out_of_scope", "safety_message"]);

  const s = await call(triage, { body: {
    action: "submit", enquiry, answers: [], contact: { name: "Sam Jones", email: "sam@example.com" },
    diary: [{ area: "employment", slot_id: "2030-01-01T09:30", kind: "booking" }],
    settings: { firm_name: "Evil Corp" }, assessment: { practice_area: "family" },
  } });
  assert.equal(s.status, 200);
  assert.equal(s.body.summary, undefined, "no fee-earner note in the browser");
  assert.equal(s.body.agent, undefined, "no agent trail or staff emails in the browser");
  assert.equal(s.body.result.practice_area, "employment", "triage is re-run on the server, not taken from the browser");
  assert.equal(s.body.result.booking, null, "nothing booked without a real diary");
  assert.ok(sent.some((m) => /\[PILOT, for sam@example.com\]/.test(m.subject)));
  assert.ok(sent.every((m) => !/Evil Corp/.test(m.text)), "settings from the browser are ignored");

  const sim = await call(triage, { body: { action: "simulate", enquiry, contact: { name: "A", email: "a@example.com" } } });
  assert.equal(sim.status, 400);
});

test("live form: a bot that fills the hidden field gets a thank-you and nothing happens", async () => {
  env({ LIVE_MODE: "1", EMAIL_GO_LIVE: "1" });
  const r = await call(triage, { body: { action: "submit", website: "http://spam.example", enquiry: "Buy cheap things now at our site", contact: { name: "Bot", email: "bot@example.com" } } });
  assert.equal(r.status, 200);
  assert.equal(r.body.received, true);
  assert.equal(sent.length, 0);
});

test("live form: needs a real email address", async () => {
  env({ LIVE_MODE: "1", EMAIL_GO_LIVE: "1" });
  const r = await call(triage, { body: { action: "submit", enquiry: "I need help with a will for my mother please.", contact: { name: "Jo", email: "jo-at-example" } } });
  assert.equal(r.status, 400);
});
