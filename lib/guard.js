// Spam and abuse protection for anything that triggers an AI call (the website form now, the
// text line once it is live), so bots and repeat senders can't run up the bill.
//
//   - Honeypot: a form field people never see. Bots fill every field; a filled one is dropped.
//   - Rate limits: per sender (IP address, or phone number on the text line) per hour and per
//     day, plus one cap for the whole deployment per hour, so a bot spread over many addresses
//     still can't spend more than that.
//   - Junk filter: messages that are mostly links or have no words in them get no AI call.
//   - Repeats: the same enquiry sent again within 10 minutes (double click, refresh, a bot
//     looping) gets the earlier answer back instead of a new AI call.
//
// All of this is in memory, so it is per server instance and resets on restart. That is enough
// to stop casual abuse on a small site; a busy multi-firm service would keep these counts in a
// shared store (Redis or similar). The spend limit on the API key is the backstop either way.

import crypto from "node:crypto";

const HOUR = 3600_000;
const DAY = 24 * HOUR;

const limits = () => ({
  perHour: Number(process.env.RATE_LIMIT_PER_HOUR) || 20,
  perDay: Number(process.env.RATE_LIMIT_PER_DAY) || 60,
  globalPerHour: Number(process.env.AI_REQUESTS_PER_HOUR) || 300,
});

// key -> list of hit timestamps within the last day
const hits = new Map();
let globalHits = [];

function prune(now) {
  globalHits = globalHits.filter((t) => now - t < HOUR);
  // Keep memory bounded: drop senders with nothing in the last day.
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < DAY)) hits.delete(k);
}

export function clientIp(req) {
  return String(req.headers?.["x-forwarded-for"] || req.socket?.remoteAddress || "unknown").split(",")[0].trim();
}

// Counts one AI-using request from each sender key (e.g. "ip:1.2.3.4", "phone:+447...").
// Returns null if allowed, or a reason it was refused. A refused request is not counted.
export function checkRate(keys, now = Date.now()) {
  prune(now);
  const { perHour, perDay, globalPerHour } = limits();
  if (globalHits.length >= globalPerHour) return "busy";
  for (const key of keys) {
    const recent = (hits.get(key) || []).filter((t) => now - t < DAY);
    hits.set(key, recent);
    if (recent.filter((t) => now - t < HOUR).length >= perHour) return "sender_hourly";
    if (recent.length >= perDay) return "sender_daily";
  }
  for (const key of keys) hits.get(key).push(now);
  globalHits.push(now);
  return null;
}

// The website form has a hidden field (index.html, sent as "website"). People leave it empty;
// it is named oddly on the page so browsers don't autofill it.
export const isHoneypotFilled = (body) => typeof body?.website === "string" && body.website.trim() !== "";

// Messages that aren't worth an AI call: mostly links, or no real words. These are rare from
// real clients, and if one does happen they're told to call the office, so nobody is lost.
export function looksLikeJunk(text) {
  const t = String(text || "");
  const links = (t.match(/https?:\/\/|www\./gi) || []).length;
  if (links >= 3) return "too many links";
  const letters = (t.match(/\p{L}/gu) || []).length;
  if (t.length >= 20 && letters / t.length < 0.4) return "not enough words";
  if (!/\p{L}{2,}\s+\p{L}{2,}/u.test(t)) return "not enough words";
  return null;
}

// ---------- repeat enquiries ----------
const recentAnswers = new Map(); // hash -> { at, value }
const REPEAT_WINDOW = 10 * 60_000;

export const fingerprint = (...parts) =>
  crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");

export function recall(hash, now = Date.now()) {
  const hit = recentAnswers.get(hash);
  if (hit && now - hit.at < REPEAT_WINDOW) return hit.value;
  if (hit) recentAnswers.delete(hash);
  return null;
}

export function remember(hash, value, now = Date.now()) {
  if (recentAnswers.size > 500) {
    for (const [k, v] of recentAnswers) if (now - v.at >= REPEAT_WINDOW) recentAnswers.delete(k);
    if (recentAnswers.size > 500) recentAnswers.delete(recentAnswers.keys().next().value);
  }
  recentAnswers.set(hash, { at: now, value });
}

// For tests.
export function resetGuard() {
  hits.clear();
  globalHits = [];
  recentAnswers.clear();
}

export const REFUSAL_MESSAGES = {
  busy: "We're receiving a lot of enquiries right now. Please try again in a little while or call the office.",
  sender_hourly: "Too many enquiries from this connection. Please try again later or call the office.",
  sender_daily: "Too many enquiries from this connection today. Please call the office instead.",
  junk: "We couldn't read that enquiry. Please describe what has happened in your own words, or call the office.",
  honeypot: "Sorry, your enquiry couldn't be sent. Please call the office instead.",
};
