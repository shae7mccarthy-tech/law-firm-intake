// Office hours, out-of-hours cover and missed-call text-back.
//
// Most enquiries to a high-street firm arrive when nobody can answer: in the evening, at the
// weekend, or while the receptionist is on another line. Here the agent still handles them,
// with three differences decided in code, not by the model:
//
//   1. The client is told plainly that the office is closed and when it reopens, and (for
//      anything urgent) to call 999 if anyone is in danger. The wording is fixed in code so
//      nothing promises a call-back the firm can't make.
//   2. An emergency out of hours also texts the on-call solicitor, as well as emailing the
//      practice manager, because nobody reads email at 2am.
//   3. Staff alerts are marked "out of hours" so the first person in knows what came in.
//
// A missed call gets a text straight back (fixed wording, no links) inviting the caller to
// reply with what they need. Their reply goes through the same triage and agent as a web
// enquiry, and the agent's messages to them go by text.
//
// The demo has no telephony account: calls and texts are simulated in the browser. A real
// deployment would connect the firm's phone line (e.g. Twilio or the firm's VoIP provider) to
// the "missed_call" action and send texts through the same provider.

import { BANK_HOLIDAYS } from "./calendar.js";
import { FIRM } from "./firm.js";

// Office hours and the on-call person come from the firm's folder (firms/<firm-id>/firm.json).
export const OFFICE_HOURS = FIRM.officeHours;

// Who is texted about an emergency out of hours. A real firm would set a rota.
export const ON_CALL = FIRM.onCall;

const pad = (n) => String(n).padStart(2, "0");
const toMin = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };

// The wall-clock date and time in the UK for a moment in time.
export function londonParts(date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short",
  }).formatToParts(date).map((x) => [x.type, x.value]));
  const iso = `${p.year}-${p.month}-${p.day}`;
  const dow = new Date(`${iso}T12:00:00Z`).getUTCDay();
  return { iso, dow, minutes: Number(p.hour) * 60 + Number(p.minute), time: `${p.hour}:${p.minute}` };
}

const isWorkingDay = (iso) => {
  const dow = new Date(`${iso}T12:00:00Z`).getUTCDay();
  return OFFICE_HOURS.days.includes(dow) && !BANK_HOLIDAYS.has(iso);
};
const nextDay = (iso) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};
const longDay = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const clock = (hhmm) => {
  const [h, m] = hhmm.split(":").map(Number);
  return `${h % 12 || 12}${m ? `:${pad(m)}` : ""}${h < 12 ? "am" : "pm"}`;
};

// Is the office open at this moment, and if not, when does it reopen?
export function officeStatus(at = new Date()) {
  const now = londonParts(at);
  const open = toMin(OFFICE_HOURS.open), close = toMin(OFFICE_HOURS.close);
  const received = `${clock(now.time)} on ${longDay(now.iso)}`;
  if (isWorkingDay(now.iso) && now.minutes >= open && now.minutes < close) {
    return { open: true, after_hours: false, received, received_time: now.time, received_date: now.iso };
  }
  let day = isWorkingDay(now.iso) && now.minutes < open ? now.iso : nextDay(now.iso);
  while (!isWorkingDay(day)) day = nextDay(day);
  const sameDay = day === now.iso;
  const tomorrow = day === nextDay(now.iso);
  const reopens = `${clock(OFFICE_HOURS.open)} ${sameDay ? "this morning" : tomorrow ? `tomorrow (${longDay(day)})` : `on ${longDay(day)}`}`;
  return { open: false, after_hours: true, received, received_time: now.time, received_date: now.iso, reopens, reopens_date: day };
}

// The demo lets the visitor pick when an enquiry "arrives" (e.g. tonight at 9:47pm) so the
// out-of-hours flow can be shown during the working day. Only times near now are accepted.
export function receivedAt(raw, now = Date.now()) {
  const t = Date.parse(raw);
  if (!raw || !Number.isFinite(t)) return new Date(now);
  if (t < now - 7 * 86400_000 || t > now + 3 * 86400_000) return new Date(now);
  return new Date(t);
}

