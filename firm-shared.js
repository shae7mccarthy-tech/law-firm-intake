// Shared by index.html (client form + staff view) and firm.html (back office).
// The simulated firm lives in this browser's localStorage, so each visitor gets their own
// firm: their own diary, matters and inbox. The diary is sent with each enquiry so the
// agent books around what's already there.

// ---------- where the firm's data is kept ----------
// Demo: this browser's localStorage. Live deployment (the server sets window.__LIVE__ after a
// staff login): the firm's database. The page reads and writes the same keys either way; in
// live mode each write is saved to the server with the version it was loaded at, so a change
// made meanwhile by someone else or by a scheduled agent is never silently overwritten.
const LIVE = (typeof window !== "undefined" && window.__LIVE__) || null;
const FirmStorage = LIVE ? liveStorage(LIVE) : {
  getItem: (k) => localStorage.getItem(k),
  setItem: (k, v) => localStorage.setItem(k, v),
  removeItem: (k) => localStorage.removeItem(k),
};

function liveStorage(live) {
  const section = Object.fromEntries(Object.entries(live.keys).map(([name, key]) => [key, name]));
  const cache = {}, version = {}, timers = {}, inFlight = {};
  let blocked = false;
  for (const [name, key] of Object.entries(live.keys)) {
    const s = live.state[name] || { data: null, version: 0 };
    if (s.data != null) cache[key] = JSON.stringify(s.data);
    version[name] = s.version || 0;
  }
  const pending = () => Object.keys(timers).length + Object.keys(inFlight).length > 0;

  function banner(text, button = "Refresh") {
    let b = document.getElementById("liveBanner");
    if (!b) {
      b = document.createElement("div");
      b.id = "liveBanner";
      b.setAttribute("role", "status");
      b.style.cssText = "position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:50;display:flex;gap:12px;align-items:center;max-width:92vw;padding:12px 16px;border-radius:6px;background:#171a18;color:#fff;font:14px/1.4 var(--sans,sans-serif);box-shadow:0 6px 24px rgba(0,0,0,.25)";
      document.body.appendChild(b);
    }
    b.innerHTML = `<span>${esc(text)}</span><button type="button" style="font:600 13px/1 var(--sans,sans-serif);padding:8px 12px;border:0;border-radius:4px;background:#fff;color:#171a18;cursor:pointer">${esc(button)}</button>`;
    b.querySelector("button").onclick = () => location.reload();
  }

  async function save(name, key) {
    delete timers[name];
    if (blocked) return;
    if (inFlight[name]) { timers[name] = setTimeout(() => save(name, key), 300); return; }
    inFlight[name] = true;
    const data = cache[key] == null ? null : JSON.parse(cache[key]);
    try {
      const res = await fetch("/api/state", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "put", key: name, data, version: version[name] }) });
      const out = await res.json().catch(() => ({}));
      if (res.ok) version[name] = out.version;
      else if (res.status === 401) { blocked = true; banner("You've been logged out, so that change wasn't saved. Log in again to carry on.", "Log in"); document.querySelector("#liveBanner button").onclick = () => location.assign("/login"); }
      else if (res.status === 409) { blocked = true; banner("This was changed meanwhile by a colleague or a scheduled agent, so your last change wasn't saved. Refresh to see the latest, then make it again."); }
      else banner(out.error || "Couldn't save your last change. Refresh and try again.");
    } catch {
      banner("Couldn't reach the server, so your last change may not be saved. Check your connection and refresh.");
    } finally {
      delete inFlight[name];
    }
  }

  // Check now and then for changes made elsewhere (new enquiries, the scheduled agents).
  setInterval(async () => {
    if (blocked || pending() || document.hidden) return;
    try {
      const res = await fetch("/api/state", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "versions" }) });
      if (res.status === 401) { blocked = true; banner("Your session has ended. Log in again to carry on.", "Log in"); document.querySelector("#liveBanner button").onclick = () => location.assign("/login"); return; }
      const { versions } = await res.json();
      if (Object.keys(versions || {}).some((n) => versions[n] > (version[n] || 0))) banner("New activity: an enquiry came in or a scheduled agent ran. Refresh to see it.");
    } catch {}
  }, 60_000);
  addEventListener("beforeunload", (e) => { if (pending()) { e.preventDefault(); e.returnValue = ""; } });

  const schedule = (key) => {
    const name = section[key];
    if (!name) return;
    clearTimeout(timers[name]);
    timers[name] = setTimeout(() => save(name, key), 400);
  };
  return {
    getItem: (k) => (k in cache ? cache[k] : null),
    setItem: (k, v) => { v = String(v); if (cache[k] === v) return; cache[k] = v; schedule(k); },
    removeItem: (k) => { if (!(k in cache)) return; delete cache[k]; schedule(k); },
  };
}

