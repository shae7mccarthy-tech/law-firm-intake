// Staff login for a live deployment (DATABASE_URL set). Nothing here is used by the demo.
//
// - Passwords are hashed with scrypt (built into Node) and a random salt per person.
// - Two-factor authentication with an authenticator app (TOTP, RFC 6238: Google or Microsoft
//   Authenticator, 1Password and so on). Everyone sets it up at their first login; until they
//   do, their session can only reach the set-up screen. A code can't be used twice.
// - A login gives the browser a random session token in an HttpOnly cookie. Only a SHA-256
//   hash of the token is stored, so a copy of the database can't be used to log in.
// - Sessions last SESSION_HOURS (default 10, about a working day) and end on log out.
// - Wrong passwords and wrong codes are counted in the database: 8 for one email, or 30 from
//   one address, in 15 minutes locks that out until the 15 minutes are up.
// - Anything that changes data must come from this site's own pages (Origin check), on top
//   of the SameSite cookie, so another website can't act as a logged-in member of staff.

import { scryptSync, randomBytes, timingSafeEqual, createHash, createHmac } from "node:crypto";
import { q, rateCount, rateNote } from "./db.js";

const SESSION_HOURS = Math.min(Math.max(Number(process.env.SESSION_HOURS) || 10, 1), 24 * 14);
const COOKIE = "tenet_session";
const N = 16384, R = 8, P = 1, KEYLEN = 32;
export const MIN_PASSWORD = 12;
const ISSUER = "Tenet intake";

// ---------- passwords ----------
export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(String(password), salt, KEYLEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export function verifyPassword(password, stored) {
  const parts = String(stored || "").split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, salt, hash] = parts;
  const expected = Buffer.from(hash, "base64");
  const got = scryptSync(String(password), Buffer.from(salt, "base64"), expected.length, { N: Number(n), r: Number(r), p: Number(p) });
  return got.length === expected.length && timingSafeEqual(got, expected);
}

// The same work as a real check, for unknown emails, so response times don't reveal who has an account.
const DUMMY = hashPassword(randomBytes(12).toString("hex"));

