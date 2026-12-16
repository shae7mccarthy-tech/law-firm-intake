// Firm settings: what a firm can change without code.
//
//   - its name and practice manager
//   - its practice areas: switch built-in ones off, add its own, set who heads each one,
//     and which documents the agent may ask clients for
//   - urgency rules: phrases that always make an enquiry urgent, plus guidance for triage
//   - the wording of the five client email templates
//
// What a firm CANNOT change lives in code and ignores these settings: the conflict check
// before any booking, escalation of emergencies and conflicts, the 999 safety message,
// the two-working-day window for urgent bookings, the "not legal advice" footer on every
// client email, the duty solicitor line on police station referrals, the three-message cap,
// and the rule that the agent never writes free text to a client. Settings can make a matter
// more urgent but never less.
//
// cleanSettings() is the only way settings get into the app. It never throws: anything that
// fails a check falls back to the default for that field and is reported as a warning, so a
// bad setting can't break intake.
//
// Where the starting values come from: Tenet's standard wording and areas below, overlaid
// with the firm's own folder (firms/<firm-id>/, read by lib/firm.js). The folder goes through
// the same checks as the Settings tab, so it can't do anything the Settings tab can't.
//
// In this demo each visitor's settings live in their browser (like the diary) and are sent
// with every request, on top of the firm's folder. A real deployment would store them per
// firm behind a staff login, or write them back to the folder.

import { FIRM } from "./firm.js";

export const BUILT_IN_AREAS = [
  { key: "conveyancing", label: "Conveyancing",
    description: "buying, selling or remortgaging residential property, leases on purchase",
    documents: ["mortgage in principle", "photo ID", "proof of address", "memorandum of sale from the estate agent"] },
  { key: "family", label: "Family",
    description: "divorce, separation, child arrangements, financial settlements on separation",
    documents: ["marriage or civil partnership certificate", "any court papers", "details of the family home and mortgage"] },
  { key: "wills_probate", label: "Wills & Probate",
    description: "wills, probate, estate administration, lasting powers of attorney",
    documents: ["a copy of the will", "the death certificate", "a list of known assets and debts"] },
  { key: "employment", label: "Employment",
    description: "dismissal, redundancy, settlement agreements, discrimination, workplace disputes",
    documents: ["contract of employment", "dismissal letter or email", "last three months' payslips", "the grievance and any replies"] },
  { key: "personal_injury", label: "Personal Injury",
    description: "accidents causing injury (road, workplace, public place, clinical)",
    documents: ["details and photos of the accident", "GP or hospital notes", "receipts for any losses"] },
  { key: "dispute_resolution", label: "Dispute Resolution",
    description: "civil and commercial disputes, debts, unpaid invoices, contract disputes, landlord and tenant disputes, county court claims",
    documents: ["the claim form and all court papers", "the contract or order", "invoices and correspondence with the other side"] },
];
const BUILT_IN_KEYS = BUILT_IN_AREAS.map((a) => a.key);

export const TEMPLATE_KEYS = ["acknowledgement_standard", "acknowledgement_priority", "booking_confirmation", "request_documents", "out_of_scope_referral"];

// Which placeholders each template may use, and which it must use.
export const PLACEHOLDERS = {
  first_name: "The client's first name",
  firm_name: "Your firm's name",
  area: "The practice area, e.g. Family",
  booking_time: "The consultation time, e.g. Tue 16 Dec, 09:30",
  booking_ref: "The booking reference",
  documents: "The list of documents the agent picked",
};
export const TEMPLATE_RULES = {
  acknowledgement_standard: { allowed: ["first_name", "firm_name", "area"], required: [] },
  acknowledgement_priority: { allowed: ["first_name", "firm_name", "area"], required: [] },
  booking_confirmation: { allowed: ["first_name", "firm_name", "area", "booking_time", "booking_ref"], required: ["booking_time"] },
  request_documents: { allowed: ["first_name", "firm_name", "area", "booking_time", "booking_ref", "documents"], required: ["documents"] },
  out_of_scope_referral: { allowed: ["first_name", "firm_name"], required: [] },
};

