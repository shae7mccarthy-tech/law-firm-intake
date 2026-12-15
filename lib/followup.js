// The follow-up agent: works the enquiry pipeline after the intake agent has done its part.
//
// High-street firms rarely lose clients at the front door. They lose them in the gap after it:
// the "please call me back" enquiry that waits until tomorrow, and the client who has a
// consultation, says "I'll think about it" and never hears from the firm again. Nobody
// measures this, so nobody notices. This agent:
//
//   1. Speed to lead: a call-back still waiting after 2 working hours nudges the fee earner;
//      after 4 it goes to the supervisor.
//   2. After the consultation: the next morning it asks the fee earner how it went
//      (instructed / thinking about it / not going ahead), and asks once more if nobody answers.
//      Nothing goes to the client until the fee earner says "thinking about it", so a client
//      who has already instructed never gets a chaser.
//   3. "Thinking about it": two polite, fixed-wording check-ins to the client, then the lead is
//      marked gone cold and the fee earner is told.
//   4. Every lead ends instructed or lost, with a reason, so the weekly report can show in
//      pounds what was won, what was lost and why, and what the follow-ups won back.
//
// Guardrails, enforced here in code:
//   - Clients only get fixed templates: no advice, no pressure, no prices, no links. Each one
//     makes it easy to say no.
//   - At most two check-ins per client, never on the same day as another email from this
//     agent, only on working days in office hours.
//   - Follow-up stops the moment the fee earner records an outcome or the client replies.
//   - Escalated and referred enquiries never enter the pipeline (the intake agent holds them).
//   - The agent never decides an outcome: only a person marks a lead instructed or lost.
//     "Gone cold" is the one exception, and the fee earner is told.
//
// Everything here is deterministic. Leads live in the visitor's browser in the demo and are
// rebuilt from known fields on every request (cleanLead).

import { BANK_HOLIDAYS } from "./calendar.js";
import { areaFor, areaLabel } from "./settings.js";

// Average fee per matter, used only for the report. Same figures as the missed enquiry
// calculator; employment and dispute resolution are our estimates.
export const AVERAGE_FEES = { conveyancing: 1500, family: 2500, wills_probate: 1650, personal_injury: 2500, employment: 2000, dispute_resolution: 2000 };
export const feeFor = (area) => AVERAGE_FEES[area] || 1500;

export const RULES = {
  nudge_after: 120,        // working minutes a call-back can wait before the fee earner is nudged
  escalate_after: 240,     // ... before the supervisor is told
  checkin_gaps: [2, 5],    // working days after the consultation (then after check-in 1) for the client check-ins
  cold_after: 14,          // calendar days after the consultation with no decision: gone cold
};

export const STAGES = {
  awaiting_callback: "Call back",
  booked: "Consultation booked",
  deciding: "Deciding",
  instructed: "Instructed",
  lost: "Not instructed",
};
export const LOST_REASONS = {
  price: "Price",
  went_elsewhere: "Went to another firm",
  no_case: "No case, or didn't need us",
  no_response: "Stopped replying (gone cold)",
  other: "Other",
};

// The demo's runs of the agent each working day. A real deployment runs every 15 minutes.
export const RUNS = ["09:00", "11:00", "13:00", "15:00", "17:00"];
const OPEN = 9 * 60, CLOSE = 17 * 60 + 30;

