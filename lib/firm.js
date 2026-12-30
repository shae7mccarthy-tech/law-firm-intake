// The firm's own knowledge, read from its folder in firms/<firm-id>/.
//
// Each firm Tenet sets up gets one folder. Onboarding a firm means filling in that folder,
// not changing code. See firms/README.md for what goes in each file.
//
//   firms/<firm-id>/firm.json             name, practice manager, office hours, on-call person
//   firms/<firm-id>/practice-areas.json   areas on/off, heads, documents to bring and to chase
//   firms/<firm-id>/urgency.json          phrases that always make an enquiry urgent
//   firms/<firm-id>/emails/*.txt          the wording of the five client emails
//   firms/<firm-id>/emails/cy/*.txt       the same five emails in Welsh
//   firms/<firm-id>/welsh.json            Welsh names for the firm's areas and documents
//   firms/<firm-id>/progress-updates.json wording of each stage in a progress update
//   firms/<firm-id>/complaints.json       complaints handler and response deadline
//   firms/<firm-id>/conflict-records.json demo only: a real firm's come from Clio, LEAP etc.
//
// What a folder CANNOT change stays in code: the conflict check before any booking,
// emergency escalation and the 999 message, the "not legal advice" footer, the duty
// solicitor line, the out-of-hours wording, ID and proof of address on every document
// checklist, and the rule that the agent never writes free text to a client.
//
// This file only reads the folder. Every value is then checked by the same code that checks
// the Settings tab (lib/settings.js cleanSettings) or by the checks below, so a mistake in a
// folder falls back to a safe default with a warning instead of breaking intake. Run
// `npm run check-firm` to see the warnings before deploying.
//
// The demo firm, Harbour & Co, is fictional. Pick a firm with the FIRM_ID environment
// variable (default harbour-and-co).

import { readFileSync, existsSync } from "node:fs";

export const FIRMS_DIR = new URL("../firms/", import.meta.url);
export const DEFAULT_FIRM_ID = "harbour-and-co";
export const EMAIL_FILES = {
  acknowledgement_standard: "acknowledgement-standard.txt",
  acknowledgement_priority: "acknowledgement-priority.txt",
  booking_confirmation: "booking-confirmation.txt",
  request_documents: "request-documents.txt",
  out_of_scope_referral: "out-of-scope-referral.txt",
};

