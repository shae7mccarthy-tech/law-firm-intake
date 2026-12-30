// Live mode: staff login, two-factor, the database and the scheduled agents.
// The first tests need nothing. The rest need a Postgres to test against:
//   TEST_DATABASE_URL=postgres://user:pass@localhost:5432/tenet_test npm test
// Without it they're skipped (and say so). The test database is wiped first.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { hashPassword, verifyPassword, totpAt, matchTotp, base32, passwordProblem } from "../lib/auth.js";
import { purgeOldEnquiries, londonStamp } from "../lib/scheduler.js";
import { parseConflictCsv, readConflictFile } from "../lib/conflict-import.js";
import { HANDLERS, useConflictRecords } from "../lib/tools.js";

// ---------- no database needed ----------
test("two-factor codes match the RFC 6238 test vector", () => {
  const secret = base32(Buffer.from("12345678901234567890"));
  assert.equal(secret, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  assert.equal(totpAt(secret, Math.floor(59 / 30)), "287082");          // RFC: 94287082
  assert.equal(totpAt(secret, Math.floor(1111111109 / 30)), "081804");  // RFC: 07081804
  assert.equal(matchTotp(secret, "287082", 59_000), 1);
  assert.equal(matchTotp(secret, "287082", 59_000 + 90_000), null, "a code more than 30 seconds old is refused");
  assert.equal(matchTotp(secret, "12345"), null);
});

test("passwords are hashed, salted and checked", () => {
  const h = hashPassword("correct horse battery");
  assert.match(h, /^scrypt\$/);
  assert.notEqual(h, hashPassword("correct horse battery"), "a fresh salt each time");
  assert.ok(verifyPassword("correct horse battery", h));
  assert.ok(!verifyPassword("correct horse batterY", h));
  assert.ok(!verifyPassword("anything", "not-a-hash"));
  assert.ok(passwordProblem("short"));
  assert.equal(passwordProblem("a-long-enough-password"), null);
});

test("UK time for the agents' clock", () => {
  assert.equal(londonStamp(new Date("2026-12-16T09:05:00Z")), "2026-12-16T09:05"); // GMT
  assert.equal(londonStamp(new Date("2026-07-01T08:05:00Z")), "2026-07-01T09:05"); // BST
});

test("retention deletes old enquiries from non-clients only", () => {
  const old = "2026-01-01T10:00:00.000Z", recent = "2026-12-01T10:00:00.000Z";
  const firm = { matters: [
    { id: "M-1", at: old },                // never became a client: deleted
    { id: "M-2", at: old },                // document chasing file: a client, kept
    { id: "M-3", at: old },                // instructed lead: kept
    { id: "M-4", at: old },                // follow-up still open: kept
    { id: "M-5", at: recent },             // too recent: kept
    { id: "M-6", at: old },                // lost lead: deleted
    { id: "M-7", at: old },                // progress updates: kept
  ] };
  const gone = purgeOldEnquiries({
    firm,
    docs: { files: [{ matter_id: "M-2" }] },
    updates: { files: [{ matter_id: "M-7" }], complaints: [] },
    pipeline: { leads: [{ matter_id: "M-3", stage: "instructed" }, { matter_id: "M-4", stage: "deciding" }, { matter_id: "M-6", stage: "lost" }] },
  }, "2026-06-01T00:00:00.000Z");
  assert.deepEqual([...gone].sort(), ["M-1", "M-6"]);
});

test("a conflict list can be imported from CSV or JSON, and bad rows are skipped", () => {
  const csv = '\uFEFFName,Relationship,Matter,Kind\r\n"Smith, Jones & Co",existing client,Lease,\r\nDaniel Whitfield,Other side on a live matter,"Family, finances",person\r\nNobody,friend,x,\r\n';
  assert.deepEqual(parseConflictCsv(csv)[0], { name: "Smith, Jones & Co", relationship: "existing client", matter: "Lease" });
  const { records, warnings } = readConflictFile("clients.csv", csv);
  assert.equal(records.length, 2);
  assert.equal(records[1].kind, "person");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /clients\.csv entry 3/);
  assert.throws(() => parseConflictCsv("client,type\nx,y"), /header row/);
  assert.equal(readConflictFile("x.json", JSON.stringify([{ name: "A Ltd", relationship: "existing client" }])).records.length, 1);
});