export function passwordProblem(password) {
  const p = String(password || "");
  if (p.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (p.length > 200) return "That password is too long.";
  if (/^(.)\1+$/.test(p)) return "Choose a less predictable password.";
  return null;
}

// ---------- two-factor codes (TOTP) ----------
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function base32(buf) {
  let bits = 0, value = 0, out = "";
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function unbase32(s) {
  let bits = 0, value = 0;
  const out = [];
  for (const c of String(s).toUpperCase().replace(/[^A-Z2-7]/g, "")) {
    value = (value << 5) | B32.indexOf(c); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
export function totpAt(secret, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", unbase32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000)).padStart(6, "0");
}
const stepNow = (t = Date.now()) => Math.floor(t / 30_000);
// The step the code matches (allowing 30 seconds of clock drift either way), or null.
export function matchTotp(secret, code, t = Date.now()) {
  const c = String(code || "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(c) || !secret) return null;
  for (const d of [0, -1, 1]) {
    const s = stepNow(t) + d;
    const want = Buffer.from(totpAt(secret, s));
    if (timingSafeEqual(want, Buffer.from(c))) return s;
  }
  return null;
}
export const otpauthUri = (secret, email) =>
  `otpauth://totp/${encodeURIComponent(`${ISSUER}:${email}`)}?secret=${secret}&issuer=${encodeURIComponent(ISSUER)}&algorithm=SHA1&digits=6&period=30`;

// ---------- staff ----------
const clean = (email) => String(email || "").trim().toLowerCase();

export async function addStaff({ firmId, email, name, password, role = "staff" }) {
  const e = clean(email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Error("That email address doesn't look right.");
  if (!String(name || "").trim()) throw new Error("Give the person's name.");
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  if (!["staff", "admin"].includes(role)) throw new Error('Role must be "staff" or "admin".');
  const [r] = await q("INSERT INTO staff (firm_id, email, name, role, password_hash) VALUES ($1, $2, $3, $4, $5) RETURNING id",
    [firmId, e, String(name).trim().slice(0, 120), role, hashPassword(password)]);
  return r.id;
}

// A new password logs the person out everywhere. resetTwoFactor makes them set it up again.
export async function setPassword(email, password, { resetTwoFactor = false } = {}) {
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  const rows = await q(`UPDATE staff SET password_hash = $2${resetTwoFactor ? ", totp_secret = NULL, totp_enabled = false" : ""} WHERE email = $1 RETURNING id`, [clean(email), hashPassword(password)]);
  if (!rows.length) throw new Error("No one with that email.");
  await q("DELETE FROM sessions WHERE staff_id = $1", [rows[0].id]);
}

export async function setDisabled(email, disabled) {
  const rows = await q("UPDATE staff SET disabled = $2 WHERE email = $1 RETURNING id", [clean(email), !!disabled]);
  if (!rows.length) throw new Error("No one with that email.");
  if (disabled) await q("DELETE FROM sessions WHERE staff_id = $1", [rows[0].id]);
}

export async function listStaff(firmId) {
  return q("SELECT email, name, role, disabled, totp_enabled, created_at, last_login FROM staff WHERE firm_id = $1 ORDER BY name", [firmId]);
}

// ---------- slowing down guessing ----------
const WINDOW = 15 * 60;
async function lockedOut(email, ip) {
  return (await rateCount(`login:e:${email}`, WINDOW)) >= 8 || (await rateCount(`login:i:${ip}`, WINDOW)) >= 30;
}
async function noteFailure(email, ip) {
  await rateNote(`login:e:${email}`);
  await rateNote(`login:i:${ip}`);
}

// ---------- sessions ----------
const sha = (t) => createHash("sha256").update(t).digest("hex");

// Step 1: email and password, plus the six-digit code if two-factor is already set up.
// Returns { token, expires, staff, needs_setup } or { error, status } or { need_code: true }.
export async function login(email, password, code, ip) {
  const e = clean(email);
  if (await lockedOut(e, ip)) return { error: "Too many attempts. Please wait 15 minutes and try again.", status: 429 };
  const [row] = await q("SELECT id, firm_id, email, name, role, password_hash, disabled, totp_secret, totp_enabled, totp_last_step FROM staff WHERE email = $1", [e]);
  const ok = verifyPassword(password, row ? row.password_hash : DUMMY);
  if (!row || !ok || row.disabled) {
    await noteFailure(e, ip);
    return { error: "That email and password don't match.", status: 401 };
  }
  let mfa = false;
  if (row.totp_enabled) {
    if (!code) return { need_code: true, status: 401 };
    const step = matchTotp(row.totp_secret, code);
    if (step == null || step <= Number(row.totp_last_step)) {
      await noteFailure(e, ip);
      return { error: "That code isn't right. Use the current code from your authenticator app.", status: 401, need_code: true };
    }
    await q("UPDATE staff SET totp_last_step = $2 WHERE id = $1", [row.id, step]);
    mfa = true;
  }
  const token = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + SESSION_HOURS * 3600_000);
  await q("DELETE FROM sessions WHERE expires_at < now()");
  await q("INSERT INTO sessions (token_hash, staff_id, mfa_ok, expires_at, ip) VALUES ($1, $2, $3, $4, $5)", [sha(token), row.id, mfa, expires, String(ip || "").slice(0, 60)]);
  await q("UPDATE staff SET last_login = now() WHERE id = $1", [row.id]);
  return { token, expires, needs_setup: !row.totp_enabled, staff: { email: row.email, name: row.name, role: row.role, firm_id: row.firm_id } };
}

function readCookie(req, name) {
  for (const part of String(req.headers?.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

// The logged-in member of staff for this request, or null. mfa_ok is false until they've
// finished setting up two-factor; callers must only let such a session reach the set-up.
export async function currentStaff(req) {
  const token = readCookie(req, COOKIE);
  if (!token || token.length > 100) return null;
  const [row] = await q(`SELECT s.id, s.email, s.name, s.role, s.firm_id, s.totp_enabled, x.mfa_ok FROM sessions x JOIN staff s ON s.id = x.staff_id
    WHERE x.token_hash = $1 AND x.expires_at > now() AND NOT s.disabled`, [sha(token)]);
  if (!row) return null;
  return { id: row.id, email: row.email, name: row.name, role: row.role, firm_id: row.firm_id, mfa_ok: row.mfa_ok && row.totp_enabled };
}

// Two-factor set-up, step 1: a new secret for the app (kept until it's confirmed).
export async function startTwoFactor(staff) {
  const secret = base32(randomBytes(20));
  await q("UPDATE staff SET totp_secret = $2 WHERE id = $1 AND NOT totp_enabled", [staff.id, secret]);
  return { secret, uri: otpauthUri(secret, staff.email) };
}
// Step 2: the first code from the app proves it's set up. This session then counts as fully logged in.
export async function confirmTwoFactor(req, staff, code, ip) {
  if (await lockedOut(staff.email, ip)) return { error: "Too many attempts. Please wait 15 minutes and try again.", status: 429 };
  const [row] = await q("SELECT totp_secret, totp_enabled FROM staff WHERE id = $1", [staff.id]);
  if (!row?.totp_secret || row.totp_enabled) return { error: "Start the set-up again.", status: 400 };
  const step = matchTotp(row.totp_secret, code);
  if (step == null) { await noteFailure(staff.email, ip); return { error: "That code isn't right. Check the app and try the current code.", status: 400 }; }
  await q("UPDATE staff SET totp_enabled = true, totp_last_step = $2 WHERE id = $1", [staff.id, step]);
  await q("UPDATE sessions SET mfa_ok = true WHERE token_hash = $1", [sha(readCookie(req, COOKIE) || "")]);
  return { ok: true };
}

export async function logout(req) {
  const token = readCookie(req, COOKIE);
  if (token) await q("DELETE FROM sessions WHERE token_hash = $1", [sha(token)]);
}

const secure = (req) => process.env.COOKIE_SECURE === "0" ? false
  : process.env.COOKIE_SECURE === "1" || req.headers?.["x-forwarded-proto"] === "https" || !!req.socket?.encrypted;

export function sessionCookie(req, token, expires) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Expires=${expires.toUTCString()}${secure(req) ? "; Secure" : ""}`;
}
export function clearCookie(req) {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure(req) ? "; Secure" : ""}`;
}

// A request that changes something must come from this site. Browsers always send Origin on
// a cross-site POST, so a missing Origin means a non-browser client (curl, the tests), which
// can't carry someone's cookie by accident.
export function sameOrigin(req) {
  const origin = req.headers?.origin;
  if (!origin) return true;
  const host = req.headers?.["x-forwarded-host"] || req.headers?.host;
  try { return new URL(origin).host === host; } catch { return false; }
}

export function clientIp(req) {
  // Behind Vercel the real address is the first in X-Forwarded-For.
  return String(req.headers?.["x-forwarded-for"] || req.socket?.remoteAddress || "unknown").split(",")[0].trim();
}
