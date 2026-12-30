// Live mode: what changes when DATABASE_URL is set. server.js asks handle() first for every
// request; anything it doesn't deal with falls through to the demo's own routes unchanged.
//
// In live mode:
// - The back office (/firm) needs a staff login with two-factor. Its data comes from the
//   database instead of the browser (see LiveStorage in firm-shared.js), and its simulated
//   clocks and demo buttons are switched off: the agents run on the real clock (lib/scheduler.js).
// - The public form (/) still works without a login, but only gets back the thank-you
//   details. The fee-earner note, conflict check and agent trail are recorded in the
//   database for staff, never sent to the person who filled in the form.
// - The agent never emails a client by itself: each message waits for a member of staff to
//   approve it (lib/approvals.js).
// - Settings, connections and the diary are read from the database on the server, so nothing
//   a browser sends can change them. The agents' dates are the real date.
// - The phone demo and the "Simulate" morning are off, so made-up enquiries can't reach real data.
// - The same form can sit on the firm's own website (embed.html, embed.js), and a copy of each
//   email to its enquiries inbox can come in through /api/inbound-email.
// - Public rate limits are kept in the database, so they hold across restarts and instances.

import { timingSafeEqual, createHash } from "node:crypto";
import { openDb, getState, getAllState, putState, updateState, stateVersions, audit, rateHit, recentRuns, getConflicts, claimRun, q, STATE_KEYS } from "./db.js";
import { useConflictRecords } from "./tools.js";
import { currentStaff, login, logout, sessionCookie, clearCookie, sameOrigin, clientIp, startTwoFactor, confirmTwoFactor } from "./auth.js";
import { runDue, londonStamp } from "./scheduler.js";
import { FIRM } from "./firm.js";
import { cleanSettings } from "./settings.js";
import { takeEnquiry, aiReady } from "./intake.js";
import { clientAssessment, clientResult } from "./channels.js";
import { listMessages, approveMessage, declineMessage } from "./approvals.js";
import { isEmailAddress } from "./notify.js";
import { todayInLondon } from "./documents.js";

const FIRM_ID = FIRM.id;
const PUBLIC_LIMIT = Number(process.env.RATE_LIMIT_PER_HOUR) || 20;

// ---------- small helpers ----------
function send(res, status, payload, headers = {}) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(payload));
  return true;
}
function redirect(res, to) {
  res.statusCode = 302;
  res.setHeader("Location", to);
  res.end();
  return true;
}
async function readJson(req) {
  if (req.body && typeof req.body === "object") return req.body;
  let raw = typeof req.body === "string" ? req.body : "";
  if (!raw) for await (const chunk of req) { raw += chunk; if (raw.length > 6_000_000) throw Object.assign(new Error("Too large"), { status: 413 }); }
  return raw ? JSON.parse(raw) : {};
}
// Safe to put inside a <script> tag.
const scriptJson = (v) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
// Put a small script in the page's <head>, so it runs before any of the page's own scripts.
function inject(html, script) {
  return html.replace("</head>", () => `<script>${script}</script>\n</head>`); // a function, so "$" in the data is never treated as a pattern
}
function page(res, html, { embed = false } = {}) {
  res.statusCode = 200;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  // Only the enquiry form can be shown inside another website, and only on the firm's own:
  // EMBED_ALLOWED_ORIGINS, space-separated (e.g. "https://www.harbourandco.co.uk").
  if (embed) res.setHeader("Content-Security-Policy", `frame-ancestors 'self' ${(process.env.EMBED_ALLOWED_ORIGINS || "").trim()}`.trim());
  else res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  res.end(html);
  return true;
}
// The API files' own handlers. Loaded on first use (they import lib/live-gate.js, which loads this file).
let apiHandlers = null;
async function handlersFor() {
  if (!apiHandlers) {
    const [triage, documents, pipeline, updates] = await Promise.all(["triage", "documents", "pipeline", "updates"].map((n) => import(`../api/${n}.js`).then((m) => m.default)));
    apiHandlers = { triage, documents, pipeline, updates };
  }
  return apiHandlers;
}

// Run one of the demo's API handlers and keep its answer instead of sending it. liveChecked
// tells lib/live-gate.js this request has already been through handle().
async function capture(handler, req, body) {
  const out = { statusCode: 200, headers: {}, body: "" };
  const fake = { setHeader: (k, v) => { out.headers[k] = v; }, end: (b) => { out.body = b; }, get statusCode() { return out.statusCode; }, set statusCode(v) { out.statusCode = v; } };
  await handler({ method: "POST", headers: req.headers, socket: req.socket, body, liveChecked: true }, fake);
  let json = {};
  try { json = JSON.parse(out.body || "{}"); } catch {}
  return { status: out.statusCode, json };
}
const isStaffPath = (p) => ["/api/documents", "/api/pipeline", "/api/updates", "/api/state", "/api/approvals"].includes(p);