const DAY_NUMBERS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const line = (v, max) => String(v ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

// An email file is "Subject: ..." on the first line, a blank line, then the message.
export function parseEmailFile(text) {
  const t = String(text).replace(/\r\n?/g, "\n");
  const m = t.match(/^Subject:[ \t]*(.*)\n\n?([\s\S]*)$/i);
  if (!m) return null;
  return { subject: m[1].trim(), body: m[2].trim() };
}

function readJson(dir, file, warnings, required = true) {
  const url = new URL(file, dir);
  if (!existsSync(url)) {
    if (required) throw new Error(`Firm folder ${dir.pathname} is missing ${file}`);
    warnings.push(`${file}: not found, using the standard values.`);
    return undefined;
  }
  try {
    return JSON.parse(readFileSync(url, "utf8"));
  } catch (e) {
    throw new Error(`Firm folder ${dir.pathname}: ${file} isn't valid JSON (${e.message})`);
  }
}

function cleanHours(raw, warnings) {
  const d = { open: "09:00", close: "17:30", days: [1, 2, 3, 4, 5] };
  if (!raw) return d;
  const out = { ...d };
  if (HHMM.test(raw.open || "")) out.open = raw.open; else warnings.push("firm.json office_hours.open: use a time like 09:00. Using 09:00.");
  if (HHMM.test(raw.close || "") && raw.close > out.open) out.close = raw.close; else warnings.push("firm.json office_hours.close: use a time like 17:30, after opening. Using 17:30.");
  const days = (Array.isArray(raw.days) ? raw.days : []).map((x) => DAY_NUMBERS[String(x).slice(0, 3).toLowerCase()]);
  if (days.length && days.every((n) => n !== undefined)) out.days = [...new Set(days)].sort();
  else warnings.push("firm.json office_hours.days: list days like \"Mon\", \"Tue\". Using Monday to Friday.");
  return out;
}

function cleanOnCall(raw, practiceManager, warnings) {
  const name = line(raw?.name, 80);
  const phone = line(raw?.phone, 20);
  if (name && /^\+?[0-9 ]{10,16}$/.test(phone)) return { name, phone };
  warnings.push("firm.json on_call: needs a name and a UK phone number. Emergencies out of hours will only go to the practice manager by email.");
  return { name: practiceManager || "Practice manager", phone: "" };
}

export const RELATIONSHIPS = ["existing client", "other side on a live matter"];
// Also used to check a live firm's conflict list when it's imported into the database
// (scripts/staff.js conflicts-import), with `label` naming the file in any warning.
export function cleanConflicts(raw, warnings, label = "conflict-records.json") {
  if (!Array.isArray(raw)) return [];
  const out = [];
  raw.forEach((r, i) => {
    const name = line(r?.name, 120);
    if (!name || !RELATIONSHIPS.includes(r?.relationship)) {
      warnings.push(`${label} entry ${i + 1}: needs a name and a relationship of "${RELATIONSHIPS.join('" or "')}". Skipped.`);
      return;
    }
    out.push({ name, ...(r.kind === "person" ? { kind: "person" } : {}), relationship: r.relationship, matter: line(r.matter, 120) });
  });
  return out;
}

// Read one firm's folder. Throws only if the folder or a required file is missing or isn't
// valid JSON: that should stop a deploy, not quietly run with someone else's details.
export function loadFirm(id = process.env.FIRM_ID || DEFAULT_FIRM_ID, firmsDir = FIRMS_DIR) {
  if (!/^[a-z0-9][a-z0-9-]{0,60}$/.test(id)) throw new Error(`FIRM_ID "${id}" isn't a valid folder name`);
  const dir = new URL(`${id}/`, firmsDir);
  if (!existsSync(dir)) throw new Error(`No firm folder at firms/${id}/`);
  const warnings = [];

  const firm = readJson(dir, "firm.json", warnings);
  const areas = readJson(dir, "practice-areas.json", warnings);
  const urgency = readJson(dir, "urgency.json", warnings, false);
  const conflicts = readJson(dir, "conflict-records.json", warnings, false);

  const readEmails = (sub, required) => {
    const out = {};
    for (const [key, file] of Object.entries(EMAIL_FILES)) {
      const url = new URL(`${sub}${file}`, dir);
      if (!existsSync(url)) { if (required) warnings.push(`${sub}${file}: not found, using the standard wording.`); continue; }
      const parsed = parseEmailFile(readFileSync(url, "utf8"));
      if (parsed) out[key] = parsed;
      else warnings.push(`${sub}${file}: the first line must start "Subject:". Using the standard wording.`);
    }
    return out;
  };
  const templates = readEmails("emails/", true);

  // Optional: Welsh wording, progress-update wording and the complaints set-up. Each is
  // checked by the module that uses it (lib/language.js, lib/updates.js, lib/complaints.js).
  const welsh = { ...(readJson(dir, "welsh.json", warnings, false) || {}), templates: readEmails("emails/cy/", false) };
  const progressUpdates = readJson(dir, "progress-updates.json", warnings, false);
  const complaints = readJson(dir, "complaints.json", warnings, false);

  // The parts the Settings tab can also change, in the shape cleanSettings() expects.
  const settings = {
    firm_name: process.env.FIRM_NAME || firm.name,
    supervisor: firm.practice_manager || {},
    practice_areas: Array.isArray(areas) ? areas.map((a) => ({
      key: a.key, label: a.label, description: a.description, enabled: a.on !== false,
      head: a.head, email: a.email, documents: a.documents_to_bring, keywords: a.keywords,
    })) : undefined,
    urgency: urgency || {},
    templates,
  };
  const chase = Object.fromEntries((Array.isArray(areas) ? areas : [])
    .filter((a) => a && a.key && Array.isArray(a.documents_to_chase))
    .map((a) => [a.key, a.documents_to_chase.map(String)]));

  return {
    id,
    settings,
    chase,
    officeHours: cleanHours(firm.office_hours, warnings),
    onCall: cleanOnCall(firm.on_call, firm.practice_manager?.name, warnings),
    conflictRecords: cleanConflicts(conflicts, warnings),
    welsh,
    progressUpdates,
    complaints,
    warnings,
  };
}

const loaded = loadFirm();

// A live deployment (DATABASE_URL set) never uses the conflict list in the firm's folder:
// that folder is in git, and the repository is public, so a real firm's client list must
// never be there. Live mode reads the list from the database instead (imported with
// `npm run staff -- conflicts-import <file>`; see lib/live.js). Until one is imported,
// conflicts can't be checked, so nothing is booked and the agent's note says so.
const LIVE = !!process.env.DATABASE_URL;
if (LIVE && loaded.conflictRecords.length) {
  loaded.warnings.push(`Live mode ignores firms/${loaded.id}/conflict-records.json (${loaded.conflictRecords.length} entries). Import the firm's real list into the database with "npm run staff -- conflicts-import <file>", and keep it out of git.`);
}

// Kept in the same shape as before so the conflict check and API don't change.
export const FIRM = {
  id: loaded.id,
  name: loaded.settings.firm_name,
  settings: loaded.settings,
  chase: loaded.chase,
  officeHours: loaded.officeHours,
  onCall: loaded.onCall,
  conflictRecords: LIVE ? [] : loaded.conflictRecords,
  welsh: loaded.welsh,
  progressUpdates: loaded.progressUpdates,
  complaints: loaded.complaints,
  warnings: loaded.warnings,
};
