// The intake agent.
//
// The old flow was a fixed pipeline: triage -> note -> log. Here Claude gets a goal and a
// set of tools (lib/tools.js) and decides which actions to take, in what order, based on
// what each action returns. The loop is:
//
//   1. Send Claude the enquiry, the fee-earner note and the tools.
//   2. Claude replies with one or more tool calls.
//   3. We run them (guardrails enforced in code) and send the results back.
//   4. Repeat until Claude calls finish / escalate_to_human, or the step limit is hit.
//   5. Safety net: deterministic checks that make sure nothing essential was missed.
//
// Every action is written to an audit trail that the staff view displays.

import { callClaudeMessages } from "./claude.js";
import { TOOL_DEFINITIONS, HANDLERS, inScope, isUrgent, reachable } from "./tools.js";
import { cleanSettings, areaFor } from "./settings.js";
import { createMockModel } from "./agent-mock.js";
import { cleanDiary } from "./calendar.js";
import { arrivalBrief } from "./hours.js";

const MAX_STEPS = 10;
// Don't start another model call with less than this left before the deadline: the
// safety net and the response still need to fit inside the hosting time limit.
const MIN_TIME_FOR_A_STEP_MS = 12_000;

export function agentSystemPrompt(settings = cleanSettings().settings) {
  return `You are the intake agent for ${settings.firm_name}, a high-street law firm in England and Wales.
A new enquiry has been triaged and a fee-earner note written. Your job is to take the admin actions that get it to the right solicitor, quickly and safely. You act through tools only. You never give legal advice, and you never write free text to the client.

How to work:
1. Always run check_conflicts first, with every other party named in the note or enquiry (people and businesses).
   Enquirers often don't name the other side yet. That alone is not a reason to escalate or hold back a booking: check the names you have, then carry on, and say in the create_matter note that the conflict check must be re-run once the other party is named.
2. If there is a possible conflict, or anyone may be in danger (urgency "emergency"), call escalate_to_human. Then send the client an acknowledgement (acknowledgement_priority if urgent or emergency, otherwise acknowledgement_standard), alert_fee_earner as well if it's an emergency, create the matter as escalated, and finish. Never book an escalated enquiry, and never tell the client about a conflict.
3. If the firm doesn't cover the matter (practice_area "other"), send out_of_scope_referral (use referral_type "criminal_police_station" if someone is at or going to a police station), create the matter as referred_elsewhere, then finish.
4. Otherwise get the available slots and book the earliest suitable one. For urgent matters, also alert_fee_earner, explaining the deadline or risk in your reason. If the conflict check returned notes, mention them in the create_matter note.
   If there are no free slots, don't book: send an acknowledgement (priority if urgent), alert the fee earner if urgent, and create the matter as awaiting_callback.
5. Send the client booking_confirmation. Send request_documents only if specific documents would clearly help the first call, chosen from the allowed list.
6. Call create_matter once with the outcome, then finish with a short summary for staff.

If a tool refuses an action, read the reason and adjust. Do not retry the same thing. If you're unsure, escalate.`;
}

function agentBrief({ enquiry, answers, contact, summary, settings, office, channel, receivedAt, bookingsOff, clientApproval }) {
  const qa = answers.length ? answers.map((a) => `Q: ${a.question}\nA: ${a.answer || "(no answer)"}`).join("\n") : "(none)";
  const docs = areaFor(settings, summary.practice_area)?.documents;
  return `Today is ${(receivedAt || new Date()).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Europe/London" })}.
${arrivalBrief({ office, channel, bookingsOff, clientApproval })}
ENQUIRY:
"""${enquiry}"""

FOLLOW-UP ANSWERS:
${qa}

CLIENT: ${contact.name || "(no name)"} · ${contact.email || "(no email)"} · ${contact.phone || "(no phone)"}

FEE-EARNER NOTE:
${JSON.stringify(summary, null, 2)}
${docs?.length ? `\nALLOWED DOCUMENTS for request_documents: ${JSON.stringify(docs)}` : ""}
${summary.client_language === "cy" ? `\nThe client wrote in Welsh. The note above is in English with their original words quoted. Client emails are sent in Welsh and English automatically, so use the templates exactly as usual. Language is never a reason to escalate or not to book.\n` : ""}
Take the actions this enquiry needs.`;
}

