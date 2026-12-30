// Sends emails and texts.
//
// Email goes out through Resend (resend.com) or Postmark (postmarkapp.com), whichever has a
// key set. With neither, nothing leaves the server: the message is returned as "simulated" so
// the demo can show exactly what would have been sent.
//
//   RESEND_API_KEY or POSTMARK_SERVER_TOKEN   which provider sends (Resend wins if both are set)
//   EMAIL_FROM        "Harbour & Co Solicitors <enquiries@harbourandco.co.uk>". The domain must
//                     be verified with the provider (SPF and DKIM records), or mail lands in spam.
//   EMAIL_REPLY_TO    where a client's reply goes: the firm's real enquiries inbox, read by staff.
//                     Without it, replies go to EMAIL_FROM.
//   EMAIL_REDIRECT_TO pilot safety switch. Every email goes to this address instead, with the
//                     real recipient named at the top, so a firm can watch a week of live traffic
//                     before anything reaches a real client.
//   EMAIL_GO_LIVE=1   in live mode (DATABASE_URL set), real recipients only get email once this is
//                     set. Until then, mail goes to EMAIL_REDIRECT_TO, or is simulated if that
//                     isn't set either. So a new deployment can't email a real client by mistake.
//
// Every message carries "Auto-Submitted: auto-generated" (RFC 3834), so well-behaved
// out-of-office replies don't answer it, and lib/inbound.js ignores any that still do.

const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;
export const isEmailAddress = (s) => EMAIL_RE.test(String(s || "").trim());

export function emailProvider() {
  if (process.env.RESEND_API_KEY && process.env.EMAIL_FROM) return "resend";
  if (process.env.POSTMARK_SERVER_TOKEN && process.env.EMAIL_FROM) return "postmark";
  return null;
}

// Pilot mode: send to the test address instead, saying who it was really for.
export function applyRedirect({ to, subject, text }) {
  const redirect = process.env.EMAIL_REDIRECT_TO;
  if (!redirect) return { to, subject, text, redirected: false };
  if (!isEmailAddress(redirect)) throw new Error("EMAIL_REDIRECT_TO is not a valid email address");
  return {
    to: redirect,
    subject: `[PILOT, for ${to}] ${subject}`,
    text: `PILOT MODE: this would have gone to ${to}. It was sent to you instead (EMAIL_REDIRECT_TO).\n\n-----\n\n${text}`,
    redirected: true,
    intended_to: to,
  };
}

// audience: "staff", or anything else for a client. In live mode a client email is only sent
// with approvedBy, the member of staff who approved it (lib/approvals.js); without it nothing
// is sent and the caller gets { needs_approval: true }. A caller that forgets to say who the
// email is for is treated as writing to a client.
// idempotencyKey: the same key twice sends once (Resend only).
export async function sendEmail({ to, subject, text, replyTo, audience, approvedBy, idempotencyKey }) {
  if (process.env.DATABASE_URL && audience !== "staff" && !approvedBy) return { sent: false, simulated: false, needs_approval: true, to, subject, text };
  const provider = emailProvider();
  if (!provider) return { sent: false, simulated: true, to, subject, text };
  if (!isEmailAddress(to)) return { sent: false, simulated: false, to, subject, text, error: "invalid_address" };
  // Live mode, not signed off yet, and no pilot address: don't send at all.
  if (process.env.DATABASE_URL && process.env.EMAIL_GO_LIVE !== "1" && !process.env.EMAIL_REDIRECT_TO) {
    return { sent: false, simulated: true, held: true, to, subject, text };
  }

  let out;
  try {
    out = applyRedirect({ to, subject, text });
  } catch (err) {
    return { sent: false, simulated: false, to, subject, text, error: err.message };
  }
  const reply = replyTo || process.env.EMAIL_REPLY_TO || undefined;
  const from = process.env.EMAIL_FROM;
  const headers = { "Auto-Submitted": "auto-generated" };
  const extra = out.redirected ? { redirected_to: out.to } : {};

  try {
    const res = provider === "resend"
      ? await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json", ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) },
          body: JSON.stringify({ from, to: [out.to], subject: out.subject, text: out.text, ...(reply ? { reply_to: reply } : {}), headers }),
        })
      : await fetch("https://api.postmarkapp.com/email", {
          method: "POST",
          headers: { "X-Postmark-Server-Token": process.env.POSTMARK_SERVER_TOKEN, Accept: "application/json", "Content-Type": "application/json" },
          body: JSON.stringify({
            From: from, To: out.to, Subject: out.subject, TextBody: out.text, MessageStream: process.env.POSTMARK_STREAM || "outbound",
            ...(reply ? { ReplyTo: reply } : {}), Headers: Object.entries(headers).map(([Name, Value]) => ({ Name, Value })),
          }),
        });
    if (!res.ok) return { sent: false, simulated: false, to, subject, text, error: `${provider}_status_${res.status}`, ...extra };
    return { sent: true, simulated: false, to, subject, text, provider, ...extra };
  } catch (err) {
    return { sent: false, simulated: false, to, subject, text, error: err.message, ...extra };
  }
}

// How an email went, in the words the Inbox shows.
export function delivery(r) {
  return r.needs_approval ? "waiting for staff approval"
    : r.sent ? (r.redirected_to ? `sent to the pilot address ${r.redirected_to} instead (EMAIL_REDIRECT_TO)` : "sent")
    : r.held ? "held (live mode: set EMAIL_REDIRECT_TO for a pilot, or EMAIL_GO_LIVE=1 once signed off)"
    : r.simulated ? "simulated (no email provider configured)" : `failed: ${r.error}`;
}

// Sends text messages. The demo has no SMS provider, so every text is simulated and shown
// in the back office. A real deployment would send through the firm's phone provider
// (e.g. Twilio) here, without changing the agent.
export async function sendSms({ to, text }) {
  return { sent: false, simulated: true, to, text };
}
