// Enquiries that arrive by email.
//
// The firm keeps its own enquiries inbox (Outlook / Microsoft 365, Gmail, anything). It adds a
// rule that sends a COPY of each new message to an inbound address at an email provider, and
// the provider posts it to /api/inbound-email. The original stays in the firm's inbox, so
// staff can always see everything and nothing depends on this system to be kept.
//
// Supported providers (pick one):
//   - Postmark inbound: posts the whole message as JSON. Protect the webhook URL with
//     ?token=INBOUND_SECRET (or basic auth with that as the password).
//   - Resend inbound: posts an "email.received" event signed with Svix; the body is then
//     fetched from Resend's API. Set RESEND_WEBHOOK_SECRET (whsec_...) and RESEND_API_KEY.
//   - Anything else: post { from, from_name, subject, text, message_id, in_reply_to, headers }
//     with ?token=INBOUND_SECRET.
//
// Not every email to the inbox is a new enquiry. This file decides, in code, which ones the
// agent handles. Everything it skips stays in the firm's inbox for staff, untouched:
//   - automatic mail: out-of-office replies, bounces, mailing lists, no-reply senders
//   - mail from the firm itself or from this system (so it can never answer itself in a loop)
//   - replies to an existing conversation: a person should pick those up, not the agent
//   - the same message twice (providers retry), and more than a few from one sender an hour

import crypto from "node:crypto";
import { isEmailAddress } from "./notify.js";

const MAX_TEXT = 4000;

// ---------- authentication ----------

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// Svix signatures (used by Resend): base64 HMAC-SHA256 of "id.timestamp.body", keyed with the
// base64 part of the whsec_ secret. The header holds one or more "v1,<signature>".
export function verifySvix({ secret, id, timestamp, signature, body, now = Date.now() }) {
  if (!secret || !id || !timestamp || !signature) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > 300) return false; // replay window: 5 minutes
  const key = Buffer.from(String(secret).replace(/^whsec_/, ""), "base64");
  const expected = crypto.createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
  return String(signature).split(" ").some((part) => {
    const [version, sig] = part.split(",");
    return version === "v1" && sig && safeEqual(sig, expected);
  });
}

// Shared secret for Postmark and generic posts: ?token=... or basic auth password.
export function verifyToken({ url = "", authorization = "", secret }) {
  if (!secret) return false;
  const token = new URL(url, "http://x").searchParams.get("token");
  if (token && safeEqual(token, secret)) return true;
  const m = String(authorization).match(/^Basic\s+(.+)$/i);
  if (m) {
    const pass = Buffer.from(m[1], "base64").toString("utf8").split(":").slice(1).join(":");
    if (pass && safeEqual(pass, secret)) return true;
  }
  return false;
}

// ---------- parsing ----------

// Headers come as [{Name, Value}] (Postmark), an object (Resend), or not at all.
export function headerMap(raw) {
  const out = {};
  if (Array.isArray(raw)) for (const h of raw) { if (h?.Name) out[String(h.Name).toLowerCase()] = String(h.Value ?? ""); }
  else if (raw && typeof raw === "object") for (const [k, v] of Object.entries(raw)) out[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : String(v ?? "");
  return out;
}

// "Sam Jones <sam@example.com>" -> { name, email }
export function parseAddress(raw) {
  const s = String(raw || "").trim();
  const m = s.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  if (m) return { name: m[1].trim(), email: m[2].trim().toLowerCase() };
  return { name: "", email: s.toLowerCase() };
}

// Plain text from HTML, for providers that only give HTML.
export function htmlToText(html) {
  return String(html || "")
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ").replace(/\n\s*\n\s*\n+/g, "\n\n").trim();
}

// Keep what the person wrote: drop quoted earlier messages, forwarded-message wrappers'
// clutter, signatures and phone-app footers. Conservative: if in doubt, keep the text.
export function cleanBody(text) {
  let t = String(text || "").replace(/\r\n?/g, "\n");
  const cut = [
    /^On .{0,200}wrote:\s*$/m,                    // Gmail, Apple Mail
    /^-{2,}\s*Original Message\s*-{2,}/im,         // Outlook
    /^From:\s.+\n(Sent|Date):\s.+/m,               // Outlook reply header
    /^Ar .{0,200}ysgrifennodd.*:\s*$/m,            // Welsh Gmail ("Ar ... ysgrifennodd ...:")
    /^-- \s*$/m,                                   // signature separator
    /^Sent from my (iPhone|iPad|Android|Samsung|mobile)/im,
    /^Get Outlook for (iOS|Android)/im,
  ];
  for (const re of cut) {
    const m = t.match(re);
    if (m && m.index > 20) t = t.slice(0, m.index);
  }
  t = t.split("\n").filter((l) => !/^\s*>/.test(l)).join("\n");
  return t.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, MAX_TEXT);
}

// A UK phone number in the text, if they gave one.
export function findPhone(text) {
  const m = String(text || "").match(/(?:\+44\s?\(?0?\)?\s?|\b0)(?:\d[\s-]?){9,10}\b/);
  return m ? m[0].replace(/\s+/g, " ").trim().slice(0, 40) : "";
}