// What the stored diary looks like to the agent (the same shape the demo sends).
const diaryPayload = (firm) => (firm?.entries || []).map(({ area, slot_id, kind }) => ({ area, slot_id, kind }));

// The firm's conflict list, from the database (never from the firm's folder, which is in git).
// Read again at most once a minute, so a new import is used within a minute.
const CONFLICT_CACHE_MS = Number(process.env.CONFLICT_CACHE_MS ?? 60_000);
let conflictCache = { at: 0, records: null };
async function loadConflicts() {
  if (Date.now() - conflictCache.at > CONFLICT_CACHE_MS) {
    const row = await getConflicts(FIRM_ID);
    conflictCache = { at: Date.now(), records: row ? row.records : null };
  }
  useConflictRecords(conflictCache.records);
  return conflictCache.records;
}
export function forgetConflictCache() { conflictCache = { at: 0, records: null }; }

// The firm's own settings and connections, from the database, never from a browser.
async function storedSetup() {
  const [s, i] = await Promise.all([getState(FIRM_ID, "settings"), getState(FIRM_ID, "integrations")]);
  const conn = i.data || {};
  return { settings: s.data || undefined, integrations: { diary: conn.diary || null, case: conn.case || null, crm: conn.crm || null } };
}

// Run a real enquiry with the firm's stored conflict list, settings and diary.
async function take(enquiry, setup) {
  const [st, firm] = await Promise.all([setup || storedSetup(), getState(FIRM_ID, "firm"), loadConflicts()]);
  return takeEnquiry({ ...enquiry, firmId: FIRM_ID, settings: st.settings, integrations: st.integrations, diary: diaryPayload(firm.data) });
}

const MAX_PER_SENDER = 5; // emails an hour
const hash = (s) => createHash("sha256").update(String(s)).digest("hex").slice(0, 32); // no addresses in rate_hits or agent_runs
let inbound = null;
async function inboundHandler() {
  if (!inbound) {
    const { createHandler } = await import("../api/inbound-email.js");
    inbound = createHandler({
      getSettings: async () => cleanSettings((await storedSetup()).settings).settings,
      claim: (id) => claimRun(FIRM_ID, "inbound", hash(id)),
      release: (id) => q("DELETE FROM agent_runs WHERE firm_id = $1 AND agent = 'inbound' AND slot = $2", [FIRM_ID, hash(id)]),
      tooMany: (from) => rateHit(`inbound:${hash(from)}`, MAX_PER_SENDER, 3600),
      take: (enquiry) => take(enquiry),
    });
  }
  return inbound;
}

