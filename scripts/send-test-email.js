// Check that outbound email works before going live:
//   npm run send-test-email -- you@yourfirm.co.uk
// Uses the same code and settings as the agent (lib/notify.js): the provider key, EMAIL_FROM,
// EMAIL_REPLY_TO and EMAIL_REDIRECT_TO. Only send it to an address you own.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const envPath = path.join(root, ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const { sendEmail, emailProvider, isEmailAddress } = await import("../lib/notify.js");
const to = process.argv[2];
if (!isEmailAddress(to)) {
  console.error("Usage: npm run send-test-email -- you@yourfirm.co.uk");
  process.exit(1);
}
const provider = emailProvider();
console.log(`Provider: ${provider || "none (set RESEND_API_KEY or POSTMARK_SERVER_TOKEN, and EMAIL_FROM)"}`);
console.log(`From: ${process.env.EMAIL_FROM || "(not set)"} · Replies to: ${process.env.EMAIL_REPLY_TO || process.env.EMAIL_FROM || "(not set)"}`);
if (process.env.EMAIL_REDIRECT_TO) console.log(`Pilot mode: everything goes to ${process.env.EMAIL_REDIRECT_TO}`);
const r = await sendEmail({
  to,
  audience: "staff",
  subject: "Test email from your enquiry system",
  text: "This is a test. If it arrived in your inbox (not spam), outbound email is set up correctly.\n\nTry replying to it: the reply should land in the firm's enquiries inbox.",
});
console.log(r.sent ? `Sent${r.redirected_to ? ` (to ${r.redirected_to})` : ""}.` : r.held ? "Held: this is a live deployment (DATABASE_URL), with no EMAIL_REDIRECT_TO and no EMAIL_GO_LIVE." : r.simulated ? "Not sent: no provider configured." : `Failed: ${r.error}`);
process.exit(r.sent ? 0 : 1);
