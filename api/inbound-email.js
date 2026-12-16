// POST /api/inbound-email
// A copy of each email to the firm's enquiries inbox, posted by the email provider.
// See lib/inbound.js for the providers, how the webhook is protected, and which emails are
// handled. A new enquiry goes through the same triage, note and agent as a web enquiry
// (lib/intake.js), with no follow-up questions, and staff get a copy with the outcome.
//
// Always answers 200 once the request is authentic, even when it skips the email or the
// processing fails (staff are emailed in that case), so the provider doesn't retry and cause
// a second acknowledgement. Answers 401 if the request can't be shown to come from the provider.

import {
  verifySvix, verifyToken, normaliseInbound, fetchResendEmail, skipReason,
  enquiryFromEmail, contactFromEmail, createMemory,
} from "../lib/inbound.js";
import { processEnquiry } from "../lib/intake.js";
import { cleanSettings } from "../lib/settings.js";
import { resolveLanguage } from "../lib/language.js";

const memory = createMemory();
const TIME_BUDGET_MS = 50_000;

async function rawBody(req) {
  if (typeof req.body === "string") return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString("utf8");
  let raw = "";
  if (req.readable) for await (const chunk of req) raw += chunk;
  // Some hosts parse JSON before we see it. A signature can't be checked on re-serialised
  // JSON, but a token can.
  if (!raw && req.body && typeof req.body === "object") return JSON.stringify(req.body);
  return raw;
}

// For tests: inject the agent model and Resend fetch.
export function createHandler({ agentModel, fetchImpl, mem = memory } = {}) {
  return async function handler(req, res) {
    const started = Date.now();
    if (req.method !== "POST") return send(res, 405, { error: "Use POST" });
    if (!process.env.INBOUND_SECRET && !process.env.RESEND_WEBHOOK_SECRET) {
      return send(res, 503, { error: "Inbound email is not set up (INBOUND_SECRET or RESEND_WEBHOOK_SECRET)." });
    }

    const raw = await rawBody(req);
    const h = req.headers || {};
    const svix = h["svix-signature"] ? verifySvix({
      secret: process.env.RESEND_WEBHOOK_SECRET, id: h["svix-id"], timestamp: h["svix-timestamp"], signature: h["svix-signature"], body: raw,
    }) : false;
    const token = verifyToken({ url: req.url, authorization: h.authorization, secret: process.env.INBOUND_SECRET });
    if (!svix && !token) return send(res, 401, { error: "Not authorised" });

    let payload;
    try { payload = JSON.parse(raw || "{}"); } catch { return send(res, 400, { error: "Invalid JSON" }); }

    let msg;
    try {
      if (payload.type === "email.received" && payload.data?.email_id) {
        msg = normaliseInbound({ ...payload.data, ...(await fetchResendEmail(payload.data.email_id, fetchImpl ? { fetchImpl } : {})) });
      } else if (payload.type && payload.type !== "email.received") {
        return send(res, 200, { handled: false, reason: `ignored event ${payload.type}` });
      } else {
        msg = normaliseInbound(payload);
      }
    } catch (err) {
      console.error("Inbound email could not be read:", err.message);
      // 500 so the provider retries: we haven't done anything yet, and the body may load next time.
      return send(res, 500, { error: "Could not read the email" });
    }

    const { settings } = cleanSettings(undefined);
    const reason = skipReason(msg, { settings, seen: mem.seen, senderCount: mem.countSender(msg.from) });
    if (reason) {
      console.log(`Inbound email skipped (${reason}): ${msg.message_id || "(no id)"}`);
      return send(res, 200, { handled: false, reason });
    }
    mem.remember(msg.message_id);
    mem.noteSender(msg.from);

    const enquiry = enquiryFromEmail(msg);
    const contact = contactFromEmail(msg);
    const out = await processEnquiry(
      { enquiry, contact, answers: [], language: resolveLanguage(undefined, enquiry), channel: "email", subject: msg.subject, deadline: started + TIME_BUDGET_MS },
      { agentModel },
    );
    return send(res, 200, {
      handled: true,
      ok: out.ok,
      outcome: out.agent?.outcome || "needs_review",
      staff_copy: out.staff_copy?.sent ? "sent" : out.staff_copy?.held ? "held" : out.staff_copy?.simulated ? "simulated" : `failed: ${out.staff_copy?.error}`,
    });
  };
}

export default createHandler();

function send(res, status, payload) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(payload));
}