// The real UK time as "YYYY-MM-DDTHH:MM", for the live system's clocks.
function londonNow() {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

// Live mode: hide the demo's simulation controls, and show who is logged in.
if (LIVE && typeof document !== "undefined") {
  const st = document.createElement("style");
  st.textContent = `[data-view="simulate"], #resetFirm, #dcPlay, #dcStop, #dcNext, #dcDemo, #dcReset, #plPlay, #plStop, #plNext, #plDay, #plReset, #upPlay, #upStop, #upNext, #upReset,
    a.navlink[href^="/phone"], .dc-bar .simbar, #demoBanner, .live-hide { display: none !important; }`;
  document.head.appendChild(st);
  document.addEventListener("DOMContentLoaded", () => {
    const intro = document.querySelector(".intro");
    if (intro) {
      intro.querySelector(".eyebrow").textContent = "Back office";
      intro.querySelector("h2").textContent = "The firm's enquiries, diary and follow-up.";
      intro.querySelector("p").textContent = "Every enquiry from the website lands here: bookings in the diary, a matter in the register, and every email the agents wrote. Messages to new clients wait for you to approve them. The document chasing, progress update and follow-up agents run on their own each working day.";
    }
    const nav = document.querySelector("header nav");
    if (!nav) return;
    const who = document.createElement("span");
    who.style.cssText = "display:flex;gap:8px;align-items:center;font-size:13px";
    who.innerHTML = `<span>${esc(LIVE.staff.name)}</span><button type="button" class="navlink" id="logoutBtn">Log out</button>`;
    nav.appendChild(who);
    document.getElementById("logoutBtn").onclick = async () => {
      await fetch("/api/auth", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "logout" }) }).catch(() => {});
      location.assign("/login");
    };
  });
}

const FIRM_KEY = "harbour-firm-v1";
const SETTINGS_KEY = "harbour-settings-v1";
const INTEGRATIONS_KEY = "harbour-integrations-v1";

// Filled in with the firm's own practice areas once the firm loads (applyFirmLabels).
const AREA_LABELS = {
  conveyancing: "Conveyancing", family: "Family", wills_probate: "Wills & Probate",
  employment: "Employment", personal_injury: "Personal Injury",
  dispute_resolution: "Dispute Resolution", other: "Outside our services",
};
const AREA_COLOURS = {
  conveyancing: "#3b6e8f", family: "#8a4f7d", wills_probate: "#5b6b3a",
  employment: "#b0642a", personal_injury: "#2f7a6b", dispute_resolution: "#6a5acd",
};

