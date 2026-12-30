// Reads a firm's conflict list for import into the live database (npm run staff -- conflicts-import).
// The file stays on the computer it's imported from and must never be committed to git.
//
// Accepts either:
//   - JSON: the same shape as firms/<id>/conflict-records.json, an array of
//     { "name": "...", "relationship": "existing client" | "other side on a live matter", "matter": "...", "kind": "person" }
//   - CSV with a header row: name,relationship,matter[,kind]  (Excel's "CSV UTF-8" works)
// Every entry is checked the same way as the firm folder's list; bad rows are skipped and reported.

import { cleanConflicts } from "./firm.js";

// One CSV line into fields. Handles quoted fields with commas and doubled quotes.
function csvFields(line) {
  const out = [];
  let cur = "", quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out.map((f) => f.trim());
}

export function parseConflictCsv(text) {
  const lines = String(text).replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const head = csvFields(lines[0]).map((h) => h.toLowerCase());
  const col = (n) => head.indexOf(n);
  if (col("name") < 0 || col("relationship") < 0) throw new Error('The CSV needs a header row with at least "name" and "relationship" columns.');
  return lines.slice(1).map((l) => {
    const f = csvFields(l);
    const rec = { name: f[col("name")], relationship: (f[col("relationship")] || "").toLowerCase(), matter: col("matter") >= 0 ? f[col("matter")] : "" };
    if (col("kind") >= 0 && (f[col("kind")] || "").toLowerCase() === "person") rec.kind = "person";
    return rec;
  });
}

// Returns { records, warnings }.
export function readConflictFile(filename, text) {
  const raw = /\.json$/i.test(filename) ? JSON.parse(text) : parseConflictCsv(text);
  if (!Array.isArray(raw)) throw new Error("The JSON file must be a list of entries.");
  const warnings = [];
  const records = cleanConflicts(raw, warnings, filename.split(/[\\/]/).pop());
  return { records, warnings };
}
