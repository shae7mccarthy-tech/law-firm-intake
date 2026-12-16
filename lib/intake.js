// One enquiry, start to finish, for the live channels (the embedded website form and the
// enquiries inbox): triage, fee-earner note, agent, copy to the firm's systems, and a copy to
// the firm's intake inbox. The demo's /api/triage "submit" path does the same steps with the
// visitor's browser data; this version takes nothing from a browser.
//
// It never loses an enquiry: if any step fails, the intake inbox gets the client's own words
// and a note that a person must reply by hand.

import { assessEnquiry, summariseEnquiry, isDemoMode } from "./triage.js";
import { runAgent, runMockAgent } from "./agent.js";
import { cleanSettings } from "./settings.js";
import { officeStatus } from "./hours.js";
import { logToSheet } from "./sheet.js";
import { sendEmail } from "./notify.js";
import { intakeCopy, failureCopy, intakeInbox, liveBookingOn } from "./live.js";

// channel: "web" (the embedded form) or "email" (the enquiries inbox).
// source: { channel, subject } for the staff copy.
export async function processEnquiry({ enquiry, answers = [], contact, language, channel = "web", subject, deadline }, { agentModel } = {}) {
  const { settings } = cleanSettings(undefined);
  const source = { channel, subject };
  const at = new Date();
  const office = officeStatus(at);
  try {
    const assessment = await assessEnquiry(enquiry, { settings, language });
    const summary = await summariseEnquiry({ enquiry, answers, contact, assessment }, { settings, language });
    const input = {
      enquiry, answers, contact, summary, diary: [], deadline, office, channel,
      receivedAt: null, bookingsOff: !liveBookingOn(),
    };
    const agent = agentModel ? await runAgent(input, { model: agentModel })
      : isDemoMode() ? await runMockAgent(input) : await runAgent(input);
    source.after_hours = office.after_hours;
    const copy = intakeCopy({ settings, contact, enquiry, answers, summary, agent, source });
    const staff = await sendEmail({ to: intakeInbox(settings), ...copy, replyTo: contact.email || undefined });
    return { ok: true, assessment, summary, agent, settings, staff_copy: staff };
  } catch (err) {
    console.error("Live intake failed:", err);
    const copy = failureCopy({ contact, enquiry, source, error: err.message });
    const staff = await sendEmail({ to: intakeInbox(settings), ...copy, replyTo: contact.email || undefined });
    await logToSheet({ contact, enquiry, summary: { practice_area: "", urgency: "", headline: "Needs review", other_parties: [], key_dates: [], risk_flags: [], recommended_next_step: "" }, status: "needs_review", agent_note: `Failed: ${err.message}` }).catch(() => {});
    return { ok: false, error: err.message, settings, staff_copy: staff };
  }
}