test("with no conflict list loaded (live), nothing can be booked", async () => {
  const ctx = { enquiry: "Help with my lease", answers: [], contact: { name: "Sam Jones" }, summary: { practice_area: "property", urgency: "routine" }, settings: undefined, state: {} };
  try {
    useConflictRecords(null);
    const r = await HANDLERS.check_conflicts(ctx, { names: [] });
    assert.equal(r.status, "no_conflict_list");
    const b = await HANDLERS.book_consultation(ctx, { slot_id: "x" });
    assert.equal(b.refused, true);
    assert.match(b.error, /conflict list/);
    useConflictRecords([{ name: "Westbay Supplies Ltd", relationship: "existing client", matter: "Debt" }]);
    const hit = await HANDLERS.check_conflicts({ ...ctx, state: {}, enquiry: "A dispute with Westbay Supplies" }, { names: ["Westbay Supplies"] });
    assert.equal(hit.status, "possible_conflict");
  } finally {
    useConflictRecords(undefined); // back to the demo's list for the other tests
  }
});

// ---------- with a database ----------
const DB = process.env.TEST_DATABASE_URL;
const skip = DB ? false : "set TEST_DATABASE_URL to run the live-mode database tests";
const PORT = 3000 + Math.floor(Math.random() * 1000) + 5000;
const BASE = `http://localhost:${PORT}`;
let server, db, auth, sched;

function code(secret, offset = 0) {
  return totpAt(secret, Math.floor(Date.now() / 30_000) + offset);
}
async function call(path, body, cookie, headers = {}) {
  const res = await fetch(BASE + path, { method: "POST", headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}), ...headers }, body: JSON.stringify(body), redirect: "manual" });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json, cookie: (res.headers.get("set-cookie") || "").split(";")[0] };
}

