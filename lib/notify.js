// Sends emails. With RESEND_API_KEY set it sends for real through Resend (resend.com).
// Without it, nothing leaves the server: the message is returned as "simulated" so the
// demo can show exactly what would have been sent.

export async function sendEmail({ to, subject, text }) {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!key || !from) return { sent: false, simulated: true, to, subject, text };

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to, subject, text }),
    });
    if (!res.ok) return { sent: false, simulated: false, to, subject, text, error: `status_${res.status}` };
    return { sent: true, simulated: false, to, subject, text };
  } catch (err) {
    return { sent: false, simulated: false, to, subject, text, error: err.message };
  }
}

// Sends text messages. The demo has no SMS provider, so every text is simulated and shown
// in the back office. A real deployment would send through the firm's phone provider
// (e.g. Twilio) here, without changing the agent.
export async function sendSms({ to, text }) {
  return { sent: false, simulated: true, to, text };
}