const EXTRA_COLOURS = ["#9a3b3b", "#2b5f9e", "#7a6a2f", "#3f7f4f", "#8c5a2b", "#5d4b8a", "#2f6f7a", "#8a3f6b"];
function areaColour(k) {
  if (AREA_COLOURS[k]) return AREA_COLOURS[k];
  let h = 0;
  for (const c of String(k)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return EXTRA_COLOURS[h % EXTRA_COLOURS.length];
}
function applyFirmLabels(firm) {
  for (const [k, label] of Object.entries(firm?.areas || {})) AREA_LABELS[k] = label;
}

// ---------- firm settings ----------
// The firm's settings (practice areas, urgency rules, email wording) are saved in this browser
// and sent with every request. The server checks them every time (lib/settings.js), so
// nothing here is trusted. null means "use the defaults".
const FirmSettings = {
  load() {
    try { return JSON.parse(FirmStorage.getItem(SETTINGS_KEY)) || null; } catch { return null; }
  },
  save(s) {
    try { FirmStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch {}
  },
  reset() {
    try { FirmStorage.removeItem(SETTINGS_KEY); } catch {}
  },
};

// ---------- connected systems ----------
// Which diary (Outlook / Google Calendar), case system (Clio / LEAP) and CRM (Clio Grow /
// HubSpot) the firm has connected, saved in this browser. The server only ever reads the two ids from it, and
// choices made here can never switch on live sending (see lib/integrations.js).
const FirmIntegrations = {
  load() {
    try { return JSON.parse(FirmStorage.getItem(INTEGRATIONS_KEY)) || { diary: null, case: null, crm: null, connected_at: {} }; }
    catch { return { diary: null, case: null, crm: null, connected_at: {} }; }
  },
  save(s) {
    try { FirmStorage.setItem(INTEGRATIONS_KEY, JSON.stringify(s)); } catch {}
  },
  reset() {
    try { FirmStorage.removeItem(INTEGRATIONS_KEY); } catch {}
  },
};

const CONNECTOR_STYLE = {
  outlook: { mark: "O", colour: "#1f5fae" }, google: { mark: "G", colour: "#2f7d4f" },
  clio: { mark: "C", colour: "#1b6f8a" }, leap: { mark: "L", colour: "#6b3fa0" },
  clio_grow: { mark: "Gr", colour: "#2b8a6e" }, hubspot: { mark: "H", colour: "#c4532b" },
};
const connectorMark = (id, size = 18) => {
  const c = CONNECTOR_STYLE[id] || { mark: "?", colour: "#777" };
  return `<span class="cmark" style="--cc:${c.colour};width:${size}px;height:${size}px;font-size:${Math.round(size * 0.55)}px">${c.mark}</span>`;
};

// One line per connected system for a finished enquiry: what was copied where.
function renderSync(sync) {
  if (!sync?.length) return "";
  const label = { simulated: "Synced (demo)", synced: "Synced", skipped: "Not copied", failed: "Failed" };
  return `<ul class="sync">${sync.map((x, i) => `<li class="sync-${x.status}">
    ${connectorMark(x.connector)}
    <div><div><b>${esc(x.name)}</b> <span class="sync-st">${label[x.status] || x.status}</span>${x.external_id ? ` <span class="meta">${esc(x.external_id)}</span>` : ""}</div>
    <div class="sync-sum">${esc(x.summary)}</div>
    ${x.requests?.length ? `<details class="sync-req"><summary class="meta">Show what was sent (${x.requests.length} API call${x.requests.length > 1 ? "s" : ""})</summary>${x.requests.map((r) =>
      `<div class="req"><div class="meta"><b>${esc(r.method)}</b> ${esc(r.url)} · ${esc(r.label)}</div><pre>${esc(JSON.stringify(r.body, null, 2))}</pre></div>`).join("")}</details>` : ""}
    </div></li>`).join("")}</ul>`;
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ---------- store ----------
const FirmStore = {
  empty() {
    return { entries: [], matters: [], outbox: [], seededFor: null, nextMatter: 1 };
  },
  load() {
    try {
      const s = JSON.parse(FirmStorage.getItem(FIRM_KEY));
      if (s && Array.isArray(s.entries)) return s;
    } catch {}
    return FirmStore.empty();
  },
  save(s) {
    try { FirmStorage.setItem(FIRM_KEY, JSON.stringify(s)); } catch {}
  },
  reset() {
    try { FirmStorage.removeItem(FIRM_KEY); } catch {}
  },

  // A real firm's diary is never empty: block out some hearings and meetings so the agent
  // has to book around them. Added once for each new diary week.
  ensureSeed(s, window) {
    if (LIVE) return s; // a real diary never gets made-up hearings
    if (!window?.days?.length || s.seededFor === window.days[0].date) return s;
    const d = window.days.map((x) => x.date);
    const seed = [
      ["employment", 0, "09:30", "Tribunal hearing"], ["employment", 0, "11:00", "Tribunal hearing"],
      ["employment", 2, "14:00", "Client meeting"],
      ["conveyancing", 0, "14:00", "Completion day"], ["conveyancing", 1, "09:30", "Exchange calls"],
      ["family", 1, "09:30", "Court: FDR hearing"], ["family", 1, "11:00", "Court: FDR hearing"],
      ["wills_probate", 0, "09:30", "Will signing"], ["wills_probate", 3, "11:00", "Home visit"],
      ["dispute_resolution", 0, "11:00", "Mediation"], ["dispute_resolution", 0, "14:00", "Mediation"],
      ["personal_injury", 2, "14:00", "Medical expert call"], ["personal_injury", 0, "15:30", "Client meeting"],
    ];
    for (const [area, day, time, note] of seed) {
      if (!d[day]) continue;
      const slot_id = `${d[day]}T${time}`;
      if (!s.entries.some((e) => e.area === area && e.slot_id === slot_id)) s.entries.push({ area, slot_id, kind: "busy", note });
    }
    s.seededFor = window.days[0].date;
    return s;
  },

  diaryPayload(s) {
    return s.entries.map(({ area, slot_id, kind }) => ({ area, slot_id, kind }));
  },

  toggleBusy(s, area, slot_id) {
    const i = s.entries.findIndex((e) => e.area === area && e.slot_id === slot_id);
    if (i === -1) s.entries.push({ area, slot_id, kind: "busy", note: "Blocked out" });
    else if (s.entries[i].kind === "busy") s.entries.splice(i, 1);
    return s;
  },

  // Record a finished agent run as a matter, its booking and its emails.
  record(s, { contact, enquiry, summary, agent, simTime }) {
    const id = `M-${String(s.nextMatter++).padStart(4, "0")}`;
    const at = new Date().toISOString();
    s.matters.unshift({ id, at, simTime: simTime || null, contact, enquiry, summary, agent });
    if (agent?.booking) {
      const synced = (agent.sync || []).find((x) => x.kind === "diary" && (x.status === "simulated" || x.status === "synced"));
      s.entries.push({ area: summary.practice_area, slot_id: agent.booking.slot_id, kind: "booking", matter_id: id, client: contact.name, note: summary.headline, synced: synced?.connector || null });
    }
    for (const m of agent?.outbox || []) s.outbox.unshift({ ...m, matter_id: id, at, simTime: simTime || null });
    return id;
  },
};

// ---------- describing agent steps ----------
const TEMPLATE_LABELS = {
  acknowledgement_standard: "acknowledgement", acknowledgement_priority: "priority acknowledgement",
  booking_confirmation: "booking confirmation", request_documents: "documents to bring", out_of_scope_referral: "referral elsewhere",
};
const STATUS_LABELS = { consultation_booked: "consultation booked", awaiting_callback: "awaiting callback", referred_elsewhere: "referred elsewhere", escalated: "escalated to a person" };
const OUTCOME_LABELS = { booked: "Booked", escalated: "Escalated", referred: "Referred", awaiting_callback: "Awaiting callback", needs_review: "Needs review" };

const stepTitle = (tool) => ({
  check_conflicts: "Conflict check", get_available_slots: "Diary", book_consultation: "Booking",
  send_client_message: "Client email", alert_fee_earner: "Alert", create_matter: "Record matter",
  escalate_to_human: "Escalation", finish: "Finish",
}[tool] || tool);

function describeStep(t) {
  const r = t.result || {};
  if (t.tool === "model_error") return { what: "AI service error", detail: r.error, cls: "stop", icon: "!" };
  if (t.tool === "time_limit") return { what: "Stopped for time", detail: r.error, cls: "stop", icon: "!" };
  if (r.refused || r.ok === false) return { what: stepTitle(t.tool), detail: `Blocked by guardrail: ${r.error}`, cls: "refused", icon: "✕" };
  switch (t.tool) {
    case "check_conflicts":
      return r.status === "possible_conflict"
        ? { what: "Conflict check", detail: `Possible conflict: ${r.matches.map((m) => `${m.record}. ${m.why}`).join(" ")}`, cls: "stop", icon: "!" }
        : { what: "Conflict check", detail: `Clear. Checked ${r.names_checked.join(", ")}.${r.notes?.length ? " Note: " + r.notes.join(" ") : ""}` };
    case "get_available_slots":
      return { what: "Checked the diary", detail: r.slots.length ? `${r.slots.length} free slots shown, earliest ${r.slots[0].label}.` : "No free slots in the window." };
    case "book_consultation":
      return { what: "Booked a consultation", detail: `${r.booking.label} · ref ${r.booking.booking_id}` };
    case "send_client_message":
      if (/^waiting for staff approval/.test(r.delivery || "")) return { what: "Wrote to the client", detail: `Template: ${TEMPLATE_LABELS[r.template] || r.template} · held for a member of staff to approve` };
      return { what: r.channel === "sms" ? "Texted the client" : "Emailed the client", detail: `Template: ${TEMPLATE_LABELS[r.template] || r.template} · ${r.delivery}` };
    case "alert_fee_earner":
      return { what: `Alerted ${r.alerted}`, detail: t.input.reason };
    case "create_matter":
      return { what: "Recorded the matter", detail: `Status: ${STATUS_LABELS[r.status] || r.status} · intake sheet: ${r.logged_to_sheet}` };
    case "escalate_to_human":
      return { what: `Escalated to ${r.escalated_to}`, detail: `${t.input.reason}${r.on_call ? ` Out of hours, so ${r.on_call.texted} was also texted.` : ""}`, cls: "stop", icon: "!" };
    case "finish":
      return { what: "Finished", detail: t.input.staff_summary };
    default:
      return { what: t.tool, detail: JSON.stringify(r) };
  }
}

function renderSteps(trail) {
  let n = 0;
  return `<ol class="steps">${trail.map((t) => {
    const d = describeStep(t);
    n++;
    const tag = t.by === "safety-net" ? `<span class="tag">Safety net</span>` : "";
    return `<li class="${d.cls || ""}"><span class="dot">${d.icon || n}</span><div><div class="what">${esc(d.what)}${tag}</div><div class="detail">${esc(d.detail)}</div></div></li>`;
  }).join("")}</ol>`;
}

function outcomeHeadline(a) {
  return {
    booked: `Consultation booked for ${esc(a.booking?.label)}`,
    escalated: "Stopped and handed to a person",
    referred: "Referred elsewhere",
    awaiting_callback: "Awaiting a call back",
  }[a.outcome] || esc(a.outcome);
}

async function firmApi(payload) {
  const settings = payload.settings === undefined ? FirmSettings.load() : payload.settings;
  const conn = FirmIntegrations.load();
  const integrations = { diary: conn.diary, case: conn.case, crm: conn.crm || null };
  const res = await fetch("/api/triage", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ integrations, ...payload, ...(settings ? { settings } : {}) }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || "Something went wrong. Please try again.");
    err.status = res.status;
    throw err;
  }
  return data;
}

// Styles for the connected-systems pieces, shared by both pages.
(function addSyncStyles() {
  if (typeof document === "undefined" || document.getElementById("sync-styles")) return;
  const st = document.createElement("style");
  st.id = "sync-styles";
  st.textContent = `
  .cmark { display: inline-grid; place-items: center; flex: none; border-radius: 4px; background: var(--cc); color: #fff; font-family: var(--sans, sans-serif); font-weight: 600; line-height: 1; vertical-align: -3px; }
  .sync { list-style: none; margin: 4px 0 0; padding: 0; }
  .sync li { display: grid; grid-template-columns: 22px 1fr; gap: 10px; padding: 10px 0; border-bottom: 1px solid var(--line, #e5dfd7); font-size: 14px; }
  .sync li:last-child { border-bottom: 0; }
  .sync .sync-st { font: 500 10px/1 var(--mono, monospace); letter-spacing: .05em; text-transform: uppercase; padding: 3px 6px; border-radius: 3px; margin-left: 4px; background: #dff6e2; color: #2f6b3a; vertical-align: 1px; }
  .sync li.sync-skipped .sync-st { background: #f3ead6; color: #7d5e22; }
  .sync li.sync-failed .sync-st { background: #f7e4df; color: #a2382a; }
  .sync .sync-sum { color: var(--ink-2, #454341); margin-top: 2px; }
  .sync-req { margin-top: 6px; }
  .sync-req summary { cursor: pointer; }
  .sync-req .req { margin-top: 8px; }
  .sync-req pre { margin: 4px 0 0; max-height: 220px; overflow: auto; background: #1d211f; color: #e6efe8; font: 400 11.5px/1.45 var(--mono, monospace); padding: 10px 12px; border-radius: 4px; white-space: pre-wrap; word-break: break-word; }`;
  document.head.appendChild(st);
})();