before(async () => {
  if (!DB) return;
  process.env.DATABASE_URL = DB;
  db = await import("../lib/db.js");
  auth = await import("../lib/auth.js");
  sched = await import("../lib/scheduler.js");
  await db.openDb();
  await db.q("TRUNCATE firm_state, staff, sessions, rate_hits, agent_runs, audit, conflicts RESTART IDENTITY CASCADE");
  await db.putConflicts("harbour-and-co", [{ name: "Westbay Supplies Ltd", relationship: "existing client", matter: "Debt recovery" }], "test");
  await auth.addStaff({ firmId: "harbour-and-co", email: "fee.earner@example.com", name: "Fee Earner", password: "a-long-test-password" });
  server = spawn(process.execPath, ["server.js"], {
    env: { ...process.env, PORT: String(PORT), DATABASE_URL: DB, CRON_SECRET: "test-cron-secret", SCHEDULER: "off", ANTHROPIC_API_KEY: "", COOKIE_SECURE: "0", FIRM_ID: "harbour-and-co", CONFLICT_CACHE_MS: "0", LIVE_ALLOW_MOCK: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise((resolve, reject) => {
    server.stdout.on("data", (d) => String(d).includes("running at") && resolve());
    server.on("exit", (c) => reject(new Error(`server exited ${c}`)));
    setTimeout(() => reject(new Error("server didn't start")), 10_000);
  });
});
after(async () => {
  server?.kill();
  if (db) await db.closeDb();
});

test("saves can't silently overwrite each other", { skip }, async () => {
  const a = await db.putState("t-firm", "docs", { files: [1] }, 0, "a");
  assert.equal(a.version, 1);
  const b = await db.putState("t-firm", "docs", { files: [2] }, 0, "b");
  assert.ok(b.conflict, "second save from the same starting version is refused");
  assert.deepEqual(b.data, { files: [1] });
  const c = await db.updateState("t-firm", "docs", (d) => ({ files: [...d.files, 3] }), "c");
  assert.equal(c.version, 2);
  assert.deepEqual((await db.getState("t-firm", "docs")).data, { files: [1, 3] });
});

test("a scheduled slot only runs once", { skip }, async () => {
  assert.equal(await db.claimRun("t-firm", "documents", "2026-12-16"), true);
  assert.equal(await db.claimRun("t-firm", "documents", "2026-12-16"), false);
});

test("the back office needs a login, and two-factor before any data", { skip }, async () => {
  const page = await fetch(`${BASE}/firm`, { redirect: "manual" });
  assert.equal(page.status, 302);
  assert.equal(page.headers.get("location"), "/login");
  assert.equal((await call("/api/state", { action: "get" })).status, 401);
  assert.equal((await call("/api/documents", { action: "catalogue" })).status, 401);

  const wrong = await call("/api/auth", { action: "login", email: "fee.earner@example.com", password: "not-the-password" });
  assert.equal(wrong.status, 401);
  const ok = await call("/api/auth", { action: "login", email: "fee.earner@example.com", password: "a-long-test-password" });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.needs_setup, true);
  const cookie = ok.cookie;
  assert.equal((await call("/api/state", { action: "get" }, cookie)).status, 401, "no data until two-factor is set up");

  const setup = await call("/api/auth", { action: "setup_start" }, cookie);
  assert.equal((await call("/api/auth", { action: "setup_confirm", code: "000000" }, cookie)).status, 400);
  assert.equal((await call("/api/auth", { action: "setup_confirm", code: code(setup.json.secret) }, cookie)).status, 200);
  assert.equal((await call("/api/state", { action: "get" }, cookie)).status, 200);

  // Next login needs a code, and a used code can't be used again.
  const noCode = await call("/api/auth", { action: "login", email: "fee.earner@example.com", password: "a-long-test-password" });
  assert.equal(noCode.json.need_code, true);
  assert.equal(noCode.cookie, "");
  const fresh = code(setup.json.secret, 1);
  const withCode = await call("/api/auth", { action: "login", email: "fee.earner@example.com", password: "a-long-test-password", code: fresh });
  assert.equal(withCode.status, 200);
  const replay = await call("/api/auth", { action: "login", email: "fee.earner@example.com", password: "a-long-test-password", code: fresh });
  assert.equal(replay.status, 401);

  // Another site can't use the session.
  assert.equal((await call("/api/state", { action: "get" }, withCode.cookie, { Origin: "https://evil.example" })).status, 403);

  // Log out ends the session.
  await call("/api/auth", { action: "logout" }, withCode.cookie);
  assert.equal((await call("/api/state", { action: "get" }, withCode.cookie)).status, 401);
  global.staffCookie = cookie;
});

test("a public enquiry is recorded on the server and the client only sees the thank-you", { skip }, async () => {
  const enquiry = "I was dismissed from my job last week after raising a grievance and want to claim unfair dismissal.";
  const a = await call("/api/triage", { action: "assess", enquiry });
  assert.equal(a.status, 200);
  const r = await call("/api/triage", {
    action: "submit", enquiry, contact: { name: "Sam Jones", email: "sam.jones@example.com" }, answers: [], assessment: a.json.assessment,
    settings: { firm_name: "Someone Else" }, diary: [],
  });
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json).sort(), ["live", "received", "result"], "no note, agent trail or emails for the public");
  const firm = (await db.getState("harbour-and-co", "firm")).data;
  assert.equal(firm.matters.length, 1);
  assert.equal(firm.matters[0].contact.name, "Sam Jones");
  assert.ok(firm.matters[0].summary.headline, "the full note is kept for staff");
  assert.ok(firm.outbox.length >= 1);
  const pub = await call("/api/triage", { action: "firm" });
  assert.ok(!("conflict_records" in pub.json.firm), "existing clients are never shown to the public");
  assert.equal((await call("/api/triage", { action: "simulate", enquiry })).status, 403);
});

