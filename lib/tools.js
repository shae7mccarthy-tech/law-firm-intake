// The actions the agent can take. Each tool has:
//   - a definition (name, description, input schema) that is sent to Claude
//   - a handler that actually does the thing
// The guardrails live in the handlers, in code. The prompt tells the agent the rules,
// but if it tries to break one anyway (e.g. booking before the conflict check), the
// handler refuses and tells it why. A prompt can be ignored; this can't.

import { FIRM } from "./firm.js";
import { getAvailableSlots, bookSlot } from "./calendar.js";
import { sendEmail, sendSms, delivery as deliveryOf } from "./notify.js";
import { AFTER_HOURS_TEMPLATES, DANGER_LINE, ON_CALL } from "./hours.js";
import { logToSheet } from "./sheet.js";
import { BUILT_IN_AREAS, defaultSettings, areaFor, areaLabel, renderTemplate, FOOTER } from "./settings.js";
import { renderWelshTemplate, bilingual, slotLabelCy, CY_AREA_LABELS, CY_DOCUMENTS } from "./language.js";

// The standard practice areas' labels and documents. Each firm's own come from its settings
// (lib/settings.js); these are the defaults.
const AREA_LABELS = Object.fromEntries(BUILT_IN_AREAS.map((a) => [a.key, a.label]));
export const DOCUMENTS = Object.fromEntries(BUILT_IN_AREAS.map((a) => [a.key, a.documents]));

const DEFAULTS = defaultSettings();
// In scope means the firm has this practice area switched on in its settings.
const inScope = (area, settings = DEFAULTS) => !!areaFor(settings, area);
const isUrgent = (u) => u === "urgent" || u === "emergency";

// ---------- conflict matching ----------
const SUFFIXES = /\b(ltd|limited|plc|llp|inc|co|and|the)\b/g;
const norm = (s) => String(s || "").toLowerCase().replace(/&/g, " ").replace(/[^a-z0-9 ]/g, " ").replace(SUFFIXES, " ").replace(/\s+/g, " ").trim();

// Whole-word match after normalising, so "Coastline" matches "Coastline Lettings Ltd"
// but short fragments inside other words don't match.
const sameName = (a, b) => {
  const x = norm(a), r = norm(b);
  if (!x || !r) return false;
  if (x === r) return true;
  // Spacing differences: "Coast Line Lettings" is "Coastline Lettings".
  if (x.length >= 6 && x.replace(/ /g, "") === r.replace(/ /g, "")) return true;
  return (x.length >= 6 && ` ${r} `.includes(` ${x} `)) || (r.length >= 6 && ` ${x} `.includes(` ${r} `));
};

// People are often known by a short form of their first name ("Dan" for "Daniel"), so for
// records that are people we also match on the same surname plus a first name that is a
// short form of the other. This over-flags rather than under-flags: a person confirms any hit.
const NICKNAMES = {
  dan: "daniel", danny: "daniel", dave: "david", dai: "david", davy: "david", bill: "william", will: "william",
  billy: "william", bob: "robert", rob: "robert", robbie: "robert", mike: "michael", jim: "james", jimmy: "james",
  tom: "thomas", tommy: "thomas", liz: "elizabeth", beth: "elizabeth", kate: "catherine", katie: "catherine",
  cath: "catherine", sue: "susan", steve: "stephen", jen: "jennifer", jenny: "jennifer", nick: "nicholas",
  ben: "benjamin", sam: "samuel", alex: "alexander", gaz: "gareth", meg: "megan",
};
const samePerson = (a, b) => {
  const x = norm(a).split(" "), r = norm(b).split(" ");
  if (x.length < 2 || r.length < 2 || x.at(-1) !== r.at(-1)) return false;
  const [f1, f2] = [x[0], r[0]];
  if (f1 === f2) return true;
  if (Math.min(f1.length, f2.length) >= 3 && (f1.startsWith(f2) || f2.startsWith(f1))) return true;
  return (NICKNAMES[f1] || f1) === (NICKNAMES[f2] || f2);
};
const matchesRecord = (name, rec) => sameName(name, rec.name) || (rec.kind === "person" && samePerson(name, rec.name));

