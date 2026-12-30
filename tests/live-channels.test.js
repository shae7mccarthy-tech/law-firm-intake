// Live channels: the website form, the enquiries inbox and real outbound email.
// Email providers are stubbed, and with no API key the rule-based stand-in triages. The
// end-to-end tests need a Postgres (TEST_DATABASE_URL) and use their own schema in it, because
// tests/live.test.js clears its tables while this file runs.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

for (const k of ["ANTHROPIC_API_KEY", "SHEET_WEBHOOK_URL", "POSTMARK_SERVER_TOKEN", "DATABASE_URL"]) delete process.env[k];
const DB = process.env.TEST_DATABASE_URL;
const skip = DB ? false : "set TEST_DATABASE_URL to run the live-mode database tests";
const SCHEMA = "live_channels_test";
if (DB) {
  process.env.DATABASE_URL = `${DB}${DB.includes("?") ? "&" : "?"}options=${encodeURIComponent(`-c search_path=${SCHEMA}`)}`;
  process.env.CONFLICT_CACHE_MS = "0";
  process.env.LIVE_ALLOW_MOCK = "1";
  process.env.RATE_LIMIT_PER_HOUR = "1000";
}

const inbound = await import("../lib/inbound.js");
const { sendEmail } = await import("../lib/notify.js");
const { cleanSettings } = await import("../lib/settings.js");
const { settings } = cleanSettings(undefined);
const FIRM = "harbour-and-co";
let db, live;

