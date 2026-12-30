// The firm's database, for a real ("live") deployment. Only used when DATABASE_URL is set;
// the public demo never loads this file and keeps everything in the visitor's browser.
//
// Postgres, through the "pg" driver (the project's only dependency, loaded only in live mode).
// Use a Postgres hosted in the UK or EU, for example Neon or Supabase in their London region
// (eu-west-2), so stored client data sits next to the app's Vercel region (lhr1). Note that
// enquiries are still sent to Claude for triage, which is processed outside the UK.
//
// What's stored:
//   firm_state  The back office's data, one JSON document per section and firm (diary and
//               matters, settings, connections, document files, pipeline leads, progress
//               updates). The same shapes the demo keeps in the browser, so the pages and the
//               agents' rules didn't need rewriting. Each document has a version number so two
//               people (or a person and the scheduled agents) can't silently overwrite each other.
//   staff       Staff logins: scrypt password hashes and two-factor (authenticator app) secrets.
//   sessions    Who is logged in. Only a hash of each session token is stored.
//   rate_hits   Rate limits that survive restarts and are shared by every server instance.
//   agent_runs  One row per scheduled run, so the same run never happens twice. Also one per
//               inbound email (a hash of its message id), so a retry isn't handled twice.
//   audit       Who did what, and when.
//   conflicts   The firm's conflict list (clients and the other side on live matters), one row
//               per firm, replaced on each import. Never kept in git: see lib/firm.js.

//   messages    Every message the agent wrote to a client, held until a member of staff approves
//               it. Only an approved one is ever sent (lib/approvals.js, lib/notify.js).

// The sections of the back office that are stored, and the browser key each one replaces.
export const STATE_KEYS = {
  firm: "harbour-firm-v1",                 // diary entries, matters, inbox
  settings: "harbour-settings-v1",         // firm settings (Settings tab)
  integrations: "harbour-integrations-v1", // connected diary / case system / CRM
  docs: "harbour-docs-v1",                 // document chasing files
  pipeline: "harbour-pipeline-v1",         // follow-up leads
  updates: "harbour-updates-v1",           // progress updates and complaints
};

const MAX_DOC_BYTES = 5_000_000; // one section of one firm; far above what a small firm needs

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS firm_state (
    firm_id TEXT NOT NULL, key TEXT NOT NULL, data JSONB, version INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_by TEXT, PRIMARY KEY (firm_id, key));
  CREATE TABLE IF NOT EXISTS staff (
    id SERIAL PRIMARY KEY, firm_id TEXT NOT NULL, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'staff', password_hash TEXT NOT NULL,
    totp_secret TEXT, totp_enabled BOOLEAN NOT NULL DEFAULT false, totp_last_step BIGINT NOT NULL DEFAULT 0,
    disabled BOOLEAN NOT NULL DEFAULT false, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_login TIMESTAMPTZ);
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY, staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
    mfa_ok BOOLEAN NOT NULL DEFAULT false, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL, ip TEXT);
  CREATE TABLE IF NOT EXISTS rate_hits (bucket TEXT NOT NULL, at TIMESTAMPTZ NOT NULL DEFAULT now());
  CREATE INDEX IF NOT EXISTS rate_hits_bucket_at ON rate_hits (bucket, at);
  CREATE TABLE IF NOT EXISTS agent_runs (
    firm_id TEXT NOT NULL, agent TEXT NOT NULL, slot TEXT NOT NULL, ran_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    summary JSONB, PRIMARY KEY (firm_id, agent, slot));
  CREATE TABLE IF NOT EXISTS audit (
    id BIGSERIAL PRIMARY KEY, firm_id TEXT NOT NULL, at TIMESTAMPTZ NOT NULL DEFAULT now(), who TEXT NOT NULL,
    action TEXT NOT NULL, detail JSONB);
  CREATE INDEX IF NOT EXISTS audit_firm_at ON audit (firm_id, at);
  CREATE TABLE IF NOT EXISTS conflicts (
    firm_id TEXT PRIMARY KEY, records JSONB NOT NULL, imported_at TIMESTAMPTZ NOT NULL DEFAULT now(), imported_by TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS messages (
    id UUID PRIMARY KEY, firm_id TEXT NOT NULL, matter_id TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    recipient TEXT NOT NULL, to_name TEXT, subject TEXT NOT NULL, body TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'declined')),
    decided_by TEXT, decided_at TIMESTAMPTZ, delivery TEXT);
  CREATE INDEX IF NOT EXISTS messages_firm_status ON messages (firm_id, status, created_at);