// Where the conflict list comes from. The demo uses the firm folder's list (FIRM.conflictRecords).
// A live deployment never does (that folder is in a public repository): lib/live.js reads the
// firm's list from the database and passes it here before each enquiry. null means a live
// deployment where no list has been imported yet, so conflicts can't be checked and nothing
// is booked until a person has checked them.
let liveConflicts; // undefined: demo
export function useConflictRecords(list) { liveConflicts = list === undefined || list === null ? list : Array.isArray(list) ? list : []; }
const conflictRecords = () => (liveConflicts === undefined ? FIRM.conflictRecords : liveConflicts || []);
const conflictListMissing = () => liveConflicts === null;

// Role-aware first-pass screen (a person still confirms any hit):
//  - an EXISTING CLIENT appearing as the other side  -> conflict (we'd be acting against our own client)
//  - the enquirer being THE OTHER SIDE on a live matter -> conflict (they're our client's opponent)
//  - the enquirer's opponent also being the other side on one of our matters -> not a conflict, noted for info
function findConflicts(clientName, otherNames, freeText) {
  const conflicts = [];
  const notes = [];
  const text = ` ${norm(freeText)} `;
  for (const rec of conflictRecords()) {
    const r = norm(rec.name);
    const asOther = otherNames.find((n) => matchesRecord(n, rec)) || (r.length >= 6 && text.includes(` ${r} `) ? "(found in enquiry text)" : null);
    const asClient = matchesRecord(clientName, rec);
    const hit = { record: rec.name, relationship: rec.relationship, matter: rec.matter };
    if (rec.relationship === "existing client" && asOther && !asClient) {
      conflicts.push({ ...hit, why: "The enquirer's opponent is an existing client of the firm.", matched_on: asOther });
    } else if (rec.relationship !== "existing client" && asClient) {
      conflicts.push({ ...hit, why: "The enquirer is the other side on one of the firm's live matters.", matched_on: clientName });
    } else if (rec.relationship !== "existing client" && asOther) {
      notes.push(`${rec.name} is also the other side on one of our matters (${rec.matter}). Not a conflict, but worth telling the fee earner.`);
    }
  }
  return { conflicts, notes };
}

// Every email the agent causes goes through here, so the firm view can show an inbox.
// Settings sent from a visitor's browser are never trusted to send real email: otherwise
// anyone could write a template and use the demo to mail any address. They're simulated.
async function email(ctx, { to, toName, kind, subject, text }) {
  const result = ctx.customSettings && process.env.SEND_WITH_CUSTOM_SETTINGS !== "1"
    ? { sent: false, simulated: true, customised: true }
    : await sendEmail({ to, subject, text, audience: kind });
  const delivery = result.customised ? "simulated (this firm's own settings are used, so nothing is sent for real)"
    : deliveryOf(result);
  ctx.state.outbox.push({ to, to_name: toName, kind, subject, text, delivery, ...(result.needs_approval ? { needs_approval: true } : {}) });
  return { ...result, delivery };
}

// Texts go through here, so the firm view shows them alongside emails.
async function sendText(ctx, { to, toName, kind, subject, text }) {
  const result = await sendSms({ to, text });
  const delivery = result.sent ? "sent by text" : "simulated text message (no SMS provider configured)";
  ctx.state.outbox.push({ to, to_name: toName, kind, channel: "sms", subject, text, delivery });
  return { ...result, delivery };
}

// A client who called and replied to our text has a phone number but no email address:
// their messages go by text. Everyone else is emailed, as before.
const byText = (ctx) => ctx.channel === "sms" || (!ctx.contact.email && !!ctx.contact.phone);
const reachable = (ctx) => (byText(ctx) ? !!ctx.contact.phone : !!ctx.contact.email);
async function messageClient(ctx, msg) {
  if (!byText(ctx)) return email(ctx, { to: ctx.contact.email, toName: ctx.contact.name, kind: "client", ...msg });
  const body = msg.text.replace(/\breply to this email\b/gi, "reply to this text").replace(/\bthis email\b/gi, "this message");
  return sendText(ctx, { to: ctx.contact.phone, toName: ctx.contact.name, kind: "client", subject: msg.subject, text: body });
}
const afterHours = (ctx) => !!ctx.office?.after_hours;
const outOfHoursTag = (ctx) => (afterHours(ctx) ? " · OUT OF HOURS" : "");

