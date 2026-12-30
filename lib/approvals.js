// Staff approval of client messages, in live mode.
//
// The agent never emails a client. It writes a message from the firm's templates, the message
// waits here, and a logged-in member of staff approves or declines it in the back office (the
// "To approve" tab). lib/notify.js enforces it: in live mode it refuses any email that isn't
// to staff unless it carries the name of the person who approved it. There is no setting that
// turns this off.
//
// Staff approve the exact text that is sent. If the wording isn't right they decline it and
// reply themselves.

import { randomUUID } from "node:crypto";
import { q, audit } from "./db.js";
import { sendEmail, delivery } from "./notify.js";

export async function queueMessage(firmId, matterId, { to, to_name, subject, text }) {
  const id = randomUUID();
  await q("INSERT INTO messages (id, firm_id, matter_id, recipient, to_name, subject, body) VALUES ($1, $2, $3, $4, $5, $6, $7)", [id, firmId, matterId, to, to_name || "", subject, text]);
  return id;
}

// A send that never reported back (the server stopped part way) can be tried again after this.
const STUCK = "interval '2 minutes'";
const FIELDS = "id, matter_id, created_at, recipient, to_name, subject, body, decided_by, decided_at, delivery";

// Everything still waiting, oldest first, then what was decided lately.
export async function listMessages(firmId) {
  const waiting = await q(`SELECT ${FIELDS}, CASE WHEN status = 'sending' THEN 'failed' ELSE status END AS status,
      CASE WHEN status = 'sending' THEN 'didn''t finish sending, so it may or may not have arrived' ELSE delivery END AS delivery
    FROM messages WHERE firm_id = $1 AND (status IN ('pending', 'failed') OR (status = 'sending' AND decided_at < now() - ${STUCK})) ORDER BY created_at`, [firmId]);
  const decided = await q(`SELECT ${FIELDS}, status FROM messages WHERE firm_id = $1 AND status IN ('sent', 'declined') ORDER BY decided_at DESC LIMIT 200`, [firmId]);
  return { waiting, decided };
}

const gone = async (firmId, id) => {
  const [m] = await q("SELECT status, decided_by FROM messages WHERE firm_id = $1 AND id = $2", [firmId, id]);
  if (!m) return { status: 404, error: "That message isn't there any more." };
  const what = { sent: "sent", declined: "declined", sending: "being sent" }[m.status] || "changed";
  return { status: 409, error: `This message has already been ${what}${m.decided_by ? ` by ${m.decided_by}` : ""}.` };
};

// Approve and send. The row is claimed first, in one statement, so two people pressing the
// button at the same moment send it once.
export async function approveMessage(firmId, id, who) {
  const [m] = await q(`UPDATE messages SET status = 'sending', decided_by = $3, decided_at = now()
    WHERE firm_id = $1 AND id = $2 AND (status IN ('pending', 'failed') OR (status = 'sending' AND decided_at < now() - ${STUCK})) RETURNING *`, [firmId, id, who]);
  if (!m) return gone(firmId, id);
  const r = await sendEmail({ to: m.recipient, subject: m.subject, text: m.body, audience: "client", approvedBy: who, idempotencyKey: m.id });
  const how = delivery(r);
  if (r.held || r.simulated) {
    // Nothing went out because email isn't switched on yet: leave it waiting.
    await q("UPDATE messages SET status = 'pending', decided_by = NULL, decided_at = NULL WHERE id = $1", [id]);
    return { status: 409, error: "Not sent: email isn't switched on for this system yet. The message is still waiting." };
  }
  await q("UPDATE messages SET status = $2, delivery = $3 WHERE id = $1", [id, r.sent ? "sent" : "failed", how]);
  await audit(firmId, who, r.sent ? "message_approved" : "message_send_failed", { message: id, matter: m.matter_id, ...(r.sent ? {} : { error: r.error }) });
  return r.sent ? { status: 200, delivery: how } : { status: 502, error: `The email couldn't be sent (${r.error}). Try again, or reply to the client yourself.` };
}

export async function declineMessage(firmId, id, who) {
  const [m] = await q("UPDATE messages SET status = 'declined', decided_by = $3, decided_at = now(), delivery = NULL WHERE firm_id = $1 AND id = $2 AND status IN ('pending', 'failed') RETURNING matter_id", [firmId, id, who]);
  if (!m) return gone(firmId, id);
  await audit(firmId, who, "message_declined", { message: id, matter: m.matter_id });
  return { status: 200 };
}