// Turn a provider's payload into one shape.
export function normaliseInbound(payload) {
  const p = payload || {};
  // Postmark
  if (p.FromFull || p.TextBody !== undefined || p.MessageID) {
    const headers = headerMap(p.Headers);
    const from = p.FromFull?.Email ? { name: p.FromFull.Name || p.FromName || "", email: String(p.FromFull.Email).toLowerCase() } : parseAddress(p.From);
    return {
      provider: "postmark",
      from: from.email, from_name: from.name || p.FromName || "",
      to: String(p.OriginalRecipient || p.To || ""),
      subject: String(p.Subject || ""),
      text: p.TextBody || htmlToText(p.HtmlBody),
      message_id: headers["message-id"] || p.MessageID || "",
      in_reply_to: headers["in-reply-to"] || "",
      references: headers["references"] || "",
      headers,
    };
  }
  // Resend (after fetching the full email) or the generic shape
  const headers = headerMap(p.headers);
  const from = parseAddress(p.from);
  const fromHeader = parseAddress(headers.from || "");
  return {
    provider: p.provider || "generic",
    from: from.email, from_name: p.from_name || from.name || fromHeader.name || "",
    to: Array.isArray(p.to) ? p.to.join(", ") : String(p.to || ""),
    subject: String(p.subject || ""),
    text: p.text || htmlToText(p.html),
    message_id: p.message_id || headers["message-id"] || "",
    in_reply_to: p.in_reply_to || headers["in-reply-to"] || "",
    references: p.references || headers["references"] || "",
    headers,
  };
}

// Resend's webhook only carries the envelope; the body comes from its API.
export async function fetchResendEmail(emailId, { fetchImpl = fetch } = {}) {
  const res = await fetchImpl(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`, {
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` },
  });
  if (!res.ok) throw new Error(`Resend returned ${res.status} for received email ${emailId}`);
  return { ...(await res.json()), provider: "resend" };
}

// ---------- which emails the agent handles ----------

// Any local part containing these (so "forwarding-noreply@google.com", Gmail's forwarding
// confirmation, is skipped too: read its code in the provider's inbound log instead).
const NO_REPLY = /^[^@]*(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounces?|notifications?)[^@]*@/i;
const domainOf = (addr) => String(addr || "").split("@")[1]?.toLowerCase() || "";

// The firm's own domains (its staff, and the address this system sends from).
export function ownDomains(settings) {
  const list = [
    process.env.EMAIL_FROM, process.env.EMAIL_REPLY_TO, settings?.supervisor?.email,
    ...(settings?.practice_areas || []).map((a) => a.email),
  ].map((a) => domainOf(parseAddress(a).email)).filter((d) => d && !/\.example$/.test(d));
  for (const d of String(process.env.FIRM_EMAIL_DOMAINS || "").split(",")) if (d.trim()) list.push(d.trim().toLowerCase());
  return [...new Set(list)];
}

// Returns null if the agent should handle it, or why not.
export function skipReason(msg, { settings, seen, senderCount = 0, maxPerSenderPerHour = 5 } = {}) {
  const h = msg.headers || {};
  if (!isEmailAddress(msg.from)) return "no valid sender address";
  if (NO_REPLY.test(msg.from)) return "automatic sender (no-reply, bounce or notification)";
  const auto = (h["auto-submitted"] || "").toLowerCase();
  if (auto && auto !== "no") return "automatic reply (Auto-Submitted)";
  if (h["x-autoreply"] || h["x-autorespond"] || /^(auto|bulk|junk|list)$/i.test(h["precedence"] || "")) return "automatic or bulk mail";
  if (h["list-id"] || h["list-unsubscribe"]) return "mailing list or newsletter";
  if (/^(automatic reply|auto(matic)?[- ]?reply|out of (the )?office|ateb awtomatig|undeliverable|delivery status notification|mail delivery failed)/i.test(msg.subject)) return "automatic reply (subject)";
  if (ownDomains(settings).includes(domainOf(msg.from))) return "sent by the firm itself";
  if (msg.in_reply_to || msg.references || /^\s*(re|aw|ate[bd])\s*:/i.test(msg.subject)) return "reply to an existing conversation: left for staff";
  if (msg.message_id && seen?.has(msg.message_id)) return "duplicate (already handled)";
  if (senderCount >= maxPerSenderPerHour) return "too many emails from this sender in the last hour";
  if (cleanBody(msg.text).length < 10) return "no message text";
  return null;
}

// The enquiry the agent sees: subject and the cleaned body.
export function enquiryFromEmail(msg) {
  const body = cleanBody(msg.text);
  const subject = msg.subject.replace(/^\s*(fw|fwd|ym)\s*:\s*/i, "").trim();
  const generic = /^(enquiry|inquiry|query|question|help|hello|hi|contact|website enquiry|ymholiad)?\s*$/i.test(subject);
  return (generic ? body : `${subject}\n\n${body}`).slice(0, MAX_TEXT);
}

export function contactFromEmail(msg) {
  return {
    name: String(msg.from_name || "").replace(/[<>"]/g, "").trim().slice(0, 120),
    email: msg.from.slice(0, 200),
    phone: findPhone(msg.text),
  };
}

// Remembers message ids and sender counts. In memory, so it only lasts as long as the server
// instance: a database would make it permanent. A provider retry after a restart could mean a
// second acknowledgement; it can't mean a second booking, because live mode doesn't book.
export function createMemory({ max = 2000 } = {}) {
  const ids = new Set();
  const senders = new Map();
  return {
    seen: ids,
    remember(id) {
      if (!id) return;
      ids.add(id);
      if (ids.size > max) ids.delete(ids.values().next().value);
    },
    countSender(addr, now = Date.now()) {
      const recent = (senders.get(addr) || []).filter((t) => now - t < 3600_000);
      senders.set(addr, recent);
      return recent.length;
    },
    noteSender(addr, now = Date.now()) {
      senders.set(addr, [...(senders.get(addr) || []), now]);
    },
  };
}
