// Firm folders (firms/<firm-id>/): the firm's own knowledge lives in files, and every file is
// checked by the same code as the Settings tab, so a mistake can't weaken a guardrail.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";

process.env.DEMO_MODE = "1";
const { loadFirm, parseEmailFile, FIRMS_DIR } = await import("../lib/firm.js");
const { cleanSettings, defaultSettings, firmWarnings, renderTemplate } = await import("../lib/settings.js");
const { chaseLists, firmChaseWarnings } = await import("../lib/documents.js");

const FIXTURES = new URL("./fixtures/firms/", import.meta.url);

test("the demo firm's folder loads with no problems", () => {
  assert.deepEqual(firmWarnings, []);
  assert.deepEqual(firmChaseWarnings, []);
  const s = defaultSettings();
  assert.equal(s.firm_name, "Harbour & Co Solicitors");
  assert.equal(s.practice_areas.find((a) => a.key === "conveyancing").head, "Rhian Price");
});

test("every folder in firms/ loads and passes every check", () => {
  const ids = readdirSync(FIRMS_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  assert.ok(ids.length >= 2);
  for (const id of ids) {
    const f = loadFirm(id);
    assert.deepEqual(f.warnings, [], id);
    assert.deepEqual(chaseLists(f.chase).warnings, [], id);
    const { warnings } = cleanSettings(f.settings);
    assert.deepEqual(warnings, [], id);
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