`;

let pool = null;
let ready = null;

export const isLive = () => !!process.env.DATABASE_URL;

// Opens the pool and makes sure the tables exist. Safe to call on every request.
export function openDb(url = process.env.DATABASE_URL) {
  if (ready) return ready;
  ready = (async () => {
    if (!url) throw new Error("DATABASE_URL isn't set");
    const { default: pg } = await import("pg");
    const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url) || url.includes("host=/");
    // Hosted Postgres needs TLS. A serverless function should hold very few connections.
    pool = new pg.Pool({ connectionString: url, max: Number(process.env.DB_POOL_MAX) || 3, ssl: local || /sslmode=disable/.test(url) ? false : { rejectUnauthorized: true } });
    await pool.query(SCHEMA);
    return pool;
  })();
  ready.catch(() => { ready = null; });
  return ready;
}

export async function q(sql, params = []) {
  const p = await openDb();
  return (await p.query(sql, params)).rows;
}

// For tests.
export async function closeDb() {
  if (pool) await pool.end();
  pool = null;
  ready = null;
}

// ---------- the back office's data ----------
export async function getState(firmId, key) {
  const [row] = await q("SELECT data, version, updated_at, updated_by FROM firm_state WHERE firm_id = $1 AND key = $2", [firmId, key]);
  if (!row) return { data: null, version: 0, updated_at: null, updated_by: null };
  return { data: row.data, version: row.version, updated_at: row.updated_at, updated_by: row.updated_by };
}

export async function getAllState(firmId) {
  const rows = await q("SELECT key, data, version FROM firm_state WHERE firm_id = $1", [firmId]);
  const out = Object.fromEntries(Object.keys(STATE_KEYS).map((k) => [k, { data: null, version: 0 }]));
  for (const r of rows) if (r.key in out) out[r.key] = { data: r.data, version: r.version };
  return out;
}

export async function stateVersions(firmId) {
  const rows = await q("SELECT key, version FROM firm_state WHERE firm_id = $1", [firmId]);
  const out = Object.fromEntries(Object.keys(STATE_KEYS).map((k) => [k, 0]));
  for (const r of rows) if (r.key in out) out[r.key] = r.version;
  return out;
}

function encode(data) {
  const text = data == null ? null : JSON.stringify(data);
  if (text && text.length > MAX_DOC_BYTES) throw Object.assign(new Error("Too much data to save"), { status: 413 });
  return text;
}

// Write only if the stored version is still baseVersion (compare-and-swap in one statement,
// so it's safe across server instances without holding a transaction open).
async function casWrite(firmId, key, data, baseVersion, who) {
  const text = encode(data);
  const rows = Number(baseVersion) === 0
    ? await q(`INSERT INTO firm_state (firm_id, key, data, version, updated_by) VALUES ($1, $2, $3::jsonb, 1, $4)
        ON CONFLICT (firm_id, key) DO UPDATE SET data = excluded.data, version = 1, updated_at = now(), updated_by = excluded.updated_by
        WHERE firm_state.version = 0 RETURNING version`, [firmId, key, text, who])
    : await q(`UPDATE firm_state SET data = $3::jsonb, version = version + 1, updated_at = now(), updated_by = $4
        WHERE firm_id = $1 AND key = $2 AND version = $5 RETURNING version`, [firmId, key, text, who, Number(baseVersion)]);
  return rows[0]?.version ?? null;
}

// Save a section from a staff member's browser. baseVersion is the version they loaded: if
// someone else (or a scheduled run) has saved since, nothing is written and the caller gets
// { conflict: true } with the current copy, so no one's work is overwritten without notice.
export async function putState(firmId, key, data, baseVersion, who) {
  if (!(key in STATE_KEYS)) throw new Error(`Unknown section "${key}"`);
  const v = await casWrite(firmId, key, data, baseVersion, who);
  if (v == null) return { conflict: true, ...(await getState(firmId, key)) };
  return { conflict: false, version: v };
}

// Read, change and save a section (used by the server itself: new enquiries and the scheduled
// agents). fn gets the current data (or null) and returns the new data, or undefined to leave
// it unchanged. If someone saves in between, it reads again and re-applies fn.
export async function updateState(firmId, key, fn, who) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const cur = await getState(firmId, key);
    const next = await fn(structuredClone(cur.data));
    if (next === undefined) return cur;
    const v = await casWrite(firmId, key, next, cur.version, who);
    if (v != null) return { data: next, version: v };
  }
  throw new Error(`Couldn't save ${key}: it kept changing`);
}

