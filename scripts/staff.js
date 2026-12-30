// Manage staff logins for a live deployment. Needs DATABASE_URL (in .env or the environment).
//
//   npm run staff -- add <email> "<Full name>" [admin]   new login; prints a one-off password
//   npm run staff -- list                                who has a login
//   npm run staff -- reset <email>                       new password, logs them out everywhere
//   npm run staff -- reset-2fa <email>                   new password and two-factor set-up (lost phone)
//   npm run staff -- disable <email> | enable <email>    stop or restore someone's access
//   npm run staff -- audit [n]                           the last n entries of the audit log
//   npm run staff -- runs                                the scheduled agents' recent runs
//   npm run staff -- enquiries [n]                       the last n enquiries: area, urgency, outcome
//   npm run staff -- conflicts-import <file.csv|file.json>  replace the firm's conflict list
//   npm run staff -- conflicts                           when the list was last imported, and its size
//
// The conflict list lives only in the database. Keep the file you import from outside this
// repository (it's public) and delete it once imported. CSV columns: name,relationship,matter[,kind]
// where relationship is "existing client" or "other side on a live matter" and kind is "person"
// for individuals. Until a list is imported, nothing is booked: a person checks conflicts.
//
// Passwords are generated, shown once and never stored in plain text. Give each person
// theirs in person or by phone, not in the same email as the link.

import fs from "node:fs";
import { randomBytes } from "node:crypto";

if (fs.existsSync(".env")) {
  for (const line of fs.readFileSync(".env", "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
if (!process.env.DATABASE_URL) {
  console.error("Set DATABASE_URL first (the live database).");
  process.exit(1);
}

const { openDb, closeDb, recentAudit, recentRuns, audit, getConflicts, putConflicts, getState } = await import("../lib/db.js");
const { readConflictFile } = await import("../lib/conflict-import.js");
const { addStaff, listStaff, setPassword, setDisabled } = await import("../lib/auth.js");
const { FIRM } = await import("../lib/firm.js");

// 20 characters from an alphabet without look-alikes (no 0/O, 1/l/I).
function newPassword() {
  const a = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const b = randomBytes(20);
  return Array.from(b, (x) => a[x % a.length]).join("").replace(/(.{5})(?!$)/g, "$1-");
}

const [cmd, ...args] = process.argv.slice(2);
await openDb();
try {
  switch (cmd) {
    case "add": {
      const [email, name, role] = args;
      const password = newPassword();
      await addStaff({ firmId: FIRM.id, email, name, password, role: role === "admin" ? "admin" : "staff" });
      console.log(`Added ${name} <${email}> to ${FIRM.name}.\nOne-off password: ${password}\nThey'll set up two-factor the first time they log in.`);
      break;
    }
    case "list":
      for (const s of await listStaff(FIRM.id)) {
        console.log(`${s.disabled ? "[disabled] " : ""}${s.name} <${s.email}> ${s.role}, two-factor ${s.totp_enabled ? "on" : "not set up yet"}, last login ${s.last_login ? new Date(s.last_login).toISOString() : "never"}`);
      }
      break;
    case "reset":
    case "reset-2fa": {
      const password = newPassword();
      await setPassword(args[0], password, { resetTwoFactor: cmd === "reset-2fa" });
      console.log(`New password for ${args[0]}: ${password}${cmd === "reset-2fa" ? "\nThey'll set up two-factor again when they log in." : ""}`);
      break;
    }
    case "disable":
    case "enable":
      await setDisabled(args[0], cmd === "disable");
      console.log(`${args[0]} ${cmd}d.`);
      break;
    case "audit":
      for (const a of (await recentAudit(FIRM.id, Number(args[0]) || 50)).reverse()) {
        console.log(`${new Date(a.at).toISOString()}  ${a.who.padEnd(28)} ${a.action}${a.detail ? "  " + JSON.stringify(a.detail) : ""}`);
      }
      break;
    case "runs":
      for (const r of await recentRuns(FIRM.id, 30)) console.log(`${new Date(r.ran_at).toISOString()}  ${r.agent.padEnd(10)} ${r.slot}  ${JSON.stringify(r.summary)}`);
      break;
    case "enquiries": {
      const { data } = await getState(FIRM.id, "firm");
      for (const m of (data?.matters || []).slice(0, Number(args[0]) || 30)) {
        console.log([m.id, m.at, m.contact?.email, m.summary?.practice_area || "-", m.summary?.urgency, m.agent?.outcome, `alerted: ${m.agent?.alerted?.to || m.agent?.escalated?.to || "no one"}`].join("  "));
      }
      break;
    }
    case "conflicts-import": {
      const file = args[0];
      if (!file || !fs.existsSync(file)) throw new Error("Give the path of the CSV or JSON file to import.");
      const { records, warnings } = readConflictFile(file, fs.readFileSync(file, "utf8"));
      for (const w of warnings) console.warn(`Skipped: ${w}`);
      if (!records.length) throw new Error("No valid entries found, so nothing was imported.");
      const who = process.env.USER || process.env.USERNAME || "admin script";
      await putConflicts(FIRM.id, records, who);
      await audit(FIRM.id, who, "conflicts_imported", { entries: records.length, skipped: warnings.length }); // counts only, no names
      console.log(`Imported ${records.length} entries for ${FIRM.name}${warnings.length ? ` (${warnings.length} skipped)` : ""}. The live system uses them within a minute.\nNow delete ${file} from this computer if you don't need it.`);
      break;
    }
    case "conflicts": {
      const c = await getConflicts(FIRM.id);
      console.log(c ? `${c.records.length} entries, imported ${new Date(c.imported_at).toISOString()} by ${c.imported_by}.` : "No conflict list imported yet: nothing will be booked until one is.");
      break;
    }
    default:
      console.log(fs.readFileSync(new URL(import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("//")).map((l) => l.slice(3)).join("\n"));
  }
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await closeDb();
}