export const DEFAULT_TEMPLATES = {
  acknowledgement_standard: {
    subject: "We've received your enquiry",
    body: "Dear {first_name},\n\nThank you for contacting {firm_name}. We've received your enquiry and a member of our team will be in touch, usually within one working day.",
  },
  acknowledgement_priority: {
    subject: "Your enquiry: we'll be in touch shortly",
    body: "Dear {first_name},\n\nThank you for contacting {firm_name}. We've marked your enquiry as a priority and someone will contact you as soon as possible, today if we can.",
  },
  booking_confirmation: {
    subject: "Your consultation: {booking_time}",
    body: "Dear {first_name},\n\nThank you for contacting {firm_name}. Your initial phone consultation with our {area} team is booked for {booking_time} (reference {booking_ref}). We'll call you on the number you gave us. If that time doesn't suit, just reply to this email.",
  },
  request_documents: {
    subject: "Before your consultation",
    body: "Dear {first_name},\n\nTo help us make the most of your consultation, it would be useful to have the following to hand if you have them:\n{documents}\n\nDon't worry if you can't find everything.",
  },
  out_of_scope_referral: {
    subject: "Your enquiry",
    body: "Dear {first_name},\n\nThank you for contacting {firm_name}. Unfortunately this isn't an area of law we cover, so we can't help on this occasion. The Law Society's Find a Solicitor service (solicitors.lawsociety.org.uk) can help you find a firm that does.",
  },
};

// Added by code to every client email. Not editable.
export const FOOTER = "This message is not legal advice, and we have not yet agreed to act for you.";
export const POLICE_STATION_LINE = "If someone is being held at a police station, they are entitled to free legal advice from the duty solicitor. They can ask the custody officer for this at any time.";

export const LIMITS = {
  areas: 10, label: 40, description: 240, documents: 8, document: 80, keywords: 15, keyword: 60,
  urgent_phrases: 20, urgent_phrase: 60, urgency_guidance: 600, subject: 120, body: 1500, name: 80,
};

// Tenet's standard starting point, before any firm's folder. Nobody to alert yet: a firm's
// folder must name its practice manager and department heads.
function tenetDefaults() {
  return {
    firm_name: "Your firm",
    supervisor: { name: "", email: "" },
    practice_areas: BUILT_IN_AREAS.map((a) => ({
      key: a.key, label: a.label, enabled: true, custom: false, description: a.description,
      head: "", email: "", documents: [...a.documents], keywords: [],
    })),
    urgency: { urgent_phrases: [], guidance: "" },
    templates: JSON.parse(JSON.stringify(DEFAULT_TEMPLATES)),
  };
}

const clone = (x) => JSON.parse(JSON.stringify(x));

// The firm's starting settings: Tenet's standards plus the firm's folder.
export function defaultSettings() {
  return clone(FIRM_DEFAULTS.settings);
}

// ---------- checks ----------
const EMAIL = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[a-z]{2,}$/i;
// Links and addresses are blocked in firm-written text: a template that can point clients
// somewhere is a phishing risk if settings are ever tampered with. These two are allowed
// because the referral template needs them.
const ALLOWED_DOMAINS = ["solicitors.lawsociety.org.uk", "lawsociety.org.uk", "gov.uk"];
const DOMAIN_LIKE = /\b(?:[a-z0-9-]+\.)+(?:com|net|org|uk|io|co|info|biz|me|app|xyz|ly|ie|eu|wales|cymru|site|online|link)\b/gi;

function linkProblem(text) {
  if (/https?:\/\/|www\./i.test(text)) return "links aren't allowed";
  if (/@/.test(text)) return "email addresses aren't allowed";
  const bad = (text.match(DOMAIN_LIKE) || []).find((d) => !ALLOWED_DOMAINS.some((ok) => d.toLowerCase() === ok || d.toLowerCase().endsWith("." + ok)));
  return bad ? `web addresses aren't allowed (${bad})` : null;
}

// Single line of plain text: strip control characters and angle brackets, trim, cap.
const line = (v, max) => String(v ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
// Multi-line plain text: keep newlines, drop other control characters and angle brackets.
const block = (v) => String(v ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f<>]/g, "").replace(/\n{3,}/g, "\n\n").trim();
const list = (v, maxItems, maxLen) => (Array.isArray(v) ? v : String(v ?? "").split("\n"))
  .map((x) => line(x, maxLen)).filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).slice(0, maxItems);

export const slugKey = (label) => line(label, 40).toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30);

// Settings from the Settings tab, checked against the firm's folder values.
export function cleanSettings(raw) {
  return cleanAgainst(defaultSettings(), raw);
}