// ---------- dates and times (local UK wall-clock strings) ----------
const pad = (n) => String(n).padStart(2, "0");
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const asDate = (iso) => new Date(`${iso}T12:00:00Z`);
const toIso = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
export const addDays = (iso, n) => { const d = asDate(iso); d.setUTCDate(d.getUTCDate() + n); return toIso(d); };
export const isWorkingDay = (iso) => { const dow = asDate(iso).getUTCDay(); return dow !== 0 && dow !== 6 && !BANK_HOLIDAYS.has(iso); };
export function addWorkingDays(from, n) {
  let d = from;
  while (n > 0) { d = addDays(d, 1); if (isWorkingDay(d)) n--; }
  return d;
}
const mins = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
const split = (stamp) => [stamp.slice(0, 10), mins(stamp.slice(11, 16))];
export const dayLabel = (iso) => asDate(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const longDate = (iso) => asDate(iso).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
export const stampLabel = (stamp) => `${dayLabel(stamp.slice(0, 10))}, ${stamp.slice(11, 16)}`;

// Office minutes between two moments: what a client waiting for a call back actually waits.
export function workingMinutes(from, to) {
  if (!STAMP.test(from) || !STAMP.test(to) || to <= from) return 0;
  const [d0, m0] = split(from), [d1, m1] = split(to);
  let total = 0;
  for (let d = d0; d <= d1; d = addDays(d, 1)) {
    if (!isWorkingDay(d)) continue;
    const a = Math.max(OPEN, d === d0 ? m0 : 0), b = Math.min(CLOSE, d === d1 ? m1 : 24 * 60);
    if (b > a) total += b - a;
  }
  return total;
}
const hoursText = (m) => (m < 60 ? `${m} minutes` : `${Math.round(m / 30) / 2} working hours`.replace(".5", "½"));

// The next run after a moment: the clock the demo steps through.
export function nextRun(stamp) {
  const [d, m] = split(stamp);
  const later = RUNS.find((r) => mins(r) > m);
  return later ? `${d}T${later}` : `${addDays(d, 1)}T${RUNS[0]}`;
}

// ---------- the lead ----------
const STAGE_KEYS = Object.keys(STAGES);
const str = (v, n) => String(v ?? "").slice(0, n);
const int = (v, max) => Math.max(0, Math.min(max, Math.floor(Number(v) || 0)));
const isoOr = (v, d = null) => (ISO.test(String(v)) ? String(v) : d);
const stampOr = (v, d = null) => (STAMP.test(String(v)) ? String(v) : d);

export function cleanLead(raw) {
  if (!raw || typeof raw !== "object") return null;
  const received = stampOr(raw.received);
  if (!received) return null;
  return {
    id: str(raw.id, 20),
    matter_id: str(raw.matter_id, 20),
    client: { name: str(raw.client?.name, 120), email: str(raw.client?.email, 200), phone: str(raw.client?.phone, 40) },
    area: str(raw.area, 40),
    headline: str(raw.headline, 200),
    source: raw.source === "sms" ? "sms" : "web",
    after_hours: !!raw.after_hours,
    received,
    stage: STAGE_KEYS.includes(raw.stage) ? raw.stage : "awaiting_callback",
    consult_date: isoOr(raw.consult_date),
    called_at: stampOr(raw.called_at),
    nudges: int(raw.nudges, 2),
    asked: int(raw.asked, 2),
    thinking: !!raw.thinking,
    checkins: int(raw.checkins, 2),
    last_email: isoOr(raw.last_email),
    decided_at: stampOr(raw.decided_at),
    lost_reason: LOST_REASONS[raw.lost_reason] ? raw.lost_reason : null,
    won_back: !!raw.won_back,
    last_run: stampOr(raw.last_run),
    events: (Array.isArray(raw.events) ? raw.events : []).slice(-100).map((e) => ({
      at: stampOr(e?.at, received), type: str(e?.type, 30), text: str(e?.text, 600),
      ...(e?.email ? { email: { to: str(e.email.to, 200), to_name: str(e.email.to_name, 120), kind: e.email.kind === "staff" ? "staff" : "client", subject: str(e.email.subject, 200), text: str(e.email.text, 3000), delivery: str(e.email.delivery, 120) } } : {}),
    })),
    next: raw.next && typeof raw.next === "object" ? { at: stampOr(raw.next.at), text: str(raw.next.text, 200) } : null,
  };
}

// A new lead from a finished intake: booked or awaiting a call back. Anything else stays out.
export function newLead({ id, matter_id, contact, area, headline, source, after_hours, received, booking_date }) {
  if (!STAMP.test(String(received))) return null;
  const lead = cleanLead({
    id, matter_id, client: contact, area, headline, source, after_hours, received,
    stage: booking_date ? "booked" : "awaiting_callback", consult_date: booking_date || null, events: [],
  });
  event(lead, received, "new", booking_date
    ? `New ${source === "sms" ? "missed-call" : "website"} enquiry${after_hours ? " (out of hours)" : ""}. The intake agent booked a consultation for ${longDate(booking_date)}.`
    : `New ${source === "sms" ? "missed-call" : "website"} enquiry${after_hours ? " (out of hours)" : ""}, waiting for a call back.`);
  lead.next = planNext(lead);
  return lead;
}

const event = (l, at, type, text, extra = {}) => l.events.push({ at, type, text, ...extra });

function people(l, settings) {
  const a = areaFor(settings, l.area);
  return {
    firm: settings.firm_name,
    area: (a?.label || areaLabel(settings, l.area) || "your").toLowerCase(),
    feeEarner: a?.head || settings.supervisor.name, feeEarnerEmail: a?.email || settings.supervisor.email,
    supervisor: settings.supervisor.name, supervisorEmail: settings.supervisor.email,
  };
}

// ---------- emails (fixed templates) ----------
const DELIVERY = "simulated (demo: nothing is sent)";
export const FOOTER = "This is an automated message from our office. It is not legal advice.";
const firstName = (name) => (String(name || "").trim().split(/\s+/)[0] || "there").replace(/[^\p{L}\p{M}'-]/gu, "").slice(0, 30) || "there";

const CLIENT_TEMPLATES = {
  checkin_1: {
    subject: "Following up on your consultation",
    body: "Dear {first_name},\n\nThank you for speaking with {fee_earner} about your {area} matter. We know it can take time to decide, so there's no rush.\n\nIf you have any questions, or would like to go ahead, just reply to this email or call us and we'll take it from there.\n\nIf you've decided not to go ahead, that's fine too. A one-line reply saves us getting in touch again.",
  },
  checkin_2: {
    subject: "Your {area} matter",
    body: "Dear {first_name},\n\nWe wanted to check in one last time after your consultation with {fee_earner}. If you'd like our help, just reply or call and we'll pick things up.\n\nWe won't send any more reminders about this. We wish you all the best either way.",
  },
};

function emailClient(l, ctx, at, key) {
  const p = people(l, ctx.settings);
  if (!l.client.email) { event(l, at, "guardrail", "No email address for the client, so no check-in was sent. The fee earner may want to call."); return null; }
  const t = CLIENT_TEMPLATES[key];
  const fill = (s) => s.replace(/\{([a-z_]+)\}/g, (_, k) => ({ first_name: firstName(l.client.name), fee_earner: p.feeEarner, area: p.area })[k] ?? "");
  const email = { to: l.client.email, to_name: l.client.name, kind: "client", subject: fill(t.subject), text: `${fill(t.body)}\n\nKind regards,\n${p.firm}\n\n${FOOTER}`, delivery: DELIVERY };
  l.last_email = at.slice(0, 10);
  ctx.emails.push(email);
  return email;
}

function emailStaff(l, ctx, to, toName, subject, text) {
  const email = { to, to_name: toName, kind: "staff", subject, text: `${text}\n\nClient: ${l.client.name}${l.client.phone ? ` · ${l.client.phone}` : ""}${l.client.email ? ` · ${l.client.email}` : ""}\nEnquiry: ${l.headline || "(no summary)"}\nRef: ${l.matter_id || l.id}`, delivery: DELIVERY };
  ctx.emails.push(email);
  return email;
}

// ---------- what happens next ----------
function planNext(l) {
  if (l.stage === "awaiting_callback") {
    if (l.nudges === 0) return { at: null, text: "Nudge the fee earner if not called within 2 working hours" };
    if (l.nudges === 1) return { at: null, text: "Tell the supervisor if not called within 4 working hours" };
    return { at: null, text: "Waiting for a call back. The supervisor has been told." };
  }
  if (l.stage === "booked") return { at: `${addWorkingDays(l.consult_date, 1)}T09:00`, text: "Ask the fee earner how the consultation went" };
  if (l.stage === "deciding") {
    if (!l.thinking) return { at: null, text: l.asked >= 2 ? "Waiting for the fee earner to record the outcome" : "Remind the fee earner if no outcome by tomorrow" };
    if (l.checkins === 0) return { at: `${addWorkingDays(l.consult_date, RULES.checkin_gaps[0])}T11:00`, text: "First check-in with the client" };
    if (l.checkins === 1) return { at: `${addWorkingDays(l.last_email, RULES.checkin_gaps[1])}T11:00`, text: "Last check-in with the client" };
    return { at: `${addDays(l.consult_date, RULES.cold_after)}T09:00`, text: "Mark as gone cold and tell the fee earner" };
  }
  return null;
}
const finish = (l, ctx) => { l.next = planNext(l); return { lead: l, emails: ctx.emails }; };

// One run of the agent for one lead, at a moment on the simulated clock.
export function run(lead, now, settings) {
  const l = lead;
  const ctx = { settings, emails: [] };
  if (!STAMP.test(now) || (l.last_run && now <= l.last_run)) return finish(l, ctx);
  l.last_run = now;
  const [day, m] = split(now);
  if (!isWorkingDay(day) || m < OPEN || m > CLOSE) return finish(l, ctx);
  const p = people(l, settings);

  if (l.stage === "awaiting_callback") {
    const waited = workingMinutes(l.received, now);
    if (l.nudges === 0 && waited >= RULES.nudge_after) {
      l.nudges = 1;
      const e = emailStaff(l, ctx, p.feeEarnerEmail, p.feeEarner, `Call back waiting: ${l.client.name}`,
        `${l.client.name} asked for a call back about a ${p.area} matter and has been waiting ${hoursText(waited)}. Clients who wait usually call the next firm on their list, so please call them now, or ask someone to.`);
      event(l, now, "nudge", `Not called back after ${hoursText(waited)}. Nudged ${p.feeEarner}.`, { email: e });
    } else if (l.nudges === 1 && waited >= RULES.escalate_after) {
      l.nudges = 2;
      const e = emailStaff(l, ctx, p.supervisorEmail, p.supervisor, `Still not called back: ${l.client.name}`,
        `${l.client.name} has been waiting ${hoursText(waited)} for a call back about a ${p.area} matter. ${p.feeEarner} was nudged ${hoursText(waited - RULES.nudge_after)} ago. Could you make sure someone calls them today?`);
      event(l, now, "escalate", `Still not called after ${hoursText(waited)}. Told ${p.supervisor}.`, { email: e });
    }
    return finish(l, ctx);
  }

  if (l.stage === "booked" && l.consult_date && now >= `${addWorkingDays(l.consult_date, 1)}T09:00`) {
    l.stage = "deciding";
    l.asked = 1;
    const e = emailStaff(l, ctx, p.feeEarnerEmail, p.feeEarner, `How did it go? ${l.client.name}`,
      `You saw ${l.client.name} on ${longDate(l.consult_date)}. Did they instruct you? Mark it on the Pipeline tab: Instructed, Thinking about it, or Not going ahead (with the reason). If they're thinking about it, the agent will check in with them twice and then let you know.`);
    event(l, now, "ask", `Consultation was ${dayLabel(l.consult_date)}. Asked ${p.feeEarner} for the outcome.`, { email: e });
    return finish(l, ctx);
  }

  if (l.stage === "deciding") {
    // The fee earner hasn't said anything yet: ask once more the next working day.
    if (l.asked === 1 && !l.decided_at && now >= `${addWorkingDays(l.consult_date, 2)}T09:00`) {
      l.asked = 2;
      const e = emailStaff(l, ctx, p.feeEarnerEmail, p.feeEarner, `Reminder: outcome for ${l.client.name}`,
        `We still don't know whether ${l.client.name} is going ahead. Nothing goes to the client until you record the outcome on the Pipeline tab. If they're thinking about it, the agent will check in with them politely.`);
      event(l, now, "ask", `No outcome recorded yet. Reminded ${p.feeEarner}.`, { email: e });
    }
    const due = planNext(l);
    if (l.thinking && due?.at && now >= due.at && l.last_email !== day) {
      if (l.checkins < 2) {
        const key = l.checkins === 0 ? "checkin_1" : "checkin_2";
        const e = emailClient(l, ctx, now, key);
        l.checkins++;
        if (e) event(l, now, "checkin", l.checkins === 1 ? "Sent the client a friendly check-in." : "Sent the client a last check-in. No more will be sent.", { email: e });
      } else {
        l.stage = "lost";
        l.lost_reason = "no_response";
        l.decided_at = now;
        const e = emailStaff(l, ctx, p.feeEarnerEmail, p.feeEarner, `Gone cold: ${l.client.name}`,
          `${l.client.name} hasn't replied in ${RULES.cold_after} days since the consultation, after two check-ins. The agent has marked them as gone cold and stopped. If you'd like to try a call, it's worth one.`);
        event(l, now, "cold", `No reply ${RULES.cold_after} days after the consultation. Marked gone cold and told ${p.feeEarner}.`, { email: e });
      }
    }
    return finish(l, ctx);
  }
  return finish(l, ctx);
}

// What a person does: call the client back, record an outcome, or say the client replied.
export function staffAction(lead, { op, consult_date, reason, now }, settings) {
  const l = lead;
  const ctx = { settings, emails: [] };
  if (!STAMP.test(now)) return { ...finish(l, ctx), error: "No time given." };
  const p = people(l, settings);
  if (op === "called") {
    if (l.stage !== "awaiting_callback") return { ...finish(l, ctx), error: "Already called back." };
    l.called_at = now;
    const waited = workingMinutes(l.received, now);
    if (ISO.test(String(consult_date)) && consult_date >= now.slice(0, 10)) {
      l.stage = "booked";
      l.consult_date = consult_date;
      event(l, now, "called", `${p.feeEarner} called back after ${hoursText(waited)} and booked a consultation for ${longDate(consult_date)}.`);
    } else {
      l.stage = "deciding";
      l.consult_date = now.slice(0, 10);
      l.asked = 1;
      event(l, now, "called", `${p.feeEarner} called back after ${hoursText(waited)} and talked it through.`);
    }
    return finish(l, ctx);
  }
  if (op === "instructed" || op === "client_instructed") {
    if (["instructed", "lost"].includes(l.stage) && !(l.stage === "lost" && l.lost_reason === "no_response")) return { ...finish(l, ctx), error: "An outcome is already recorded." };
    l.won_back = l.checkins > 0 || (l.stage === "lost" && l.lost_reason === "no_response");
    if (l.stage === "awaiting_callback") l.called_at = now; // decided on the call back itself
    l.stage = "instructed";
    l.lost_reason = null;
    l.decided_at = now;
    event(l, now, "instructed", op === "client_instructed"
      ? `${l.client.name} replied to say they want to go ahead${l.won_back ? `, after ${l.checkins} check-in${l.checkins > 1 ? "s" : ""}. Won back by the follow-up` : ""}. Follow-up stopped.`
      : `${p.feeEarner} marked it instructed${l.won_back ? `, after ${l.checkins} check-in${l.checkins > 1 ? "s" : ""}. Won back by the follow-up` : ""}.`);
    return finish(l, ctx);
  }
  if (op === "thinking") {
    if (l.stage !== "deciding" && l.stage !== "booked") return { ...finish(l, ctx), error: "Not waiting on a decision." };
    l.stage = "deciding";
    l.thinking = true;
    l.consult_date = l.consult_date && l.consult_date <= now.slice(0, 10) ? l.consult_date : now.slice(0, 10);
    l.asked = 2;
    event(l, now, "thinking", `${p.feeEarner}: the client is thinking about it. The agent will check in with them twice.`);
    return finish(l, ctx);
  }
  if (op === "lost") {
    if (["instructed", "lost"].includes(l.stage)) return { ...finish(l, ctx), error: "An outcome is already recorded." };
    if (l.stage === "awaiting_callback") l.called_at = now;
    l.stage = "lost";
    l.lost_reason = LOST_REASONS[reason] ? reason : "other";
    l.decided_at = now;
    event(l, now, "lost", `Not going ahead: ${LOST_REASONS[l.lost_reason].toLowerCase()}. Follow-up stopped.`);
    return finish(l, ctx);
  }
  return { ...finish(l, ctx), error: "Unknown action." };
}

// ---------- the weekly report ----------
const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const h = s.length >> 1; return s.length % 2 ? s[h] : Math.round((s[h - 1] + s[h]) / 2); };

export function report(leads, settings, { from = null, to = null } = {}) {
  const inRange = (l) => (!from || l.received >= from) && (!to || l.received <= to);
  const ls = leads.filter(inRange);
  const won = ls.filter((l) => l.stage === "instructed");
  const lost = ls.filter((l) => l.stage === "lost");
  const open = ls.filter((l) => !["instructed", "lost"].includes(l.stage));
  const sum = (xs) => xs.reduce((s, l) => s + feeFor(l.area), 0);
  const callbacks = ls.filter((l) => l.called_at).map((l) => workingMinutes(l.received, l.called_at));
  const bySource = {};
  for (const l of ls) {
    const k = l.source === "sms" ? "Missed call, then text-back" : "Website";
    const key = l.after_hours ? `${k} (out of hours)` : k;
    bySource[key] ||= { enquiries: 0, instructed: 0, value: 0 };
    bySource[key].enquiries++;
    if (l.stage === "instructed") { bySource[key].instructed++; bySource[key].value += feeFor(l.area); }
  }
  const reasons = {};
  for (const l of lost) reasons[l.lost_reason || "other"] = (reasons[l.lost_reason || "other"] || 0) + 1;
  const wonBack = won.filter((l) => l.won_back);
  const decided = won.length + lost.length;
  return {
    enquiries: ls.length,
    instructed: won.length, lost: lost.length, open: open.length,
    conversion: decided ? Math.round((won.length / decided) * 100) : null,
    value_won: sum(won), value_lost: sum(lost), value_open: sum(open),
    won_back: wonBack.length, value_won_back: sum(wonBack),
    callback_median_minutes: median(callbacks),
    callbacks_over_2h: callbacks.filter((m) => m > RULES.nudge_after).length,
    after_hours: ls.filter((l) => l.after_hours).length,
    by_source: bySource,
    lost_reasons: Object.entries(reasons).map(([k, n]) => ({ reason: LOST_REASONS[k], n })).sort((a, b) => b.n - a.n),
    by_area: Object.entries(ls.reduce((acc, l) => { (acc[l.area] ||= { enquiries: 0, instructed: 0 }).enquiries++; if (l.stage === "instructed") acc[l.area].instructed++; return acc; }, {}))
      .map(([area, v]) => ({ area, label: areaLabel(settings, area) || area, ...v })),
    fees_note: "Values use average fees per matter (the same figures as the missed enquiry calculator).",
  };
}

export function catalogue() {
  return { stages: STAGES, lost_reasons: LOST_REASONS, rules: RULES, runs: RUNS, fees: AVERAGE_FEES, bank_holidays: [...BANK_HOLIDAYS] };
}
