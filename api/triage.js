// POST /api/triage
// { action: "assess", enquiry }                                   -> { assessment, demo }
// { action: "summarise", enquiry, answers, contact, assessment }  -> { summary, sheet, demo }
// Works as a Vercel serverless function and with the local server.js.

import { assessEnquiry, summariseEnquiry, isDemoMode } from "../lib/triage.js";
import { logToSheet } from "../lib/sheet.js";

const MAX_ENQUIRY = 4000;
const MAX_ANSWER = 1000;

// Best-effort rate limit so a public demo can't run up the API bill.
// In-memory, so it resets when the serverless instance restarts. A real deployment would use Redis or similar.
const RATE_LIMIT = Number(process.env.RATE_LIMIT_PER_HOUR) || 20;
const hits = new Map();

function rateLimited(req) {
  const ip = String(req.headers?.["x-forwarded-for"] || req.socket?.remoteAddress || "unknown").split(",")[0].trim();
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < 3600_000);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > RATE_LIMIT;
}

export default async function handler(req, res) {
  if (req.method !== "POST") return send(res, 405, { error: "Use POST" });
  if (rateLimited(req)) {
    return send(res, 429, { error: "Too many enquiries from this connection. Please try again later or call the office." });
  }

  let body = req.body;
  try {
    if (typeof body === "string") body = JSON.parse(body || "{}");
  } catch {
    return send(res, 400, { error: "Invalid JSON" });
  }
  body = body || {};

  const enquiry = String(body.enquiry || "").trim().slice(0, MAX_ENQUIRY);
  if (enquiry.length < 10) {
    return send(res, 400, { error: "Please tell us a little more about your enquiry." });
  }

  try {
    if (body.action === "assess") {
      const assessment = await assessEnquiry(enquiry);
      return send(res, 200, { assessment, demo: isDemoMode() });
    }

    if (body.action === "summarise") {
      const answers = (Array.isArray(body.answers) ? body.answers : [])
        .slice(0, 3)
        .map((a) => ({
          question: String(a?.question || "").slice(0, 300),
          answer: String(a?.answer || "").slice(0, MAX_ANSWER),
        }));
      const contact = {
        name: String(body.contact?.name || "").slice(0, 120),
        email: String(body.contact?.email || "").slice(0, 200),
        phone: String(body.contact?.phone || "").slice(0, 40),
      };
      const summary = await summariseEnquiry({
        enquiry,
        answers,
        contact,
        assessment: body.assessment,
      });
      const sheet = await logToSheet({ contact, enquiry, summary });
      return send(res, 200, { summary, sheet, demo: isDemoMode() });
    }

    return send(res, 400, { error: "Unknown action" });
  } catch (err) {
    console.error(err);
    return send(res, 500, { error: "Sorry, something went wrong. Please call the office instead." });
  }
}

function send(res, status, payload) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(payload));
}