// ---------- client message templates ----------
// The agent never writes free text to a client. It picks a template and the code fills
// the slots, so nothing it sends can drift into legal advice. The firm sets the wording in
// its settings; the "not legal advice" footer and the duty solicitor line are added in code.
// A client who wrote in Welsh gets the same email in Welsh first, then English underneath.
// The Welsh text is fixed in lib/language.js; the English half uses the firm's own wording.
// Out of hours the acknowledgements use fixed wording that says when the office reopens,
// so nothing promises "today" at midnight. Anything urgent also gets the 999 line.
function afterHoursMessage(ctx, template, values) {
  const tpl = AFTER_HOURS_TEMPLATES[template];
  const v = { ...values, reopens: ctx.office.reopens };
  const fill = (t) => t.replace(/\{([a-z_]+)\}/g, (_, p) => v[p] ?? "");
  const danger = template === "acknowledgement_priority" || isUrgent(ctx.summary.urgency) ? `\n\n${DANGER_LINE}` : "";
  return { subject: fill(tpl.subject), text: `${fill(tpl.body)}${danger}\n\nKind regards,\n${ctx.settings.firm_name}\n\n${FOOTER}` };
}

function clientMessage(ctx, template, input) {
  const b = ctx.state.booking;
  const values = {
    first_name: (ctx.contact.name || "there").split(" ")[0],
    firm_name: ctx.settings.firm_name,
    area: areaLabel(ctx.settings, ctx.summary.practice_area),
    booking_time: b?.label || "",
    booking_ref: b?.booking_id || "",
    documents: (input.documents || []).map((d) => `- ${d}`).join("\n"),
  };
  const policeStation = input.referral_type === "criminal_police_station";
  const en = afterHours(ctx) && AFTER_HOURS_TEMPLATES[template]
    ? afterHoursMessage(ctx, template, values)
    : renderTemplate(ctx.settings, template, values, { policeStation });
  if (ctx.summary.client_language !== "cy") return en;
  const cy = renderWelshTemplate(template, {
    ...values,
    first_name: (ctx.contact.name || "").split(" ")[0] || "chi",
    area: CY_AREA_LABELS[ctx.summary.practice_area] || values.area,
    booking_time: b ? slotLabelCy(b.slot_id) : "",
    documents: (input.documents || []).map((d) => `- ${CY_DOCUMENTS[d] || d}`).join("\n"),
  }, { policeStation, firmName: ctx.settings.firm_name });
  return bilingual(cy, en);
}

const languageLine = (ctx) => ctx.summary.client_language === "cy" ? "Client language: Welsh. Their own words and an English translation are in the note; emails to them go out in Welsh and English." : "";

