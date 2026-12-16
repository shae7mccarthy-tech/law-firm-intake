// Check a firm's folder before deploying it.
//
//   npm run check-firm                 checks firms/harbour-and-co (or $FIRM_ID)
//   npm run check-firm -- new-firm-id  checks firms/new-firm-id
//
// Prints what the agent will use for that firm and every problem found. Exits with an error
// if there are problems, so a half-filled folder can't go live by accident.

const id = process.argv[2] || process.env.FIRM_ID || "harbour-and-co";
process.env.FIRM_ID = id;

let mods;
try {
  mods = await Promise.all([import("../lib/settings.js"), import("../lib/documents.js"), import("../lib/firm.js"), import("../lib/language.js"), import("../lib/updates.js"), import("../lib/complaints.js")]);
} catch (e) {
  console.error(`\n✗ ${e.message}\n`);
  process.exit(1);
}
const [{ defaultSettings, firmWarnings, enabledAreas }, { itemsFor, ITEMS, firmChaseWarnings }, { FIRM }, { firmWelshWarnings, CY_AREA_LABELS }, { firmProgressWarnings, SCHEDULE }, { firmComplaintsWarnings, LIMITS }] = mods;
const s = defaultSettings();
const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

console.log(`\nFirm folder: firms/${id}/`);
console.log(`Name: ${s.firm_name}`);
console.log(`Practice manager (gets every escalation): ${s.supervisor.name} <${s.supervisor.email}>`);
console.log(`Office hours: ${FIRM.officeHours.open}-${FIRM.officeHours.close}, ${FIRM.officeHours.days.map((d) => days[d]).join(" ")}`);
console.log(`On call out of hours: ${FIRM.onCall.phone ? `${FIRM.onCall.name}, ${FIRM.onCall.phone}` : "nobody (email only)"}`);
console.log(`\nPractice areas:`);
for (const a of s.practice_areas) {
  const chase = itemsFor(a.key).map((k) => ITEMS[k].label).join(", ");
  console.log(`  ${a.enabled ? "✓" : "✗ off"} ${a.label}${a.enabled ? ` → ${a.head} <${a.email}>` : ""}${a.enabled && chase ? `\n      chases: ${chase}` : ""}`);
}
console.log(`\nUrgent phrases: ${s.urgency.urgent_phrases.length ? s.urgency.urgent_phrases.join(", ") : "none"}`);
console.log(`Conflict records (demo): ${FIRM.conflictRecords.length}`);
const complaintsBy = FIRM.complaints?.handler?.name && !firmComplaintsWarnings.some((w) => /handler/.test(w)) ? FIRM.complaints.handler.name : `${s.supervisor.name} (practice manager)`;
console.log(`Complaints: handled by ${complaintsBy}, final response within ${LIMITS.final_response_days} days`);
console.log(`Progress updates: a "no news" update after ${SCHEDULE.no_news_after} working days`);
const noWelsh = enabledAreas(s).filter((a) => !CY_AREA_LABELS[a.key]).map((a) => a.label);
if (noWelsh.length) console.log(`Welsh: no Welsh name for ${noWelsh.join(", ")} (Welsh emails will use the English name)`);
console.log(`Areas switched on: ${enabledAreas(s).length}`);

const problems = [...firmWarnings, ...firmChaseWarnings, ...firmWelshWarnings, ...firmProgressWarnings, ...firmComplaintsWarnings];
if (problems.length) {
  console.log(`\n✗ ${problems.length} problem${problems.length === 1 ? "" : "s"}:`);
  for (const p of problems) console.log(`  - ${p}`);
  process.exit(1);
}
console.log(`\n✓ No problems found.\n`);