// input.diary: the firm's current diary entries (optional). input.deadline: a timestamp the
// whole run must finish by (optional), so a slow model can't run past the hosting time limit.
// input.settings: the firm's settings (optional, see lib/settings.js). They're checked again
// here, so nothing unchecked reaches the tools.
export async function runAgent(input, { model } = {}) {
  const { settings, customised } = cleanSettings(input.settings);
  const ctx = {
    settings,
    // Settings sent from a browser never send real email (lib/tools.js). A live firm's own
    // settings come from its database (lib/intake.js), so those do.
    customSettings: customised && !input.trustedSettings,
    enquiry: input.enquiry,
    answers: input.answers || [],
    contact: input.contact || {},
    summary: input.summary,
    diary: cleanDiary(input.diary),
    // How and when the enquiry arrived (lib/hours.js). Both optional: a web enquiry in
    // office hours has neither, and then nothing below changes.
    office: input.office?.after_hours ? input.office : null,
    channel: ["sms", "email"].includes(input.channel) ? input.channel : "web",
    // Live channels without a real diary connected: the agent can't book (lib/tools.js).
    bookingsOff: !!input.bookingsOff,
    // Live: client messages wait for staff approval (lib/approvals.js).
    clientApproval: !!input.clientApproval,
    receivedAt: input.receivedAt || null,
    state: { clientMessages: [], outbox: [] },
  };
  const deadline = input.deadline || Infinity;
  const trail = [];
  const call = model || ((req) => callClaudeMessages(req));
  const messages = [{ role: "user", content: agentBrief(ctx) }];
  let modelError = null;

  for (let step = 1; step <= MAX_STEPS && !ctx.state.done; step++) {
    if (deadline - Date.now() < MIN_TIME_FOR_A_STEP_MS) {
      modelError = "ran out of time";
      trail.push({ step, by: "system", tool: "time_limit", input: {}, result: { ok: false, error: "Stopped before the hosting time limit. The safety net finished the essentials." } });
      break;
    }
    let res;
    try {
      res = await call({ system: agentSystemPrompt(settings), messages, tools: TOOL_DEFINITIONS, maxTokens: 1500 });
    } catch (err) {
      modelError = err.message;
      trail.push({ step, by: "system", tool: "model_error", input: {}, result: { ok: false, error: err.message } });
      break;
    }
    messages.push({ role: "assistant", content: res.content });
    const calls = (res.content || []).filter((b) => b.type === "tool_use");
    if (!calls.length) break;

    const results = [];
    for (const c of calls) {
      const result = await runTool(ctx, c.name, c.input || {});
      trail.push({ step, by: "agent", tool: c.name, input: c.input || {}, result });
      results.push({ type: "tool_result", tool_use_id: c.id, content: JSON.stringify(result), is_error: !result.ok || undefined });
      if (ctx.state.done) break;
    }
    // Every tool_use needs a tool_result, even if we stopped early.
    for (const c of calls.slice(results.length)) {
      results.push({ type: "tool_result", tool_use_id: c.id, content: JSON.stringify({ ok: false, error: "Not run: the agent run had already ended." }), is_error: true });
    }
    messages.push({ role: "user", content: results });
  }

  await safetyNet(ctx, trail, modelError);
  return report(ctx, trail);
}

async function runTool(ctx, name, input) {
  const handler = HANDLERS[name];
  if (!handler) return { ok: false, error: `Unknown tool ${name}` };
  try {
    return await handler(ctx, input);
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

// Deterministic checks after the agent stops. If the model skipped something essential,
// the code does it and marks it as a safety-net action, so it shows up in evals and the UI.
async function safetyNet(ctx, trail, modelError) {
  const s = ctx.state;
  const { practice_area, urgency } = ctx.summary;
  const covered = inScope(practice_area, ctx.settings);
  const run = async (tool, input) => {
    const result = await runTool(ctx, tool, input);
    trail.push({ step: "safety net", by: "safety-net", tool, input, result });
  };

  if (!s.conflictChecked) await run("check_conflicts", { names: ctx.summary.other_parties });
  if (!s.escalated && (s.conflictHit || urgency === "emergency" || modelError)) {
    const reason = s.conflictHit ? "Possible conflict of interest found."
      : urgency === "emergency" ? "Someone may be in danger."
      : `The agent hit an error and could not finish (${modelError}).`;
    await run("escalate_to_human", { reason });
  }
  if (isUrgent(urgency) && covered && !s.alerted && !s.conflictHit) {
    await run("alert_fee_earner", { reason: "Marked urgent at triage and no solicitor had been alerted." });
  }
  if (!s.clientMessages.length && reachable(ctx)) {
    const template = !covered && !s.conflictHit ? "out_of_scope_referral"
      : isUrgent(urgency) ? "acknowledgement_priority" : "acknowledgement_standard";
    await run("send_client_message", { template, referral_type: "general" });
  }
  if (!s.matter) {
    const status = s.escalated ? "escalated" : s.booking ? "consultation_booked" : !covered ? "referred_elsewhere" : "awaiting_callback";
    await run("create_matter", { status, note: "Recorded by safety net." });
  }
}

function report(ctx, trail) {
  const s = ctx.state;
  const outcome = s.escalated ? "escalated" : s.booking ? "booked" : !inScope(ctx.summary.practice_area, ctx.settings) ? "referred" : "awaiting_callback";
  return {
    outcome,
    booking: s.booking || null,
    alerted: s.alerted || null,
    escalated: s.escalated || null,
    conflicts: s.conflictMatches || [],
    conflict_list_missing: !!s.conflictUnavailable,
    client_messages: s.clientMessages,
    matter: s.matter || null,
    outbox: s.outbox,
    staff_summary: s.staffSummary || "",
    safety_net_used: trail.some((t) => t.by === "safety-net"),
    channel: ctx.channel,
    after_hours: ctx.office ? { received: ctx.office.received, received_time: ctx.office.received_time, reopens: ctx.office.reopens } : null,
    on_call: s.onCall || null,
    trail,
  };
}

// Demo mode / baseline: same loop, same tools, but a rule-based stand-in decides.
export function runMockAgent(input) {
  return runAgent(input, { model: createMockModel({ ...input, settings: cleanSettings(input.settings).settings }) });
}