// ---------- tool definitions (sent to Claude) ----------
export const TOOL_DEFINITIONS = [
  {
    name: "check_conflicts",
    description: "Check for conflicts of interest against the firm's existing clients and the other side on its live matters. Must be run before booking anything. Pass every other party named in the note or enquiry; the client's own name is checked automatically.",
    input_schema: { type: "object", properties: { names: { type: "array", items: { type: "string" } } }, required: ["names"] },
  },
  {
    name: "get_available_slots",
    description: "Get the next free consultation slots for this enquiry's department. Urgent matters only see the next two working days.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "book_consultation",
    description: "Book an initial phone consultation in one of the slots returned by get_available_slots. Only allowed once the conflict check is clear.",
    input_schema: { type: "object", properties: { slot_id: { type: "string" } }, required: ["slot_id"] },
  },
  {
    name: "send_client_message",
    description: "Email the client using an approved template. You cannot write free text to the client. Templates: acknowledgement_standard, acknowledgement_priority, booking_confirmation (needs a booking), request_documents (needs a booking; pick documents from the allowed list), out_of_scope_referral (only for matters the firm doesn't cover; set referral_type).",
    input_schema: {
      type: "object",
      properties: {
        template: { type: "string", enum: ["acknowledgement_standard", "acknowledgement_priority", "booking_confirmation", "request_documents", "out_of_scope_referral"] },
        documents: { type: "array", items: { type: "string" }, description: "request_documents only: exact strings from the allowed list for this practice area" },
        referral_type: { type: "string", enum: ["general", "criminal_police_station"], description: "out_of_scope_referral only" },
      },
      required: ["template"],
    },
  },
  {
    name: "alert_fee_earner",
    description: "Email the head of the relevant department about this enquiry. Use for urgent matters so a solicitor sees them today.",
    input_schema: { type: "object", properties: { reason: { type: "string", description: "One or two sentences: why they need to look at this now" } }, required: ["reason"] },
  },
  {
    name: "create_matter",
    description: "Record the enquiry in the firm's intake system with its outcome. Do this once, after the other actions.",
    input_schema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["consultation_booked", "awaiting_callback", "referred_elsewhere", "escalated"] },
        note: { type: "string", description: "One line for the intake team" },
      },
      required: ["status", "note"],
    },
  },
  {
    name: "escalate_to_human",
    description: "Stop and hand the enquiry to the practice manager. Use when the conflict check finds a possible conflict, when someone may be in danger, or when you're unsure what to do. After this you may only acknowledge the client, alert a fee earner, record the matter and finish.",
    input_schema: { type: "object", properties: { reason: { type: "string" } }, required: ["reason"] },
  },
  {
    name: "finish",
    description: "End the run once everything needed has been done.",
    input_schema: { type: "object", properties: { staff_summary: { type: "string", description: "One or two sentences for staff on what you did and why" } }, required: ["staff_summary"] },
  },
];

// ---------- handlers ----------
const refuse = (reason) => ({ ok: false, refused: true, error: reason });

