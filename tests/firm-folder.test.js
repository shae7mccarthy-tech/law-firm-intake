// Firm folders (firms/<firm-id>/): the firm's own knowledge lives in files, and every file is
// checked by the same code as the Settings tab, so a mistake can't weaken a guardrail.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";

process.env.DEMO_MODE = "1";
const { loadFirm, parseEmailFile, FIRMS_DIR } = await import("../lib/firm.js");
const { cleanSettings, defaultSettings, firmWarnings, renderTemplate } = await import("../lib/settings.js");
const { chaseLists, firmChaseWarnings } = await import("../lib/documents.js");
const { welshWording, firmWelshWarnings, CY_TEMPLATES } = await import("../lib/language.js");
const { progressWording, firmProgressWarnings } = await import("../lib/updates.js");
const { complaintsSetup, firmComplaintsWarnings, LIMITS: COMPLAINT_LIMITS } = await import("../lib/complaints.js");

// Every problem a folder can have, from every module that reads it.
const allWarnings = (f) => [
  ...f.warnings, ...chaseLists(f.chase).warnings, ...cleanSettings(f.settings).warnings,
  ...welshWording(f.welsh).warnings, ...progressWording(f.progressUpdates).warnings, ...complaintsSetup(f.complaints).warnings,
];

const FIXTURES = new URL("./fixtures/firms/", import.meta.url);

test("the demo firm's folder loads with no problems", () => {
  assert.deepEqual(firmWarnings, []);
  assert.deepEqual(firmChaseWarnings, []);
  assert.deepEqual(firmWelshWarnings, []);
  assert.deepEqual(firmProgressWarnings, []);
  assert.deepEqual(firmComplaintsWarnings, []);
  assert.equal(COMPLAINT_LIMITS.final_response_days, 56);
  assert.deepEqual(COMPLAINT_LIMITS.reminder_days, [14, 28, 42, 49]);
  assert.match(CY_TEMPLATES.booking_confirmation.body, /Annwyl \{first_name\}/);
  const s = defaultSettings();
  assert.equal(s.firm_name, "Harbour & Co Solicitors");
  assert.equal(s.practice_areas.find((a) => a.key === "conveyancing").head, "Rhian Price");
});

test("every folder in firms/ loads and passes every check", () => {
  const ids = readdirSync(FIRMS_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  assert.ok(ids.length >= 2);
  for (const id of ids) {
    assert.deepEqual(allWarnings(loadFirm(id)), [], id);
  }
});

test("a second firm gets its own areas, wording and urgency without any code change", () => {
  const f = loadFirm("example-valley-law");
  const { settings } = cleanSettings(f.settings);
  const on = settings.practice_areas.filter((a) => a.enabled).map((a) => a.key);
  assert.deepEqual(on.sort(), ["conveyancing", "farm_and_land", "wills_probate"]);
  assert.ok(settings.urgency.urgent_phrases.includes("completion date"));
  assert.equal(f.officeHours.open, "08:30");
  const ack = renderTemplate(settings, "acknowledgement_standard", { first_name: "Sam", firm_name: settings.firm_name, area: "Conveyancing" });
  assert.match(ack.text, /We're a small team/);
  // The fixed footer is still added by code, whatever the firm's wording says.
  assert.match(ack.text, /not legal advice/);
});

test("a second firm can set its own Welsh, progress-update and complaints details", () => {
  const f = loadFirm("example-valley-law");
  assert.equal(welshWording(f.welsh).area_labels.farm_and_land, "Ffermydd a Thir");
  const p = progressWording(f.progressUpdates);
  assert.equal(p.schedule.no_news_after, 7);
  assert.equal(p.schedule.max_client_emails, 40); // fixed, a folder can't raise it
  assert.match(p.stages.conveyancing.find((x) => x.key === "completed").next, /deeds pack/);
  assert.equal(p.stages.conveyancing.length, 10); // stages reworded, never added or removed
  const c = complaintsSetup(f.complaints);
  assert.equal(c.limits.final_response_days, 28);
  assert.deepEqual(c.limits.reminder_days, [7, 14, 21]);
  assert.equal(c.handler.name, "Dafydd Jones (partner and COLP)");
});

test("folder wording can't add links or stretch the complaints deadline past 8 weeks", () => {
  const w = welshWording({ area_labels: { family: "gweler www.example.com" }, templates: { acknowledgement_standard: { subject: "Helo", body: "Annwyl {first_name}, ewch i https://evil.example nawr os gwelwch yn dda." } } });
  assert.equal(w.area_labels.family, "Cyfraith Teulu");
  assert.doesNotMatch(w.templates.acknowledgement_standard.body, /evil/);
  assert.equal(w.warnings.length, 2);
  const p = progressWording({ conveyancing: { stages: { exchanged: { next: "Email us at help@firm.example" }, made_up: { next: "x" } }, waiting: { lender: "" } }, criminal: {}, no_news_after_days: 30 });
  assert.doesNotMatch(JSON.stringify(p.stages), /help@/);
  assert.equal(p.schedule.no_news_after, 5);
  assert.equal(p.warnings.length, 5);
  const c = complaintsSetup({ final_response_days: 90, handler: { name: "Bob" } });
  assert.equal(c.limits.final_response_days, 56);
  assert.equal(c.handler, null);
  assert.equal(c.warnings.length, 2);
});

test("a firm's folder can't drop ID and proof of address from document chasing", () => {
  const { lists } = chaseLists({ conveyancing: ["source_of_funds"], family: [] });
  for (const area of ["conveyancing", "family"]) {
    assert.ok(lists[area].includes("photo_id"));
    assert.ok(lists[area].includes("proof_of_address"));
  }
});

test("mistakes in a folder fall back to safe values and are reported", () => {
  const f = loadFirm("broken-firm", FIXTURES);
  const all = [...f.warnings, ...chaseLists(f.chase).warnings];
  const has = (re) => assert.ok(all.some((w) => re.test(w)), `expected a warning matching ${re}\n${all.join("\n")}`);
  has(/office_hours.open/);
  has(/office_hours.days/);
  has(/on_call/);
  has(/conflict-records.json entry 2/);
  has(/acknowledgement-priority.txt: the first line must start "Subject:"/);
  has(/passport_photo/);
  assert.equal(f.officeHours.open, "09:00");
  assert.equal(f.onCall.phone, "");
  assert.equal(f.conflictRecords.length, 1);

  const { settings, warnings } = cleanSettings(f.settings);
  // A link in an email is refused: the standard wording is used instead.
  assert.ok(warnings.some((w) => /Acknowledgement.*links aren't allowed/.test(w)), warnings.join("\n"));
  assert.doesNotMatch(settings.templates.acknowledgement_standard.body, /evil/);
  // A bad email address or a link in a document list is refused too.
  assert.ok(warnings.some((w) => /head's email/.test(w)));
  assert.ok(warnings.some((w) => /documents/.test(w)));
  assert.doesNotMatch(JSON.stringify(settings.practice_areas), /scam/);
});

test("a missing folder stops start-up instead of running with the wrong firm's details", () => {
  assert.throws(() => loadFirm("no-such-firm"), /No firm folder/);
  assert.throws(() => loadFirm("../etc"), /isn't a valid folder name/);
});

test("email files: subject line, blank line, message", () => {
  assert.deepEqual(parseEmailFile("Subject: Hi {first_name}\n\nDear {first_name},\n\nThanks.\n"), { subject: "Hi {first_name}", body: "Dear {first_name},\n\nThanks." });
  assert.equal(parseEmailFile("Dear Sam"), null);
});