// ---------- rate limits ----------
// Counts a hit and says whether the bucket is over its limit for the window.
export async function rateHit(bucket, limit, windowSeconds) {
  await q("INSERT INTO rate_hits (bucket) VALUES ($1)", [bucket]);
  const [r] = await q("SELECT COUNT(*)::int AS n FROM rate_hits WHERE bucket = $1 AND at > now() - make_interval(secs => $2)", [bucket, windowSeconds]);
  return r.n > limit;
}
export async function rateCount(bucket, windowSeconds) {
  const [r] = await q("SELECT COUNT(*)::int AS n FROM rate_hits WHERE bucket = $1 AND at > now() - make_interval(secs => $2)", [bucket, windowSeconds]);
  return r.n;
}
export async function rateNote(bucket) {
  await q("INSERT INTO rate_hits (bucket) VALUES ($1)", [bucket]);
}

// ---------- audit ----------
export async function audit(firmId, who, action, detail = null) {
  await q("INSERT INTO audit (firm_id, who, action, detail) VALUES ($1, $2, $3, $4::jsonb)", [firmId, String(who), action, detail == null ? null : JSON.stringify(detail)]);
}
export async function recentAudit(firmId, limit = 100) {
  return q("SELECT at, who, action, detail FROM audit WHERE firm_id = $1 ORDER BY id DESC LIMIT $2", [firmId, limit]);
}

// ---------- the conflict list ----------
// The firm's list, or null if none has been imported (then nothing is booked; see lib/tools.js).
export async function getConflicts(firmId) {
  const [row] = await q("SELECT records, imported_at, imported_by FROM conflicts WHERE firm_id = $1", [firmId]);
  return row ? { records: row.records, imported_at: row.imported_at, imported_by: row.imported_by } : null;
}
// Replaces the whole list (an import is a full copy of the firm's current list).
export async function putConflicts(firmId, records, who) {
  await q(`INSERT INTO conflicts (firm_id, records, imported_by) VALUES ($1, $2::jsonb, $3)
    ON CONFLICT (firm_id) DO UPDATE SET records = excluded.records, imported_at = now(), imported_by = excluded.imported_by`,
  [firmId, JSON.stringify(records), String(who)]);
}

// ---------- scheduled runs ----------
// Claim a slot (e.g. documents / 2026-12-16). Returns false if it already ran, so the same
// morning run never happens twice, even across restarts or two overlapping cron calls.
export async function claimRun(firmId, agent, slot) {
  const rows = await q("INSERT INTO agent_runs (firm_id, agent, slot) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING slot", [firmId, agent, slot]);
  return rows.length === 1;
}
export async function finishRun(firmId, agent, slot, summary) {
  await q("UPDATE agent_runs SET summary = $4::jsonb WHERE firm_id = $1 AND agent = $2 AND slot = $3", [firmId, agent, slot, JSON.stringify(summary)]);
}
export async function recentRuns(firmId, limit = 20) {
  return q("SELECT agent, slot, ran_at, summary FROM agent_runs WHERE firm_id = $1 AND agent <> 'inbound' ORDER BY ran_at DESC LIMIT $2", [firmId, limit]);
}