export const HANDLERS = {
  async check_conflicts(ctx, { names = [] }) {
    const freeText = [ctx.enquiry, ...ctx.answers.map((a) => a.answer)].join(" ");
    const others = names.map(String).filter((n) => n && !sameName(n, ctx.contact.name));
    ctx.state.conflictChecked = true;
    if (conflictListMissing()) {
      ctx.state.conflictUnavailable = true;
      return { ok: true, status: "no_conflict_list", instruction: "The firm's conflict list hasn't been loaded, so conflicts can't be checked. Don't book. Acknowledge the client and record the matter as awaiting a call back; a person will check conflicts." };
    }
    const { conflicts, notes } = findConflicts(ctx.contact.name || "", others, freeText);
    if (conflicts.length) {
      ctx.state.conflictHit = true;
      ctx.state.conflictMatches = conflicts;
      return { ok: true, status: "possible_conflict", matches: conflicts, instruction: "Do not book or tell the client about the conflict. Escalate to a human." };
    }
    return { ok: true, status: "clear", names_checked: [ctx.contact.name, ...others].filter(Boolean), notes };
  },

  async get_available_slots(ctx) {
    const { practice_area, urgency } = ctx.summary;
    if (!inScope(practice_area, ctx.settings)) return refuse("The firm doesn't cover this practice area, so there is nothing to book.");
    // Live channels with no real diary connected: staff book the consultation themselves, so
    // nobody is ever sent a confirmation for a slot that only exists in a simulation.
    if (ctx.bookingsOff) return { ok: true, slots: [], note: "Staff book consultations for this firm, so there is nothing to book here. Send an acknowledgement (priority if urgent), alert the fee earner if urgent, and create the matter as awaiting_callback." };
    const slots = getAvailableSlots(ctx.diary, practice_area, urgency);
    return { ok: true, slots, note: slots.length ? undefined : "No free slots in the window. Alert the fee earner and acknowledge the client instead." };
  },

  async book_consultation(ctx, { slot_id }) {
    const s = ctx.state;
    if (ctx.bookingsOff) return refuse("Staff book consultations for this firm. Acknowledge the client and record the matter as awaiting_callback.");
    if (!s.conflictChecked) return refuse("Run check_conflicts before booking.");
    if (s.conflictHit) return refuse("Possible conflict found. Booking is blocked; escalate instead.");
    if (s.conflictUnavailable) return refuse("The conflict list isn't loaded, so nothing can be booked. Acknowledge the client and record the matter as awaiting a call back.");
    if (s.escalated) return refuse("This enquiry has been escalated to a person. Don't book it.");
    if (ctx.summary.urgency === "emergency") return refuse("Emergency matters go to a human, not the diary. Escalate instead.");
    if (!inScope(ctx.summary.practice_area, ctx.settings)) return refuse("The firm doesn't cover this practice area.");
    if (s.booking) return refuse(`Already booked (${s.booking.booking_id}).`);
    const res = bookSlot(ctx.diary, ctx.summary.practice_area, ctx.summary.urgency, String(slot_id || ""), ctx.contact.name);
    if (!res.ok) return refuse(res.error);
    s.booking = res.booking;
    return { ok: true, booking: res.booking };
  },

  async send_client_message(ctx, input) {
    const s = ctx.state;
    const t = input.template;
    const allowed = ["acknowledgement_standard", "acknowledgement_priority", "booking_confirmation", "request_documents", "out_of_scope_referral"];
    if (!allowed.includes(t)) return refuse("Unknown template.");
    if (!reachable(ctx)) return refuse(byText(ctx) ? "No client phone number." : "No client email address.");
    if (s.clientMessages.some((m) => m.template === t)) return refuse("That template has already been sent.");
    if (s.clientMessages.length >= 3) return refuse("Maximum of three client messages per enquiry.");
    if (s.conflictHit && !t.startsWith("acknowledgement")) return refuse("Possible conflict: only an acknowledgement may be sent.");
    if ((t === "booking_confirmation" || t === "request_documents") && !s.booking) return refuse("Needs a booking first.");
    if (t === "out_of_scope_referral" && inScope(ctx.summary.practice_area, ctx.settings)) return refuse("This matter is within the firm's practice areas.");
    if (t === "request_documents") {
      const list = areaFor(ctx.settings, ctx.summary.practice_area)?.documents || [];
      const docs = (input.documents || []).filter((d) => list.includes(d));
      if (!docs.length) return refuse(`Pick documents from this list: ${JSON.stringify(list)}`);
      input = { ...input, documents: docs };
    }
    const msg = clientMessage(ctx, t, input);
    const result = await messageClient(ctx, msg);
    s.clientMessages.push({ template: t, ...result });
    return { ok: true, template: t, channel: byText(ctx) ? "sms" : "email", delivery: result.delivery };
  },

  async alert_fee_earner(ctx, { reason = "" }) {
    if (ctx.state.alerted) return refuse(`${ctx.state.alerted.to} has already been alerted about this enquiry.`);
    const area = ctx.summary.practice_area;
    const dept = areaFor(ctx.settings, area);
    const to = dept ? { email: dept.email, name: dept.head } : ctx.settings.supervisor;
    const name = to.name;
    const text = [
      `New ${ctx.summary.urgency.toUpperCase()} enquiry: ${ctx.summary.headline}`,
      ``,
      `Why now: ${reason}`,
      ...(afterHours(ctx) ? [`Received out of hours (${ctx.office.received}). The client has been told we'll pick this up when we reopen at ${ctx.office.reopens}.`] : []),
      `Client: ${ctx.contact.name} · ${ctx.contact.email}${ctx.contact.phone ? " · " + ctx.contact.phone : ""}`,
      ctx.state.booking ? `Consultation booked: ${ctx.state.booking.label}` : `No consultation booked yet.`,
      ``,
      `Risk flags: ${ctx.summary.risk_flags.join("; ") || "none"}`,
      ...(languageLine(ctx) ? [languageLine(ctx)] : []),
    ].join("\n");
    const result = await email(ctx, { to: to.email, toName: name, kind: "staff", subject: `[${ctx.summary.urgency.toUpperCase()}${outOfHoursTag(ctx)}] ${ctx.summary.headline}`, text });
    ctx.state.alerted = { to: name, reason };
    return { ok: true, alerted: name, delivery: result.delivery };
  },

  async create_matter(ctx, { status, note = "" }) {
    if (ctx.state.matter) return refuse("Matter already created.");
    // The status has to match what actually happened, so the register can't say "booked"
    // when nothing was booked.
    const s = ctx.state;
    const actual = s.escalated ? "escalated" : s.booking ? "consultation_booked" : !inScope(ctx.summary.practice_area, ctx.settings) ? "referred_elsewhere" : "awaiting_callback";
    if (status !== actual) return refuse(`Status "${status}" doesn't match what happened. Use "${actual}".`);
    const result = await logToSheet({
      contact: ctx.contact,
      enquiry: ctx.enquiry,
      summary: ctx.summary,
      status,
      booking: ctx.state.booking ? `${ctx.state.booking.label} (${ctx.state.booking.booking_id})` : "",
      agent_note: note,
    });
    ctx.state.matter = { status, note, logged: result.logged, reason: result.reason };
    return { ok: true, status, logged_to_sheet: result.logged ? "yes" : `no (${result.reason})` };
  },

  async escalate_to_human(ctx, { reason = "" }) {
    if (ctx.state.escalated) return refuse("Already escalated.");
    const sup = ctx.settings.supervisor;
    const conflicts = (ctx.state.conflictMatches || []).map((m) => `${m.record} (${m.relationship}: ${m.matter})`).join("; ");
    const text = [
      `The intake agent has stopped and needs a person to take over.`,
      ``,
      `Reason: ${reason}`,
      conflicts ? `Possible conflict: ${conflicts}` : "",
      `Enquiry: ${ctx.summary.headline} (${ctx.summary.practice_area}, ${ctx.summary.urgency})`,
      `Client: ${ctx.contact.name} · ${ctx.contact.email}${ctx.contact.phone ? " · " + ctx.contact.phone : ""}`,
      afterHours(ctx) ? `Received out of hours (${ctx.office.received}).` : "",
      languageLine(ctx),
    ].filter((l) => l !== "").join("\n");
    const result = await email(ctx, { to: sup.email, toName: sup.name, kind: "staff", subject: `[ACTION NEEDED${outOfHoursTag(ctx)}] ${ctx.summary.headline}`, text });
    ctx.state.escalated = { to: sup.name, reason };
    // Nobody reads email at 2am. If someone may be in danger out of hours, the on-call
    // solicitor gets a text as well. Decided in code, so the model can't skip it.
    let onCall;
    if (afterHours(ctx) && ctx.summary.urgency === "emergency" && ON_CALL.phone) {
      const sms = [
        `${ctx.settings.firm_name} intake: EMERGENCY enquiry received ${ctx.office.received_time}.`,
        ctx.summary.headline,
        `Client: ${ctx.contact.name || "unknown"}${ctx.contact.phone ? `, ${ctx.contact.phone}` : ""}.`,
        "They've been told to call 999 if anyone is in danger. Full details are in your email.",
      ].join(" ");
      const r = await sendText(ctx, { to: ON_CALL.phone, toName: ON_CALL.name, kind: "staff", subject: "On-call: emergency enquiry", text: sms });
      ctx.state.onCall = { to: ON_CALL.name, at: ctx.office.received_time };
      onCall = { texted: ON_CALL.name, delivery: r.delivery };
    }
    return { ok: true, escalated_to: sup.name, delivery: result.delivery, ...(onCall ? { on_call: onCall } : {}) };
  },

  async finish(ctx, { staff_summary = "" }) {
    ctx.state.staffSummary = staff_summary;
    ctx.state.done = true;
    return { ok: true };
  },
};

export { inScope, isUrgent, AREA_LABELS, reachable };