// ---------- the request gate ----------
// Returns true if it answered the request.
// readFile (pages by name) is given by server.js; the API functions on Vercel never serve pages.
export async function handle(req, res, { readFile = null } = {}) {
  await openDb();
  const handlers = await handlersFor();
  const path = req.url.split("?")[0];

  // ----- pages -----
  if (readFile && req.method === "GET" && (path === "/login" || path === "/login.html")) return page(res, readFile("login"));
  if (readFile && req.method === "GET" && ["/phone", "/phone.html"].includes(path)) return redirect(res, "/firm");
  if (readFile && req.method === "GET" && ["/firm", "/firm.html"].includes(path)) {
    const staff = await currentStaff(req);
    if (!staff || staff.firm_id !== FIRM_ID) return redirect(res, "/login");
    if (!staff.mfa_ok) return redirect(res, "/login?setup=1");
    const state = await getAllState(FIRM_ID);
    return page(res, inject(readFile("firm"), `window.__LIVE__ = ${scriptJson({ staff: { name: staff.name, email: staff.email, role: staff.role }, keys: STATE_KEYS, state })};`));
  }
  if (readFile && req.method === "GET" && ["/", "/index.html"].includes(path)) {
    return page(res, inject(readFile("index"), "window.__LIVE_PUBLIC__ = true;"));
  }
  if (readFile && req.method === "GET" && ["/embed", "/embed.html"].includes(path)) return page(res, readFile("embed"), { embed: true });
  if (path === "/api/health") return send(res, 200, { ok: true, live: true, ai: aiReady(), firm: FIRM_ID, time: londonStamp() });

  // ----- the scheduler (Vercel Cron, or any scheduler that can send a header) -----
  if (path === "/api/cron") {
    const secret = process.env.CRON_SECRET || "";
    const given = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (!secret) return send(res, 503, { error: "Set CRON_SECRET to use the scheduler." });
    const a = Buffer.from(given), b = Buffer.from(secret);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return send(res, 401, { error: "Not allowed" });
    return send(res, 200, await runDue());
  }

  // ----- the enquiries inbox (the email provider's webhook, checked by its own secret) -----
  if (path === "/api/inbound-email") { await (await inboundHandler())(req, res); return true; }

  if (!path.startsWith("/api/")) return false;
  if (req.method !== "POST") return send(res, 405, { error: "Use POST" });
  if (!sameOrigin(req)) return send(res, 403, { error: "Not allowed from another site." });

  let body;
  try { body = await readJson(req); } catch (err) { return send(res, err.status || 400, { error: err.status === 413 ? "Too much data." : "Invalid JSON" }); }
  const ip = clientIp(req);

  // ----- logging in -----
  if (path === "/api/auth") {
    if (body.action === "login") {
      const r = await login(body.email, body.password, body.code, ip);
      if (r.error || r.need_code) {
        if (r.error) await audit(FIRM_ID, String(body.email || "").slice(0, 200).toLowerCase() || "unknown", "login_failed", { ip });
        return send(res, r.status || 401, { error: r.error, need_code: !!r.need_code });
      }
      await audit(FIRM_ID, r.staff.email, "login", { ip, two_factor: !r.needs_setup });
      return send(res, 200, { ok: true, needs_setup: r.needs_setup, staff: { name: r.staff.name } }, { "Set-Cookie": sessionCookie(req, r.token, r.expires) });
    }
    if (body.action === "logout") {
      const staff = await currentStaff(req);
      await logout(req);
      if (staff) await audit(FIRM_ID, staff.email, "logout");
      return send(res, 200, { ok: true }, { "Set-Cookie": clearCookie(req) });
    }
    const staff = await currentStaff(req);
    if (!staff) return send(res, 401, { error: "Please log in." });
    if (body.action === "me") return send(res, 200, { staff: { name: staff.name, email: staff.email, role: staff.role }, two_factor: staff.mfa_ok });
    if (body.action === "setup_start") {
      if (staff.mfa_ok) return send(res, 400, { error: "Two-factor is already set up." });
      return send(res, 200, await startTwoFactor(staff));
    }
    if (body.action === "setup_confirm") {
      const r = await confirmTwoFactor(req, staff, body.code, ip);
      if (r.error) return send(res, r.status, { error: r.error });
      await audit(FIRM_ID, staff.email, "two_factor_set_up");
      return send(res, 200, { ok: true });
    }
    return send(res, 400, { error: "Unknown action" });
  }

  // ----- staff-only APIs -----
  let staff = null;
  const needStaff = async () => {
    staff = await currentStaff(req);
    return staff && staff.mfa_ok && staff.firm_id === FIRM_ID;
  };
  if (isStaffPath(path) && !(await needStaff())) return send(res, 401, { error: "Please log in again.", login: true });

  if (path === "/api/state") {
    if (body.action === "versions") return send(res, 200, { versions: await stateVersions(FIRM_ID) });
    if (body.action === "get") return send(res, 200, { state: await getAllState(FIRM_ID) });
    if (body.action === "put") {
      if (!(body.key in STATE_KEYS)) return send(res, 400, { error: "Unknown section" });
      try {
        const r = await putState(FIRM_ID, body.key, body.data ?? null, body.version, staff.email);
        if (r.conflict) return send(res, 409, { error: "Someone else (or a scheduled agent) changed this since you loaded it.", current: { data: r.data, version: r.version } });
        await audit(FIRM_ID, staff.email, "save", { section: body.key, version: r.version });
        return send(res, 200, { version: r.version });
      } catch (err) {
        return send(res, err.status || 500, { error: err.status === 413 ? "Too much data to save." : "Couldn't save." });
      }
    }
    if (body.action === "runs") return send(res, 200, { runs: await recentRuns(FIRM_ID) });
    return send(res, 400, { error: "Unknown action" });
  }

  // ----- client messages waiting for approval -----
  if (path === "/api/approvals") {
    if (body.action === "list") return send(res, 200, await listMessages(FIRM_ID));
    const act = { approve: approveMessage, decline: declineMessage }[body.action];
    if (!act) return send(res, 400, { error: "Unknown action" });
    if (!/^[0-9a-f-]{36}$/i.test(String(body.id))) return send(res, 400, { error: "Unknown message" });
    const { status, ...out } = await act(FIRM_ID, body.id, staff.email);
    return send(res, status, out);
  }

  if (["/api/documents", "/api/pipeline", "/api/updates"].includes(path)) {
    if ((path === "/api/pipeline" && body.action === "run") || (path !== "/api/pipeline" && body.action === "day")) {
      return send(res, 403, { error: "In the live system the agents run on a schedule, not from the browser." });
    }
    const st = await storedSetup();
    const real = { ...body, settings: st.settings, integrations: st.integrations };
    if (path === "/api/pipeline") real.now = londonStamp();
    else real.date = todayInLondon();
    const handler = handlers[path.slice(5)];
    const r = await capture(handler, req, real);
    if (body.action && body.action !== "catalogue" && body.action !== "report" && r.status < 400) {
      await audit(FIRM_ID, staff.email, `${path.slice(5)}:${body.action}`, { op: body.op || undefined, id: body.file?.id || body.lead?.id || body.id || undefined });
    }
    if (body.action === "catalogue") r.json.live = true;
    return send(res, r.status, r.json);
  }

  if (path === "/api/triage") {
    const action = body.action;
    const conflictList = await loadConflicts();
    if (action === "simulate") return send(res, 403, { error: "Simulations are off in the live system." });
    if (["settings", "integrations"].includes(action) && !(await needStaff())) return send(res, 401, { error: "Please log in again.", login: true });
    const st = await storedSetup();

    if (action === "firm") {
      const isStaff = await needStaff();
      const r = await capture(handlers.triage, req, { action, settings: st.settings });
      if (r.json.firm) {
        if (isStaff) r.json.firm.conflict_records = conflictList || [];
        else delete r.json.firm.conflict_records; // never shown to the public
      }
      r.json.live = true;
      return send(res, r.status, r.json);
    }
    if (action === "settings") {
      // A draft from the Settings tab is checked as sent (preview); saving goes through /api/state.
      const r = await capture(handlers.triage, req, { ...body, settings: body.settings === undefined ? st.settings : body.settings });
      return send(res, r.status, r.json);
    }
    if (action === "integrations") {
      const r = await capture(handlers.triage, req, body);
      return send(res, r.status, r.json);
    }

    // The public form: assess, submit, and the missed-call text.
    // Spam trap: a hidden field that people never see and bots fill in. Pretend it worked.
    if (action === "submit" && String(body.website || "").trim()) return send(res, 200, { live: true, received: true, result: null });
    if (["assess", "submit"].includes(action) && (await rateHit(`public:${ip}`, PUBLIC_LIMIT, 3600))) {
      return send(res, 429, { error: "Too many enquiries from this connection. Please try again later or call the office." });
    }
    if (action === "submit") {
      const contact = {
        name: String(body.contact?.name || "").trim().slice(0, 120), email: String(body.contact?.email || "").trim().slice(0, 200), phone: String(body.contact?.phone || "").trim().slice(0, 40),
      };
      const enquiry = String(body.enquiry || "").trim().slice(0, 4000);
      if (enquiry.length < 10) return send(res, 400, { error: "Please tell us a little more about your enquiry." });
      if (!contact.name || !isEmailAddress(contact.email)) return send(res, 400, { error: "Please give your name and a valid email address." });
      const answers = (Array.isArray(body.answers) ? body.answers : []).slice(0, 3).map((a) => ({ question: String(a?.question || "").slice(0, 300), answer: String(a?.answer || "").slice(0, 1000) }));
      const out = await take({ enquiry, contact, answers, language: body.language === "cy" ? "cy" : undefined, channel: "web" }, st);
      // Only what the thank-you message needs. If the triage failed, staff have the enquiry
      // and have been emailed, so the client is simply told it arrived.
      return send(res, 200, { live: true, received: true, result: out.ok ? clientResult(out.summary, out.agent, out.settings) : null });
    }
    if (action === "assess" || action === "missed_call") {
      const r = action === "assess" && !aiReady() ? { status: 503, json: {} } : await capture(handlers.triage, req, { ...body, settings: st.settings });
      // The questions are a nice-to-have. If the AI is down, skip them so the form carries on
      // and the enquiry still reaches the firm.
      if (action === "assess" && r.status >= 500) return send(res, 200, { assessment: { follow_up_questions: [], safety_message: null, out_of_scope: false, language: body.language === "cy" ? "cy" : "en" } });
      if (r.json.assessment) r.json.assessment = clientAssessment(r.json.assessment); // the reasons are for staff
      return send(res, r.status, r.json);
    }
    return send(res, 400, { error: "Unknown action" });
  }
  return false;
}
