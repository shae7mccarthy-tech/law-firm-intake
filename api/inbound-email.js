// POST /api/inbound-email: live deployments only (see lib/live.js).
// A copy of each email to the firm's enquiries inbox, posted by the email provider.
// See lib/inbound.js for the providers, how the webhook is protected, and which emails are
// handled. A new enquiry goes through the same steps as a web enquiry (lib/intake.js), with no
// follow-up questions.
//
// Answers 200 once an email has been dealt with or skipped, 401 if the request can't be shown
// to come from the provider, and 500 only if nothing was saved, so the provider tries again.

import {
  verifySvix, verifyToken, normaliseInbound, fetchResendEmail, skipReason, enquiryFromEmail, contactFromEmail,
} from "../lib/inbound.js";
import { resolveLanguage } from "../lib/language.js";
import { withLive } from "../lib/live-gate.js";

const MAX_BYTES = 6_000_000;

// The exact bytes, because a signature can't be checked on re-serialised JSON. Read the
// request itself first; fall back to what the host already parsed (then only a token works).
async function rawBody(req) {
  if (typeof req.body !== "function" && req.readable && !req.readableEnded) {
    const chunks = [];
    let size = 0;
    for await (const c of req) { size += c.length; if (size > MAX_BYTES) throw Object.assign(new Error("Too large"), { status: 413 }); chunks.push(Buffer.from(c)); }
    if (size) return Buffer.concat(chunks).toString("utf8");
  }
  if (typeof req.body === "string") return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString("utf8");
  return req.body && typeof req.body === "object" ? JSON.stringify(req.body) : "";
}

// settings: the firm's settings. claim(id): false if this message was already handled.
// release(id): forget it again. tooMany(sender): over the hourly limit. take(enquiry): run it.
export function createHandler({ getSettings, claim, release, tooMany, take, fetchImpl }) {
  return async function handler(req, res) {
    if (req.method !== "POST") return send(res, 405, { error: "Use POST" });
    if (!process.env.INBOUND_SECRET && !process.env.RESEND_WEBHOOK_SECRET) {
      return send(res, 503, { error: "Inbound email is not set up (INBOUND_SECRET or RESEND_WEBHOOK_SECRET)." });
    }

    let raw;
    try { raw = await rawBody(req); } catch (err) { return send(res, err.status || 400, { error: "Could not read the request" }); }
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

    const skip = (reason) => {
      console.log(`Inbound email skipped: ${reason}`); // no address or subject in the logs
      return send(res, 200, { handled: false, reason });
    };
    const reason = skipReason(msg, { settings: await getSettings() });
    if (reason) return skip(reason);
    if (msg.message_id && !(await claim(msg.message_id))) return skip("duplicate (already handled)");
    if (await tooMany(msg.from)) return skip("too many emails from this sender in the last hour");

    const enquiry = enquiryFromEmail(msg);
    try {
      const out = await take({ enquiry, contact: contactFromEmail(msg), answers: [], language: resolveLanguage(undefined, enquiry), channel: "email" });
      return send(res, 200, { handled: true, ok: out.ok, outcome: out.agent?.outcome || "needs_review" });
    } catch (err) {
      console.error("Inbound email could not be saved:", err.message);
      if (msg.message_id) await release(msg.message_id).catch(() => {});
      return send(res, 500, { error: "Could not save the enquiry" });
    }
  };
}

// The demo has no inbox. In live mode lib/live.js answers this path before it gets here.
export default withLive((req, res) => send(res, 404, { error: "Not found" }));

function send(res, status, payload) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(payload));
}