// ---------- helpers ----------
let sent = [];
let failEmail = false;
const realFetch = globalThis.fetch;
function stubEmail() {
  sent = [];
  failEmail = false;
  globalThis.fetch = async (url, opts) => {
    if (String(url) === "https://api.resend.com/emails") {
      if (failEmail) return { ok: false, status: 500 };
      sent.push({ ...JSON.parse(opts.body), key: opts.headers["Idempotency-Key"] });
      return { ok: true, status: 200, json: async () => ({ id: "re_1" }) };
    }
    if (String(url).startsWith("https://api.resend.com/emails/receiving/")) {
      return { ok: true, json: async () => ({ from: "Ann Price <ann@example.com>", subject: "Mum's will", text: "My mother died last month and we need help with probate on her house in Swansea.", headers: { "message-id": "<r-1@example.com>" } }) };
    }
    return realFetch(url, opts);
  };
}
function env(vars = {}) {
  for (const k of ["EMAIL_REDIRECT_TO", "EMAIL_GO_LIVE", "EMAIL_REPLY_TO", "INBOUND_SECRET", "RESEND_WEBHOOK_SECRET", "LIVE_BOOKING", "INTAKE_NOTIFY_TO", "EMBED_ALLOWED_ORIGINS", "APP_URL"]) delete process.env[k];
  Object.assign(process.env, { RESEND_API_KEY: "re_test", EMAIL_FROM: "Harbour & Co <enquiries@harbourandco.co.uk>" }, vars);
}
// One request through the live gate, as server.js does it.
function request(path, { method = "POST", body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200, headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      end(data) { let json = null; try { json = JSON.parse(data); } catch {} resolve({ status: this.statusCode, headers: this.headers, text: String(data ?? ""), body: json }); },
    };
    live.handle({ method, url: path, headers, socket: {}, body: typeof body === "string" ? body : JSON.stringify(body ?? {}) }, res, { readFile: (n) => `<html><head></head><body>${n}</body></html>` }).catch(reject);
  });
}
const matters = async () => (await db.getState(FIRM, "firm")).data?.matters || [];
const postmark = (over = {}) => ({
  FromName: "Sam Jones", FromFull: { Email: "Sam.Jones@example.com", Name: "Sam Jones" }, From: "sam.jones@example.com",
  To: "enquiries@harbourandco.co.uk", Subject: "Unfair dismissal",
  TextBody: "I was dismissed last Thursday after five years, two weeks after I raised a grievance about my manager. My number is 07700 900123.\n\nSent from my iPhone",
  MessageID: "pm-1", Headers: [{ Name: "Message-ID", Value: "<abc-1@example.com>" }], ...over,
});
before(async () => {
  if (!DB) return;
  const { default: pg } = await import("pg");
  const c = new pg.Client({ connectionString: DB });
  await c.connect();
  await c.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE; CREATE SCHEMA ${SCHEMA}`);
  await c.end();
  db = await import("../lib/db.js");
  live = await import("../lib/live.js");
  await db.openDb();
  await db.putConflicts(FIRM, [{ name: "Westbay Supplies Ltd", relationship: "existing client", matter: "Debt recovery" }], "test");
});
after(async () => { if (db) await db.closeDb(); });
beforeEach(() => { stubEmail(); env(); });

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

// ---------- outbound email ----------
test("email: Postmark is used when it's the provider set", async () => {
  env({ EMAIL_REPLY_TO: "enquiries@harbourandco.co.uk", EMAIL_GO_LIVE: "1" });
  delete process.env.RESEND_API_KEY;
  process.env.POSTMARK_SERVER_TOKEN = "pm-token";
  let req;
  globalThis.fetch = async (url, opts) => { req = { url, opts }; return { ok: true, status: 200 }; };
  const r = await sendEmail({ to: "client@example.com", subject: "Hi", text: "Body", approvedBy: "a.person" });
  delete process.env.POSTMARK_SERVER_TOKEN;
  assert.equal(r.sent, true);
  assert.equal(req.url, "https://api.postmarkapp.com/email");
  assert.equal(req.opts.headers["X-Postmark-Server-Token"], "pm-token");
  const b = JSON.parse(req.opts.body);
  assert.equal(b.ReplyTo, "enquiries@harbourandco.co.uk");
  assert.deepEqual(b.Headers, [{ Name: "Auto-Submitted", Value: "auto-generated" }]);
});

test("email: a live deployment holds all mail until a pilot address or go-live is set", { skip }, async () => {
  assert.equal((await sendEmail({ to: "client@example.com", subject: "Hi", text: "Body", audience: "staff" })).held, true);
  assert.equal(sent.length, 0);
  env({ EMAIL_REDIRECT_TO: "pilot@tenet.example.com" });
  assert.equal((await sendEmail({ to: "client@example.com", subject: "Hi", text: "Body", audience: "staff" })).redirected_to, "pilot@tenet.example.com");
  assert.equal(sent[0].to[0], "pilot@tenet.example.com");
  env({ EMAIL_GO_LIVE: "1" });
  assert.equal((await sendEmail({ to: "client@example.com", subject: "Hi", text: "Body", audience: "staff" })).sent, true);
  assert.equal(sent[1].to[0], "client@example.com");
  assert.equal((await sendEmail({ to: "not an address", subject: "Hi", text: "Body", audience: "staff" })).sent, false);
});

test("email: in live mode a client email needs a named approver, whatever else is set", { skip }, async () => {
  env({ EMAIL_GO_LIVE: "1" });
  for (const audience of ["client", undefined, "Staff"]) {
    const r = await sendEmail({ to: "client@example.com", subject: "Hi", text: "Body", audience });
    assert.equal(r.needs_approval, true);
  }
  assert.equal(sent.length, 0);
  assert.equal((await sendEmail({ to: "client@example.com", subject: "Hi", text: "Body", audience: "client", approvedBy: "a.person" })).sent, true);
});

// ---------- the website form ----------
const DISMISSED = "I was dismissed from my job last Thursday after raising a grievance about my manager.";

test("form: the browser only gets what the client should see, and staff get the note", { skip }, async () => {
  env({ EMAIL_GO_LIVE: "1", APP_URL: "https://intake.example.com/" });
  const a = await request("/api/triage", { body: { action: "assess", enquiry: DISMISSED } });
  assert.deepEqual(Object.keys(a.body.assessment).sort(), ["follow_up_questions", "language", "out_of_scope", "safety_message"]);

  const own = `${DISMISSED} They gave no warning. I have a contract. It says a month of notice. I have not slept properly since, please be kind.`;
  const s = await request("/api/triage", { body: {
    action: "submit", enquiry: own, answers: [{ question: "How long were you there?", answer: "Five years" }], contact: { name: "Sam Jones", email: "sam@example.com" },
    diary: [{ area: "employment", slot_id: "2030-01-01T09:30", kind: "booking" }], settings: { firm_name: "Evil Corp" }, assessment: { practice_area: "family" },
  } });
  assert.equal(s.status, 200);
  assert.deepEqual(Object.keys(s.body).sort(), ["live", "received", "result"], "no note, trail or staff emails in the browser");
  assert.equal(s.body.result.practice_area, "employment", "triage is re-run on the server, not taken from the browser");
  assert.equal(s.body.result.booking, null, "nothing is booked: staff book the consultation");
  assert.ok(sent.every((m) => !/Evil Corp/.test(m.text)), "settings from the browser are ignored");

  const head = settings.practice_areas.find((x) => x.key === "employment").email;
  const note = sent.find((m) => m.to[0] === head && /^\[New enquiry/.test(m.subject));
  assert.ok(note, "the head of department gets the note");
  assert.match(note.text, /https:\/\/intake\.example\.com\/firm/);
  assert.ok(!note.text.includes("please be kind"), "the client's own words stay in the database");

  assert.ok(sent.every((m) => m.to[0] !== "sam@example.com"), "the client isn't emailed until someone approves it");
  assert.match(note.text, /TO APPROVE: a reply to the client is waiting/);

  const [m] = await matters();
  assert.equal(m.enquiry, own);
  assert.equal(m.answers[0].answer, "Five years");
  assert.equal(m.agent.outcome, "awaiting_callback");
});

test("form: a firm that has saved its own settings still sends real email", { skip }, async () => {
  env({ EMAIL_GO_LIVE: "1" });
  await db.updateState(FIRM, "settings", () => ({ ...settings, firm_name: "Harbour Legal" }), "test");
  await request("/api/triage", { body: { action: "submit", enquiry: DISMISSED, contact: { name: "Pat Lee", email: "pat@example.com" } } });
  await db.updateState(FIRM, "settings", () => null, "test");
  assert.ok(sent.some((m) => /^\[New enquiry/.test(m.subject)));
  assert.ok((await matters())[0].agent.outbox.every((e) => e.delivery === (e.kind === "client" ? "waiting for staff approval" : "sent")));
});

test("form: a possible conflict goes to the practice manager, without details in the note", { skip }, async () => {
  env({ EMAIL_GO_LIVE: "1" });
  await request("/api/triage", { body: { action: "submit", enquiry: "Westbay Supplies are suing me over an unpaid invoice and I need help defending the claim.", contact: { name: "Alex Price", email: "alex@example.com" } } });
  const notes = sent.filter((m) => /^\[New enquiry/.test(m.subject));
  assert.deepEqual(notes.map((m) => m.to[0]), [settings.supervisor.email]);
  assert.match(notes[0].text, /Possible conflict/);
  assert.ok(!/Debt recovery/.test(notes[0].text));
});

test("form: if the AI fails, the enquiry is kept, staff are told and the client isn't misled", { skip }, async () => {
  env({ EMAIL_GO_LIVE: "1" });
  process.env.ANTHROPIC_API_KEY = "test";
  const stub = globalThis.fetch;
  globalThis.fetch = async (url, opts) => (String(url).startsWith("https://api.anthropic.com") ? { ok: false, status: 400, headers: new Headers(), text: async () => "down" } : stub(url, opts));
  const a = await request("/api/triage", { body: { action: "assess", enquiry: DISMISSED } });
  assert.deepEqual(a.body.assessment.follow_up_questions, [], "the form skips its questions and carries on");
  const s = await request("/api/triage", { body: { action: "submit", enquiry: DISMISSED, contact: { name: "Kim Shah", email: "kim@example.com" } } });
  delete process.env.ANTHROPIC_API_KEY;
  assert.equal(s.status, 200);
  assert.equal(s.body.result, null);
  const [m] = await matters();
  assert.equal(m.contact.name, "Kim Shah");
  assert.equal(m.agent.outcome, "needs_review");
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /ACTION NEEDED/);
  assert.equal(sent[0].to[0], settings.supervisor.email);
});

test("form: with no AI key, nothing is triaged by keywords: a person gets every enquiry", { skip }, async () => {
  env({ EMAIL_GO_LIVE: "1" });
  delete process.env.LIVE_ALLOW_MOCK;
  try {
    assert.equal((await request("/api/health", { method: "GET" })).body.ai, false);
    const s = await request("/api/triage", { body: { action: "submit", enquiry: "My ex is outside my house right now banging on the door. He has hit me before and the kids are upstairs.", contact: { name: "Ros Hill", email: "ros@example.com" } } });
    assert.equal(s.body.result, null);
    assert.equal((await matters())[0].agent.outcome, "needs_review");
    assert.deepEqual(sent.map((m) => m.to[0]), [settings.supervisor.email]);
  } finally { process.env.LIVE_ALLOW_MOCK = "1"; }
});

test("form: bots, bad addresses and simulations are refused", { skip }, async () => {
  env({ EMAIL_GO_LIVE: "1" });
  const n = (await matters()).length;
  const bot = await request("/api/triage", { body: { action: "submit", website: "http://spam.example", enquiry: "Buy cheap things now at our site", contact: { name: "Bot", email: "bot@example.com" } } });
  assert.equal(bot.status, 200);
  assert.equal((await request("/api/triage", { body: { action: "submit", enquiry: "I need help with a will for my mother.", contact: { name: "Jo", email: "jo-at-example" } } })).status, 400);
  assert.equal((await request("/api/triage", { body: { action: "simulate", enquiry: DISMISSED } })).status, 403);
  assert.equal(sent.length, 0);
  assert.equal((await matters()).length, n);
});

test("form: only the firm's own site can show it in a frame, and never the back office", { skip }, async () => {
  assert.equal((await request("/embed.html", { method: "GET" })).headers["Content-Security-Policy"], "frame-ancestors 'self'");
  env({ EMBED_ALLOWED_ORIGINS: "https://www.harbourandco.co.uk" });
  const r = await request("/embed.html?lang=cy", { method: "GET" });
  assert.match(r.text, /embed/);
  assert.equal(r.headers["Content-Security-Policy"], "frame-ancestors 'self' https://www.harbourandco.co.uk");
  assert.equal(r.headers["X-Frame-Options"], undefined);
  assert.equal((await request("/login", { method: "GET" })).headers["X-Frame-Options"], "DENY");
});

// ---------- staff approval ----------
// A logged-in member of staff, with two-factor done.
async function staffCookie() {
  const auth = await import("../lib/auth.js");
  await db.q("DELETE FROM staff WHERE email = 'helen@example.com'");
  await auth.addStaff({ firmId: FIRM, email: "helen@example.com", name: "Helen", password: "a-long-test-password" });
  const r = await auth.login("helen@example.com", "a-long-test-password", null, "test");
  const req = { headers: { cookie: auth.sessionCookie({ headers: {} }, r.token, r.expires).split(";")[0] } };
  const { secret } = await auth.startTwoFactor(await auth.currentStaff(req));
  await auth.confirmTwoFactor(req, await auth.currentStaff(req), auth.totpAt(secret, Math.floor(Date.now() / 30000)), "test");
  return req.headers.cookie;
}
const approvals = (cookie, body) => request("/api/approvals", { body, headers: cookie ? { cookie } : {} });
async function enquiryFrom(name) {
  const email = `${name.toLowerCase()}@example.com`;
  await request("/api/triage", { body: { action: "submit", enquiry: DISMISSED, contact: { name, email } } });
  const [m] = await matters();
  return { email, id: m.agent.outbox.find((e) => e.kind === "client").approval_id, matter: m.id };
}

test("approval: only logged-in staff can see or approve a message, and it's then sent once", { skip }, async () => {
  env({ EMAIL_GO_LIVE: "1" });
  const { id, email } = await enquiryFrom("Una");
  assert.equal((await approvals(null, { action: "list" })).status, 401);
  assert.equal((await approvals(null, { action: "approve", id })).status, 401);
  const cookie = await staffCookie();
  assert.equal((await request("/api/approvals", { body: { action: "approve", id }, headers: { cookie, origin: "https://evil.example", host: "intake.example.com" } })).status, 403);
  const { body } = await approvals(cookie, { action: "list" });
  const waiting = body.waiting.find((m) => m.id === id);
  assert.equal(waiting.recipient, email);
  assert.match(waiting.body, /not legal advice/);

  sent = [];
  const twice = await Promise.all([1, 2].map(() => approvals(cookie, { action: "approve", id, body: "something else", recipient: "other@example.com" })));
  assert.deepEqual(twice.map((r) => r.status).sort(), [200, 409], "two clicks send one email");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to[0], email);
  assert.equal(sent[0].text, waiting.body, "exactly the text that was shown");
  assert.equal(sent[0].key, id);
  const after = (await approvals(cookie, { action: "list" })).body.decided.find((m) => m.id === id);
  assert.equal(after.decided_by, "helen@example.com");
  assert.equal((await approvals(cookie, { action: "decline", id })).status, 409);
  assert.ok((await db.recentAudit(FIRM, 10)).some((x) => x.action === "message_approved" && x.who === "helen@example.com" && x.detail.message === id));
});

test("approval: a declined message is never sent", { skip }, async () => {
  env({ EMAIL_GO_LIVE: "1" });
  const { id } = await enquiryFrom("Vic");
  const cookie = await staffCookie();
  sent = [];
  assert.equal((await approvals(cookie, { action: "decline", id })).status, 200);
  assert.equal((await approvals(cookie, { action: "approve", id })).status, 409);
  assert.equal(sent.length, 0);
});

test("approval: if email is off or the provider fails, the message stays up for another try", { skip }, async () => {
  const { id } = await enquiryFrom("Wyn");
  const cookie = await staffCookie();
  const off = await approvals(cookie, { action: "approve", id });
  assert.equal(off.status, 409);
  assert.match(off.body.error, /isn't switched on/);
  env({ EMAIL_GO_LIVE: "1" });
  failEmail = true;
  assert.equal((await approvals(cookie, { action: "approve", id })).status, 502);
  assert.equal((await approvals(cookie, { action: "list" })).body.waiting.find((m) => m.id === id).status, "failed");
  failEmail = false;
  assert.equal((await approvals(cookie, { action: "approve", id })).status, 200);
});

test("approval: in a pilot, an approved message goes to the pilot address", { skip }, async () => {
  env({ EMAIL_REDIRECT_TO: "pilot@tenet.example.com" });
  const { id, email } = await enquiryFrom("Xan");
  const cookie = await staffCookie();
  sent = [];
  assert.equal((await approvals(cookie, { action: "approve", id })).status, 200);
  assert.equal(sent[0].to[0], "pilot@tenet.example.com");
  assert.ok(sent[0].subject.includes(email));
});

test("approval: messages are deleted with their enquiry", { skip }, async () => {
  const { matter } = await enquiryFrom("Yve");
  const { runRetention } = await import("../lib/scheduler.js");
  const count = async () => (await db.q("SELECT COUNT(*)::int AS n FROM messages WHERE matter_id = $1", [matter]))[0].n;
  assert.equal(await count(), 1);
  await runRetention(FIRM, new Date(Date.now() + 200 * 86400_000));
  assert.equal(await count(), 0);
  assert.ok(!(await matters()).some((m) => m.id === matter));
});

// ---------- the enquiries inbox ----------
test("inbox: refuses requests without the secret, and is off until one is set", { skip }, async () => {
  assert.equal((await request("/api/inbound-email", { body: postmark() })).status, 503);
  env({ INBOUND_SECRET: "s3cret" });
  assert.equal((await request("/api/inbound-email", { body: postmark() })).status, 401);
  assert.equal((await request("/api/inbound-email?token=wrong", { body: postmark() })).status, 401);
  assert.equal(sent.length, 0);
});

test("inbox: a new email is recorded and triaged once, however often the provider retries", { skip }, async () => {
  env({ INBOUND_SECRET: "s3cret", EMAIL_GO_LIVE: "1", INTAKE_NOTIFY_TO: "intake@harbourandco.co.uk" });
  const n = (await matters()).length;
  const both = await Promise.all([1, 2].map(() => request("/api/inbound-email?token=s3cret", { body: postmark() })));
  assert.deepEqual(both.map((r) => r.body.handled).sort(), [false, true], "two copies at once are handled once");
  assert.match(both.find((r) => !r.body.handled).body.reason, /duplicate/);
  const all = await matters();
  assert.equal(all.length, n + 1);
  assert.equal(all[0].agent.channel, "email");
  assert.equal(all[0].contact.phone, "07700 900123");
  const note = sent.find((m) => m.to[0] === "intake@harbourandco.co.uk");
  assert.match(note.text, /email to the enquiries inbox/);
});

test("inbox: an out-of-office reply isn't answered (no mail loop)", { skip }, async () => {
  env({ INBOUND_SECRET: "s3cret", EMAIL_GO_LIVE: "1" });
  const ooo = postmark({ Subject: "Automatic reply: We've received your enquiry", MessageID: "pm-2", Headers: [{ Name: "Auto-Submitted", Value: "auto-replied" }] });
  assert.equal((await request("/api/inbound-email?token=s3cret", { body: ooo })).body.handled, false);
  assert.equal(sent.length, 0);
});

test("inbox: no more than five emails an hour from one sender", { skip }, async () => {
  env({ INBOUND_SECRET: "s3cret" });
  const out = [];
  for (let i = 0; i < 6; i++) out.push((await request("/api/inbound-email?token=s3cret", { body: postmark({ FromFull: { Email: "busy@example.com", Name: "Busy" }, Headers: [{ Name: "Message-ID", Value: `<busy-${i}@example.com>` }] }) })).body);
  assert.deepEqual(out.map((o) => o.handled), [true, true, true, true, true, false]);
  assert.match(out[5].reason, /too many/);
});

test("inbox: Resend events are verified, and the body is fetched from Resend", { skip }, async () => {
  const key = Buffer.from("resend-hook-key");
  env({ RESEND_WEBHOOK_SECRET: `whsec_${key.toString("base64")}`, EMAIL_REDIRECT_TO: "pilot@tenet.example.com" });
  const body = JSON.stringify({ type: "email.received", data: { email_id: "em_123", from: "ann@example.com", subject: "Mum's will" } });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto.createHmac("sha256", key).update(`msg_9.${ts}.${body}`).digest("base64");
  const headers = { "svix-id": "msg_9", "svix-timestamp": ts, "svix-signature": `v1,${sig}` };
  const r = await request("/api/inbound-email", { body, headers });
  assert.equal(r.body.handled, true);
  assert.equal((await matters())[0].contact.email, "ann@example.com");
  assert.ok(sent.length && sent.every((m) => m.to[0] === "pilot@tenet.example.com"), "pilot mode: nothing reaches anyone else");
  assert.equal((await request("/api/inbound-email", { body, headers: { ...headers, "svix-signature": "v1,forged" } })).status, 401);
});