// ---------- fixed wording ----------
// Out of hours, the two acknowledgement emails are replaced by these. They're in code, like
// the "not legal advice" footer, so a firm's own wording can't promise "today" at midnight.
export const AFTER_HOURS_TEMPLATES = {
  acknowledgement_standard: {
    subject: "We've received your enquiry",
    body: "Dear {first_name},\n\nThank you for contacting {firm_name}. Our office is closed at the moment. We've passed your enquiry to our {area} team and someone will be in touch after we reopen at {reopens}.",
  },
  acknowledgement_priority: {
    subject: "Your enquiry: we'll pick this up first thing",
    body: "Dear {first_name},\n\nThank you for contacting {firm_name}. Our office is closed at the moment, but we've marked your enquiry as a priority and it will be one of the first things our {area} team deals with when we reopen at {reopens}.",
  },
};
// The same two acknowledgements in Welsh, for clients who wrote in Welsh (they get Welsh first,
// English underneath, as with every other email). Should be checked by a native speaker.
export const CY_AFTER_HOURS_TEMPLATES = {
  acknowledgement_standard: {
    subject: "Rydym wedi cael eich ymholiad",
    body: "Annwyl {first_name},\n\nDiolch am gysylltu â {firm_name}. Mae ein swyddfa ar gau ar hyn o bryd. Rydym wedi anfon eich ymholiad at ein tîm {area} a bydd rhywun yn cysylltu â chi ar ôl i ni ailagor am {reopens}.",
  },
  acknowledgement_priority: {
    subject: "Eich ymholiad: byddwn yn delio ag ef y peth cyntaf",
    body: "Annwyl {first_name},\n\nDiolch am gysylltu â {firm_name}. Mae ein swyddfa ar gau ar hyn o bryd, ond rydym wedi nodi bod eich ymholiad yn flaenoriaeth a bydd yn un o'r pethau cyntaf y bydd ein tîm {area} yn delio ag ef pan fyddwn yn ailagor am {reopens}.",
  },
};
export const CY_DANGER_LINE = "Os ydych chi neu unrhyw un arall mewn perygl ar hyn o bryd, ffoniwch 999.";
const CY_DAYS = ["Dydd Sul", "Dydd Llun", "Dydd Mawrth", "Dydd Mercher", "Dydd Iau", "Dydd Gwener", "Dydd Sadwrn"];
const CY_MONTHS = ["Ionawr", "Chwefror", "Mawrth", "Ebrill", "Mai", "Mehefin", "Gorffennaf", "Awst", "Medi", "Hydref", "Tachwedd", "Rhagfyr"];

// "9am, Dydd Mercher 16 Rhagfyr": when the office reopens, in Welsh. Always the full date,
// which avoids getting "tomorrow" or a mutation wrong.
export function reopensCy(office) {
  if (!office?.reopens_date) return "";
  const d = new Date(`${office.reopens_date}T12:00:00Z`);
  const [h, m] = OFFICE_HOURS.open.split(":").map(Number);
  return `${h % 12 || 12}${m ? `:${pad(m)}` : ""}${h < 12 ? "am" : "pm"}, ${CY_DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${CY_MONTHS[d.getUTCMonth()]}`;
}

export const DANGER_LINE = "If you or anyone else is in danger right now, call 999.";

export function missedCallText({ firmName, office }) {
  const closed = office?.after_hours ? ` Our office is closed until ${office.reopens}, but you don't have to wait.` : "";
  return `Hi, this is ${firmName}. Sorry we missed your call.${closed} Reply to this text with a few words about what you need help with and we'll get it to the right solicitor. ${DANGER_LINE}`;
}

// What the agent is told about when and how an enquiry arrived. Empty for an ordinary web
// enquiry in office hours, so the agent's prompt (and the eval results) don't change.
export function arrivalBrief({ office, channel }) {
  const lines = [];
  if (office?.after_hours) {
    lines.push(`RECEIVED: ${office.received}, outside office hours. The office reopens at ${office.reopens}. Follow the same steps as usual (book the earliest suitable slot, alert urgent matters, escalate emergencies). The code adjusts the client wording and tells the on-call solicitor about emergencies.`);
  }
  if (channel === "sms") {
    lines.push("CHANNEL: the client called, nobody could answer, and they replied to our text. They have given no email address. Your client messages go to them by text message instead, using the same templates.");
  }
  return lines.length ? `\n${lines.join("\n")}\n` : "";
}
