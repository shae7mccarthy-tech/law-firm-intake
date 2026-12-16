// Logs each completed enquiry as a row in a Google Sheet via an Apps Script web app.
// The webhook URL stays on the server so it is never exposed in the browser.

export async function logToSheet({ contact, enquiry, summary, status = "new", booking = "", agent_note = "" }) {
  const url = process.env.SHEET_WEBHOOK_URL;
  if (!url) return { logged: false, reason: "not_configured" };
  // Live deployments keep enquiries in their own database. The Sheet copies client details to
  // Google, so it's off there unless someone deliberately turns it back on.
  if (process.env.DATABASE_URL && process.env.SHEET_IN_LIVE !== "1") return { logged: false, reason: "off_in_live" };

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        secret: process.env.SHEET_SECRET || "",
        received_at: new Date().toISOString(),
        name: contact?.name || "",
        email: contact?.email || "",
        phone: contact?.phone || "",
        practice_area: summary.practice_area,
        urgency: summary.urgency,
        headline: summary.headline,
        other_parties: summary.other_parties.join(", "),
        key_dates: summary.key_dates.map((d) => `${d.date}: ${d.significance}`).join(" | "),
        risk_flags: summary.risk_flags.join(" | "),
        next_step: summary.recommended_next_step,
        enquiry,
        status,
        booking,
        agent_note,
      }),
    });
    return { logged: res.ok, reason: res.ok ? null : `status_${res.status}` };
  } catch (err) {
    return { logged: false, reason: err.message };
  }
}