function cleanAgainst(start, raw) {
  const d = clone(start);
  const warnings = [];
  if (!raw || typeof raw !== "object") return { settings: d, warnings, customised: false };
  const warn = (where, why) => warnings.push(`${where}: ${why}. Kept the previous value.`);

  // Firm and supervisor
  const out = clone(start);
  const name = line(raw.firm_name, LIMITS.name);
  if (name && !linkProblem(name)) out.firm_name = name;
  else if (raw.firm_name !== undefined && name !== d.firm_name) warn("Firm name", name ? linkProblem(name) : "it can't be empty");

  const sup = raw.supervisor || {};
  const supName = line(sup.name, LIMITS.name);
  if (supName) out.supervisor.name = supName;
  const supEmail = line(sup.email, 200);
  if (supEmail && EMAIL.test(supEmail)) out.supervisor.email = supEmail;
  else if (sup.email !== undefined && supEmail !== d.supervisor.email) warn("Practice manager email", "that isn't a valid email address");

  // Practice areas
  if (Array.isArray(raw.practice_areas)) {
    const byKey = new Map(d.practice_areas.map((a) => [a.key, a]));
    const seen = new Set();
    const areas = [];
    for (const r of raw.practice_areas.slice(0, LIMITS.areas + BUILT_IN_KEYS.length)) {
      if (!r || typeof r !== "object") continue;
      const builtIn = byKey.get(r.key);
      const label = line(r.label, LIMITS.label);
      const key = builtIn ? r.key : (/^[a-z][a-z0-9_]{1,30}$/.test(String(r.key || "")) ? r.key : slugKey(label));
      if (!key || key === "other" || seen.has(key) || (!builtIn && BUILT_IN_KEYS.includes(key))) {
        if (label) warn(`Practice area "${label}"`, "its name clashes with another area");
        continue;
      }
      if (!builtIn && areas.filter((a) => a.custom).length >= LIMITS.areas - BUILT_IN_KEYS.length) {
        warn(`Practice area "${label}"`, `a firm can have at most ${LIMITS.areas} areas`);
        continue;
      }
      const base = builtIn || { key, label, enabled: true, custom: true, description: "", head: "", email: "", documents: [], keywords: [] };
      const a = { ...base, documents: [...base.documents], keywords: [...base.keywords] };
      const where = `Practice area "${label || base.label}"`;
      if (label) a.label = label;
      else if (!builtIn) { warn(where, "it needs a name"); continue; }
      a.enabled = r.enabled !== false;
      const desc = line(r.description, LIMITS.description);
      if (desc) a.description = desc;
      if (!a.description) { warn(where, "it needs a short description so triage knows what belongs there"); continue; }
      const head = line(r.head, LIMITS.name);
      if (head) a.head = head;
      const em = line(r.email, 200);
      if (em && EMAIL.test(em)) a.email = em;
      else if (r.email !== undefined && em !== base.email) warn(`${where}, head's email`, "that isn't a valid email address");
      if (!a.head || !a.email) {
        // A custom area with nobody to alert falls back to the practice manager.
        a.head = a.head || out.supervisor.name;
        a.email = a.email || out.supervisor.email;
      }
      if (r.documents !== undefined) {
        const docs = list(r.documents, LIMITS.documents, LIMITS.document);
        const bad = docs.find((x) => linkProblem(x));
        if (bad) warn(`${where}, documents`, linkProblem(bad));
        else a.documents = docs;
      }
      if (r.keywords !== undefined) a.keywords = list(r.keywords, LIMITS.keywords, LIMITS.keyword).map((k) => k.toLowerCase());
      seen.add(key);
      areas.push(a);
    }
    // Built-in areas missing from the input are kept, switched off, so they can come back.
    for (const b of d.practice_areas) if (!seen.has(b.key)) areas.push({ ...b, enabled: false });
    if (!areas.some((a) => a.enabled)) {
      warnings.push("Practice areas: at least one must be switched on. Kept them all on.");
      for (const a of areas) if (!a.custom) a.enabled = true;
    }
    out.practice_areas = areas;
  }

  // Urgency rules: these can only raise urgency, see applyUrgencyRules.
  const u = raw.urgency || {};
  if (u.urgent_phrases !== undefined) {
    out.urgency.urgent_phrases = list(u.urgent_phrases, LIMITS.urgent_phrases, LIMITS.urgent_phrase)
      .map((p) => p.toLowerCase()).filter((p) => p.length >= 3);
  }
  if (u.guidance !== undefined) out.urgency.guidance = line(u.guidance, LIMITS.urgency_guidance);

  // Templates
  const t = raw.templates || {};
  for (const k of TEMPLATE_KEYS) {
    if (!t[k]) continue;
    const subject = line(t[k].subject, LIMITS.subject);
    const body = block(t[k].body).slice(0, LIMITS.body);
    const problem = templateProblem(k, subject, body);
    if (problem) warnings.push(`Email "${TEMPLATE_NAMES[k]}": ${problem}. Using the standard wording for that email.`);
    else out.templates[k] = { subject, body };
  }

  const customised = JSON.stringify(out) !== JSON.stringify(d);
  return { settings: out, warnings, customised };
}

export const TEMPLATE_NAMES = {
  acknowledgement_standard: "Acknowledgement",
  acknowledgement_priority: "Priority acknowledgement",
  booking_confirmation: "Booking confirmation",
  request_documents: "Documents to bring",
  out_of_scope_referral: "Referral elsewhere",
};