test("browsers can't run the agents or change their clock", { skip }, async () => {
  const cookie = global.staffCookie;
  assert.equal((await call("/api/documents", { action: "day", files: [], date: "2027-01-10" }, cookie)).status, 403);
  assert.equal((await call("/api/pipeline", { action: "run", leads: [], now: "2027-01-10T09:00" }, cookie)).status, 403);
  const open = await call("/api/documents", { action: "open", id: "D-001", matter_id: "M-0001", contact: { name: "Sam Jones", email: "sam.jones@example.com" }, area: "employment", date: "2027-03-01" }, cookie);
  assert.equal(open.status, 200);
  assert.equal(open.json.file.opened, londonStamp().slice(0, 10), "the real date, whatever the browser says");
  // Save it the way the page does.
  const cur = await call("/api/state", { action: "get" }, cookie);
  const put = await call("/api/state", { action: "put", key: "docs", data: { today: open.json.file.opened, files: [open.json.file], nextId: 2, scripts: {} }, version: cur.json.state.docs.version }, cookie);
  assert.equal(put.status, 200);
  const stale = await call("/api/state", { action: "put", key: "docs", data: { files: [] }, version: cur.json.state.docs.version }, cookie);
  assert.equal(stale.status, 409, "a stale copy can't overwrite");
});

test("the scheduler runs the agents on the real clock", { skip }, async () => {
  assert.equal((await fetch(`${BASE}/api/cron`)).status, 401);
  // Two days on, so the enquiry has a lead to follow up.
  const day = new Date(Date.now() + 2 * 86400_000);
  const out = await sched.runDue(day, "harbour-and-co");
  assert.ok(!out.followup.error && !out.documents.error, JSON.stringify(out));
  const pipeline = (await db.getState("harbour-and-co", "pipeline")).data;
  assert.equal(pipeline.leads.length, 1, "the enquiry became a lead");
  assert.equal(pipeline.leads[0].matter_id, "M-0001");
  const again = await sched.runDue(day, "harbour-and-co");
  assert.equal(again.followup.skipped, "already ran");
  const res = await fetch(`${BASE}/api/cron`, { headers: { Authorization: "Bearer test-cron-secret" } });
  assert.equal(res.status, 200);
  const audit = await db.recentAudit("harbour-and-co", 100);
  for (const a of ["login", "login_failed", "two_factor_set_up", "enquiry_recorded", "save", "logout"]) {
    assert.ok(audit.some((x) => x.action === a), `audit log has ${a}`);
  }
});

test("too many wrong passwords locks the account for a while", { skip }, async () => {
  await auth.addStaff({ firmId: "harbour-and-co", email: "locked@example.com", name: "Locked", password: "another-long-password" });
  for (let i = 0; i < 8; i++) await call("/api/auth", { action: "login", email: "locked@example.com", password: "wrong-password-xx" });
  const r = await call("/api/auth", { action: "login", email: "locked@example.com", password: "another-long-password" });
  assert.equal(r.status, 429);
});

test("live mode takes the conflict list from the database, never the repository", { skip }, async () => {
  const staffFirm = await call("/api/triage", { action: "firm" }, global.staffCookie);
  assert.deepEqual(staffFirm.json.firm.conflict_records.map((r) => r.name), ["Westbay Supplies Ltd"], "the imported list, not firms/harbour-and-co/conflict-records.json");

  const hit = await call("/api/triage", { action: "submit", enquiry: "Westbay Supplies are suing me over an unpaid invoice and I need help defending the claim.", contact: { name: "Alex Price", email: "alex.price@example.com" }, answers: [] });
  assert.equal(hit.status, 200);
  const latest = async () => (await db.getState("harbour-and-co", "firm")).data.matters[0];
  assert.equal((await latest()).agent.outcome, "escalated", "a match on the imported list stops the booking");

  await db.q("DELETE FROM conflicts WHERE firm_id = $1", ["harbour-and-co"]);
  const none = await call("/api/triage", { action: "submit", enquiry: "I was dismissed from my job after raising a grievance and want advice on unfair dismissal.", contact: { name: "Jo Evans", email: "jo.evans@example.com" }, answers: [] });
  assert.equal(none.status, 200);
  const m = await latest();
  assert.equal(m.contact.name, "Jo Evans");
  assert.equal(m.agent.conflict_list_missing, true, "no list imported: staff are told conflicts weren't checked");
  assert.equal(m.agent.booking, null);
});