// Used by the Welsh, progress-update and complaints wording in a firm's folder, so every
// piece of firm-written text gets the same checks.
export function checkLine(v, max) {
  const value = line(v, max);
  return { value, problem: value ? linkProblem(value) : "it's empty" };
}
export function checkTemplate(key, raw) {
  const subject = line(raw?.subject, LIMITS.subject);
  const body = block(raw?.body).slice(0, LIMITS.body);
  const problem = templateProblem(key, subject, body);
  return problem ? { problem } : { value: { subject, body } };
}

function templateProblem(key, subject, body) {
  const rules = TEMPLATE_RULES[key];
  if (!subject) return "the subject is empty";
  if (body.length < 20) return "the message is too short";
  for (const text of [subject, body]) {
    const lp = linkProblem(text);
    if (lp) return lp;
    const used = [...text.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]);
    const unknown = used.find((p) => !rules.allowed.includes(p));
    if (unknown !== undefined) return `{${unknown}} can't be used here (you can use ${rules.allowed.map((p) => `{${p}}`).join(", ")})`;
    if (/[{}]/.test(text.replace(/\{[^{}]*\}/g, ""))) return "it has an unmatched { or }";
  }
  const missing = rules.required.find((p) => !body.includes(`{${p}}`) && !subject.includes(`{${p}}`));
  if (missing) return `it must include {${missing}}`;
  return null;
}

// ---------- helpers the app uses ----------
export const enabledAreas = (s) => s.practice_areas.filter((a) => a.enabled);
export const areaFor = (s, key) => enabledAreas(s).find((a) => a.key === key) || null;
export const areaLabel = (s, key) => s.practice_areas.find((a) => a.key === key)?.label || "";

// Fill a template. Values are substituted in one pass, so text a client typed (like their
// name) can't smuggle in another placeholder. The footer and police station line are added
// here, in code, whatever the firm's wording says.
export function renderTemplate(s, key, values, { policeStation = false } = {}) {
  const tpl = s.templates[key] || DEFAULT_TEMPLATES[key];
  const fill = (text) => text.replace(/\{([a-z_]+)\}/g, (_, p) => (values[p] ?? ""));
  const police = key === "out_of_scope_referral" && policeStation ? `\n\n${POLICE_STATION_LINE}` : "";
  const sign = `\n\nKind regards,\n${s.firm_name}\n\n${FOOTER}`;
  return { subject: fill(tpl.subject), text: `${fill(tpl.body)}${police}${sign}` };
}

// Firm urgency rules. They can raise standard or low to urgent. They never lower anything,
// and never touch emergency (that's for real danger, decided by triage and escalated).
export function applyUrgencyRules(s, result, text) {
  const phrases = s.urgency.urgent_phrases;
  if (!phrases.length || !["standard", "low"].includes(result.urgency)) return result;
  const hay = ` ${String(text || "").toLowerCase().replace(/\s+/g, " ")} `;
  const hit = phrases.find((p) => hay.includes(p));
  if (!hit) return result;
  const reason = `Firm rule: mentions "${hit}"`;
  return {
    ...result,
    urgency: "urgent",
    ...(result.urgency_reasons ? { urgency_reasons: [...result.urgency_reasons, reason] } : {}),
    ...(result.risk_flags ? { risk_flags: [...result.risk_flags, reason] } : {}),
  };
}

// Example output of each template for the settings page preview.
export function previewTemplates(s) {
  const area = enabledAreas(s)[0] || s.practice_areas[0];
  const values = {
    first_name: "Sam", firm_name: s.firm_name, area: area.label,
    booking_time: "Tue 16 Dec, 09:30", booking_ref: "BK-EXAMPLE",
    documents: (area.documents.length ? area.documents.slice(0, 3) : ["photo ID"]).map((x) => `- ${x}`).join("\n"),
  };
  return Object.fromEntries(TEMPLATE_KEYS.map((k) => [k, renderTemplate(s, k, values, { policeStation: k === "out_of_scope_referral" })]));
}

// The firm's folder, checked once at start-up. Problems are kept in firmWarnings and shown by
// `npm run check-firm`.
// (Down here so every check above is defined before it runs.)
const FIRM_DEFAULTS = (() => {
  const { settings, warnings } = cleanAgainst(tenetDefaults(), FIRM.settings);
  if (!settings.supervisor.email) warnings.push("firm.json practice_manager: needs a valid email, or escalations have nowhere to go.");
  for (const a of settings.practice_areas) {
    if (a.enabled && (!a.head || !a.email)) {
      warnings.push(`practice-areas.json "${a.key}": no head or email, so alerts go to the practice manager.`);
      a.head = a.head || settings.supervisor.name;
      a.email = a.email || settings.supervisor.email;
    }
  }
  return { settings, warnings };
})();
export const firmWarnings = [...FIRM.warnings, ...FIRM_DEFAULTS.warnings];
