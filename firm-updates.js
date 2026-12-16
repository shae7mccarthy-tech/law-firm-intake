// Back office: the Updates tab, for the progress-update agent (lib/updates.js) and the
// complaints desk (lib/complaints.js). Loaded after firm.html's own script and
// firm-documents.js (whose dc-* styles it reuses). Everything is inside this function so
// nothing clashes with other scripts' names.
//
// Files and complaints live in this browser, like the diary. The rules run on the server
// (/api/updates) on every action, and the simulated clock lets you watch six weeks of a
// conveyancing purchase, a probate file and a complaint in under a minute.

(() => {
  const KEY = "harbour-updates-v1";
  const $u = (id) => document.getElementById(id);
  let cat = null;
  let st = null; // { today, files, complaints, nextId, nextComplaint, scripts }
  let busy = false, playing = false, stopPlay = false;

  const blank = (today) => ({ today, files: [], complaints: [], nextId: 1, nextComplaint: 1, scripts: {} });
  const load = () => { try { const s = JSON.parse(FirmStorage.getItem(KEY)); if (s && Array.isArray(s.files)) return { complaints: [], ...s }; } catch {} return null; };
  const save = () => { try { FirmStorage.setItem(KEY, JSON.stringify(st)); } catch {} };
  const origReset = FirmStore.reset;
  FirmStore.reset = () => { origReset(); try { FirmStorage.removeItem(KEY); } catch {} if (cat) { st = blank(cat.today); render(); } };

  async function api(payload) {
    const settings = FirmSettings.load();
    const res = await fetch("/api/updates", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, ...(settings ? { settings } : {}) }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Something went wrong.");
    return data;
  }

  // ---------- dates ----------
  const pad = (n) => String(n).padStart(2, "0");
  const D = (iso) => new Date(`${iso}T12:00:00Z`);
  const addDays = (iso, n) => { const d = D(iso); d.setUTCDate(d.getUTCDate() + n); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
  const fmt = (iso, o) => D(iso).toLocaleDateString("en-GB", { timeZone: "UTC", ...o });
  const short = (iso) => fmt(iso, { weekday: "short", day: "numeric", month: "short" });
  const daysBetween = (a, b) => Math.round((D(b) - D(a)) / 86400000);

  // ---------- inbox ----------
  function toInbox(emails, date) {
    if (!emails?.length) return;
    store = FirmStore.load();
    for (const e of emails) store.outbox.unshift({ ...e, matter_id: e.matter_id || e.file_id || "", at: new Date().toISOString(), simTime: short(date) });
    FirmStore.save(store);
    renderAll();
  }
  const replaceIn = (list, x) => { const i = list.findIndex((y) => y.id === x.id); if (i === -1) list.push(x); else list[i] = x; };
  const withFile = (emails, f) => emails.map((e) => ({ ...e, file_id: f.id, matter_id: f.matter_id }));

  // ---------- actions ----------
  async function openFor({ matter_id, contact, area }) {
    const id = `U-${String(st.nextId++).padStart(3, "0")}`;
    const r = await api({ action: "open", id, matter_id, contact, area, date: st.today });
    replaceIn(st.files, r.file); save(); toInbox(withFile(r.emails, r.file), st.today);
    return r.file;
  }
  async function nextDay() {
    st.today = addDays(st.today, 1);
    const files = st.files.filter((f) => f.status !== "complete");
    const complaints = st.complaints.filter((c) => c.status === "open");
    if (files.length || complaints.length) {
      const r = await api({ action: "day", files, complaints, date: st.today });
      r.files.forEach((f) => replaceIn(st.files, f));
      r.complaints.forEach((c) => replaceIn(st.complaints, c));
      toInbox(r.emails, st.today);
    }
    save();
  }
  async function staff(f, op, extra = {}) {
    const r = await api({ action: "staff", file: f, op, ...extra, date: st.today });
    replaceIn(st.files, r.file); save(); toInbox(withFile(r.emails, r.file), st.today);
  }
  async function reply(f, text) {
    const complaint_id = `C-${String(st.nextComplaint).padStart(3, "0")}`;
    const r = await api({ action: "reply", file: f, text, complaint_id, date: st.today });
    replaceIn(st.files, r.file);
    if (r.complaint) { st.nextComplaint++; replaceIn(st.complaints, r.complaint); }
    save(); toInbox(withFile(r.emails, r.file), st.today);
  }
  async function respond(c) {
    const r = await api({ action: "respond", complaint: c, date: st.today });
    replaceIn(st.complaints, r.complaint); save();
  }

  // ---------- the demo: three files, six weeks ----------
  // Days count from the day the files are opened. Fictional people. Each step runs after
  // that day's morning run, like a fee earner working through the day.
  const DEMO = [
    { contact: { name: "Hannah Price", email: "hannah.price@example.com" }, area: "conveyancing", script: {
      1: [["stage", "searches_ordered"], ["waiting", "contract"]],
      6: [["stage", "contract_received"], ["waiting", "council"]],
      8: [["reply", "Hi, any news on the searches?"]],
      14: [["stage", "enquiries_raised"], ["waiting", "seller_solicitor"]],
      20: [["chased"]],
      22: [["stage", "searches_back"]],
      24: [["stage", "mortgage_offer"]],
      27: [["reply", "Any update? Thanks"]],
      30: [["stage", "enquiries_answered"]],
      34: [["stage", "report_sent"], ["waiting", "client"]],
      38: [["waiting", "chain"]],
      41: [["stage", "exchanged"]],
    } },
    { contact: { name: "Rachel Hopkins", email: "rachel.hopkins@example.com" }, area: "wills_probate", script: {
      2: [["stage", "assets_requested"], ["waiting", "banks"]],
      14: [["chased"]],
      15: [["reply", "Thank you for keeping me posted, it really helps."]],
      21: [["stage", "valuations_back"]],
      28: [["stage", "tax_done"]],
      30: [["stage", "grant_applied"], ["waiting", "registry"]],
    } },
    { contact: { name: "Dylan Morgan", email: "dylan.morgan@example.com" }, area: "conveyancing", script: {
      2: [["stage", "searches_ordered"], ["waiting", "council"]],
      9: [["reply", "Can we still complete before the end of March? My mortgage offer runs out then."]],
      23: [["reply", "Honestly this is not good enough. It has been weeks, nobody calls me back and the council searches still aren't in. I want to make a complaint."]],
      37: [["respond"]],
    } },
  ];
  const DEMO_DAYS = 42;

  async function loadDemo() {
    st = blank(cat.today);
    for (const d of DEMO) {
      if (!firm.departments[d.area]) continue;
      store = FirmStore.load();
      const m = store.matters.find((x) => x.contact?.name === d.contact.name);
      const f = await openFor({ matter_id: m?.id || "", contact: d.contact, area: d.area });
      st.scripts[f.id] = { start: st.today, script: d.script };
    }
    save();
  }

  async function runScripts() {
    for (const [id, s] of Object.entries(st.scripts || {})) {
      const day = daysBetween(s.start, st.today);
      for (const step of s.script[day] || []) {
        const f = st.files.find((x) => x.id === id);
        if (!f) continue;
        if (step[0] === "stage") await staff(f, "stage", { stage: step[1] });
        else if (step[0] === "waiting") await staff(st.files.find((x) => x.id === id), "waiting", { waiting_on: step[1] });
        else if (step[0] === "chased") await staff(f, "chased");
        else if (step[0] === "reply") { render(`Reading ${f.client.name.split(" ")[0]}'s reply…`); await reply(f, step[1]); }
        else if (step[0] === "respond") { const c = st.complaints.find((x) => x.file_id === id && x.status === "open"); if (c) await respond(c); }
        render();
        await sleep(playing ? 300 : 0);
      }
    }
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function play() {
    if (!st.files.length) await loadDemo();
    playing = true; stopPlay = false;
    const start = Object.values(st.scripts)[0]?.start || st.today;
    const end = st.today < addDays(start, DEMO_DAYS) ? addDays(start, DEMO_DAYS) : addDays(st.today, 14);
    render();
    await sleep(400);
    while (!stopPlay && st.today < end) {
      await nextDay();
      render();
      const wk = [0, 6].includes(D(st.today).getUTCDay());
      await sleep(wk ? 80 : 280);
      await runScripts();
    }
    playing = false;
    render();
  }

  async function guard(fn) {
    if (busy) return;
    busy = true; if ($u("upError")) $u("upError").textContent = "";
    render();
    try { await fn(); } catch (err) { playing = false; setTimeout(() => { if ($u("upError")) $u("upError").textContent = err.message; }, 0); }
    busy = false;
    render();
  }

  // ---------- rendering ----------
  const ICONS = { opened: "+", stage: "✉", no_news: "✉", answered: "✉", ticked: "✓", undone: "↺", waiting: "…", chased: "↻", reply: "“", thanks: "♥", handed: "→", handed_over: "✉", complaint: "!", complaint_ack: "✉", complete: "★", quiet: "–", with_fee_earner: "→", resumed: "▸", guardrail: "!" };

  function stats() {
    const s = { stage: 0, no_news: 0, answered: 0, handed: 0 };
    for (const f of st.files) for (const k of Object.keys(s)) s[k] += f.stats?.[k] || 0;
    // Longest gap a client went without hearing from the firm, in working days.
    let worst = 0;
    for (const f of st.files) {
      const sent = f.events.filter((e) => e.email && e.email.kind === "client").map((e) => e.date).sort();
      for (let i = 1; i < sent.length; i++) {
        let n = 0;
        for (let d = addDays(sent[i - 1], 1); d <= sent[i]; d = addDays(d, 1)) if (![0, 6].includes(D(d).getUTCDay()) && !cat.bank_holidays.includes(d)) n++;
        worst = Math.max(worst, n);
      }
    }
    return { ...s, worst, open: st.complaints.filter((c) => c.status === "open").length };
  }

  function renderStats() {
    const s = stats();
    const tile = (n, label, sub = "") => `<div class="up-tile"><b>${n}</b><span>${esc(label)}</span>${sub ? `<i>${esc(sub)}</i>` : ""}</div>`;
    return `<div class="up-tiles">
      ${tile(s.stage + s.no_news, "updates sent to clients", `${s.stage} milestones, ${s.no_news} weekly "no news"`)}
      ${tile(s.answered, '"any news?" answered', "with no fee earner time")}
      ${tile(s.handed, "replies passed to a person", "questions, worries, complaints")}
      ${tile(s.worst ? `${s.worst} days` : "–", "longest silence", "working days between updates")}
      ${tile(s.open, "complaints open", s.open ? "on the 8-week clock" : "")}
    </div>`;
  }

  function renderFile(f) {
    const stages = cat.stages[f.area] || [];
    const doneKeys = new Set(f.done.map((d) => d.key));
    const pct = Math.round((f.done.length / stages.length) * 100);
    const label = f.status === "complete" ? ["Complete", "done"] : f.status === "with_fee_earner" ? ["With fee earner", "stall"] : f.complaint_id && st.complaints.find((c) => c.id === f.complaint_id && c.status === "open") ? ["Complaint open", "stall"] : ["Updating", ""];
    const head = firm.departments[f.area]?.head || "the team";
    const items = stages.map((s) => {
      const d = f.done.find((x) => x.key === s.key);
      const pend = f.pending.includes(s.key);
      return `<li class="dc-item ${d ? "received" : ""}"><span class="ic">${d ? "✓" : ""}</span><div><b>${esc(s.label)}</b><span>${d ? `${pend ? "Ticked " : "Done "}${esc(short(d.on))}${pend ? " · client told next morning" : ""}` : "To do"}</span></div></li>`;
    }).join("");
    const events = f.events.slice().reverse().filter((e, n) => e.type !== "quiet" || n < 3).map((e) => {
      const mail = e.email ? `<details class="dc-mail"><summary>${e.email.kind === "staff" ? "Email to" : "Email to client"} ${esc(e.email.to_name)}: <b>${esc(e.email.subject)}</b></summary><div class="quote">${esc(e.email.text)}</div></details>` : "";
      const cls = ["complaint", "complaint_ack", "handed"].includes(e.type) ? "ev-with_fee_earner" : e.type === "answered" ? "ev-received" : e.type === "complete" ? "ev-complete" : `ev-${e.type}`;
      return `<li class="${esc(cls)} ${e.date === st.today ? "new" : ""}"><span class="ei">${ICONS[e.type] || "·"}</span><div><span class="ed">${esc(short(e.date))}</span> ${esc(e.text)}${mail}</div></li>`;
    }).join("");
    const waiting = f.waiting_on ? `Waiting for ${esc(cat.waiting[f.area][f.waiting_on])}${f.chased ? ` · chased ${esc(short(f.chased))}` : ""}` : "Not waiting on anyone";
    const next = f.next ? `<div class="dc-next"><b>Next:</b> ${esc(f.next.text)}${f.next.date ? ` · ${esc(short(f.next.date))}` : ""}</div>` : `<div class="dc-next done">Final update sent. The agent has stopped.</div>`;
    const canAct = f.status !== "complete" && !playing;
    const todo = stages.filter((s) => !doneKeys.has(s.key));
    const sim = canAct ? `<details class="dc-sim"><summary>Act as the fee earner or the client</summary>
      <div class="dc-simrow">
        <label>Tick a step<select data-ustage="${f.id}"><option value="">Choose…</option>${todo.map((s) => `<option value="${s.key}">${esc(s.label)}</option>`).join("")}</select></label>
        <label>Waiting for<select data-uwait="${f.id}"><option value="">Nobody</option>${Object.entries(cat.waiting[f.area]).map(([k, v]) => `<option value="${k}" ${f.waiting_on === k ? "selected" : ""}>${esc(v)}</option>`).join("")}</select></label>
      </div>
      <label class="f">The client replies<textarea data-utext="${f.id}" placeholder="e.g. Any news? / Can we complete before Easter? / I'm not happy with how long this is taking"></textarea></label>
      <div class="dc-btns"><button class="btn secondary" data-ureply="${f.id}">Send the reply</button>
        ${f.waiting_on ? `<button class="btn secondary" data-uop="chased" data-uf="${f.id}">Fee earner: I chased them today</button>` : ""}
        ${f.status === "with_fee_earner" ? `<button class="btn secondary" data-uop="resume" data-uf="${f.id}">Hand back to the agent</button>` : `<button class="btn secondary" data-uop="hold" data-uf="${f.id}">Fee earner: take over</button>`}
      </div>
    </details>` : "";
    return `<article class="dc-file" style="--c:${areaColour(f.area)}">
      <div class="dc-head"><div><div class="meta">${esc(f.id)}${f.matter_id ? ` · <a href="#" data-matter="${esc(f.matter_id)}">${esc(f.matter_id)}</a>` : ""} · ${esc(AREA_LABELS[f.area] || f.area)} · for ${esc(head)}</div>
        <div class="title">${esc(f.client.name)}</div></div><span class="dc-status ${label[1]}">${esc(label[0])}</span></div>
      <div class="dc-prog"><div style="width:${pct}%"></div></div>
      <div class="meta" style="margin-top:6px">${f.done.length} of ${stages.length} steps · ${waiting}</div>
      <div class="dc-cols"><ul class="dc-items">${items}</ul><ol class="dc-events">${events}</ol></div>
      ${next}${sim}
    </article>`;
  }

  function renderComplaints() {
    if (!st.complaints.length) return `<div class="empty" style="padding:18px">No complaints logged. When a client's reply sounds unhappy, the agent logs it here, acknowledges it the same day and starts the 8-week clock.</div>`;
    const rows = st.complaints.map((c) => {
      const left = daysBetween(st.today, c.due);
      const state = c.status === "responded" ? `<span class="dc-status done">Responded ${esc(short(c.responded))}</span>` : left < 0 ? `<span class="dc-status stall">Overdue by ${-left} days</span>` : `<span class="dc-status ${left <= 14 ? "pause" : ""}">${left} days left</span>`;
      const evs = c.events.slice().reverse().map((e) => `<li><span class="ed">${esc(short(e.date))}</span> ${esc(e.text)}${e.email ? `<details class="dc-mail"><summary>Email to ${esc(e.email.to_name)}: <b>${esc(e.email.subject)}</b></summary><div class="quote">${esc(e.email.text)}</div></details>` : ""}</li>`).join("");
      return `<tr>
        <td><b>${esc(c.id)}</b><br><span class="meta">${esc(c.matter_id || c.file_id)}</span></td>
        <td>${esc(c.client.name)}<br><span class="meta">${esc(AREA_LABELS[c.area] || "")}</span></td>
        <td>${esc(short(c.received))}</td>
        <td>${esc(short(c.due))}</td>
        <td>${c.reminders.length} of 4</td>
        <td>${state}</td>
        <td>${c.status === "open" && !playing ? `<button class="btn secondary" data-urespond="${esc(c.id)}">Record final response</button>` : ""}</td>
      </tr>
      <tr class="up-sub"><td colspan="7"><details><summary>What the client said, and the log</summary><div class="quote" style="margin:8px 0">${esc(c.words)}</div><ol class="dc-events" style="max-height:none">${evs}</ol></details></td></tr>`;
    }).join("");
    return `<div class="records"><table><thead><tr><th>Ref</th><th>Client</th><th>Received</th><th>Final response due</th><th>Reminders</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
      <details class="dc-sim" style="margin-top:10px"><summary>The final response letter must…</summary><ul style="font-size:13.5px;color:var(--ink-2)">${cat.complaints.checklist.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></details>`;
  }

  function render(status) {
    if (!cat || !st || !firm) return;
    const startable = FirmStore.load().matters.filter((m) => ["conveyancing", "wills_probate"].includes(m.summary?.practice_area) && firm.departments[m.summary.practice_area] && !st.files.some((f) => f.matter_id === m.id));
    const off = busy || playing ? "disabled" : "";
    $u("upMain").innerHTML = `
      <div class="dc-bar">
        <div><span class="eyebrow">${LIVE ? "Today" : "Simulated date"}</span><div class="dc-date">${esc(fmt(st.today, { weekday: "long", day: "numeric", month: "long" }))}</div></div>
        <div class="dc-btns">
          ${playing ? `<button class="btn secondary" id="upStop">Pause</button>` : `<button class="btn" id="upPlay" ${off}>▶ ${st.files.length ? "Play the next two weeks" : "Play the demo: three files, six weeks"}</button>`}
          <button class="btn secondary" id="upNext" ${off || (!st.files.length ? "disabled" : "")}>Next day →</button>
        </div>
        <span class="meta">${busy || playing ? `<span class="spinner"></span> ${esc(status || (playing ? "Running the agent each morning…" : "Working…"))}` : ""}</span>
      </div>
      <div class="error" id="upError"></div>
      ${st.files.length ? renderStats() : ""}
      ${startable.length && !playing ? `<div class="dc-start"><span class="meta">Matter under way?</span><select id="upMatter">${startable.map((m) => `<option value="${esc(m.id)}">${esc(m.id)} · ${esc(m.contact?.name)} · ${esc(AREA_LABELS[m.summary.practice_area])}</option>`).join("")}</select><button class="btn secondary" id="upOpen" ${off}>Switch on progress updates</button></div>` : ""}
      <div class="dc-files">${st.files.length ? st.files.map(renderFile).join("") : `<div class="empty">No files yet. Press play to watch six weeks of a house purchase, an estate and an unhappy client.</div>`}</div>
      <h3 class="up-h">Complaints register</h3>
      ${renderComplaints()}
      ${st.files.length && !playing ? `<div class="simbar" style="margin-top:26px"><button class="btn danger" id="upReset">Clear updates and complaints</button><span class="meta">Puts the date back to today. Emails stay in the inbox.</span></div>` : ""}`;
    wire();
  }

  let clearArmed = false;
  function wire() {
    $u("upPlay")?.addEventListener("click", () => guard(play));
    $u("upStop")?.addEventListener("click", () => { stopPlay = true; });
    $u("upNext")?.addEventListener("click", () => guard(async () => { await nextDay(); await runScripts(); }));
    $u("upOpen")?.addEventListener("click", () => guard(async () => {
      const m = FirmStore.load().matters.find((x) => x.id === $u("upMatter").value);
      if (m) await openFor({ matter_id: m.id, contact: m.contact, area: m.summary.practice_area });
    }));
    $u("upReset")?.addEventListener("click", () => {
      if (!clearArmed) { clearArmed = true; $u("upReset").textContent = "Tap again to confirm"; setTimeout(() => { clearArmed = false; if ($u("upReset")) $u("upReset").textContent = "Clear updates and complaints"; }, 4000); return; }
      clearArmed = false; st = blank(cat.today); save(); render();
    });
    const file = (id) => st.files.find((x) => x.id === id);
    document.querySelectorAll("#upMain [data-matter]").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); openMatter(a.dataset.matter); }));
    document.querySelectorAll("#upMain [data-ustage]").forEach((s) => s.addEventListener("change", () => { const f = file(s.dataset.ustage); if (f && s.value) guard(() => staff(f, "stage", { stage: s.value })); }));
    document.querySelectorAll("#upMain [data-uwait]").forEach((s) => s.addEventListener("change", () => { const f = file(s.dataset.uwait); if (f) guard(() => staff(f, "waiting", { waiting_on: s.value || null })); }));
    document.querySelectorAll("#upMain [data-uop]").forEach((b) => b.addEventListener("click", () => { const f = file(b.dataset.uf); if (f) guard(() => staff(f, b.dataset.uop)); }));
    document.querySelectorAll("#upMain [data-ureply]").forEach((b) => b.addEventListener("click", () => {
      const f = file(b.dataset.ureply);
      const text = document.querySelector(`[data-utext="${b.dataset.ureply}"]`).value.trim();
      if (f && text) guard(() => reply(f, text));
    }));
    document.querySelectorAll("#upMain [data-urespond]").forEach((b) => b.addEventListener("click", () => { const c = st.complaints.find((x) => x.id === b.dataset.urespond); if (c) guard(() => respond(c)); }));
  }

  const style = document.createElement("style");
  style.textContent = `
  .up-tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin: 20px 0 4px; }
  .up-tile { background: var(--card); border: 1px solid var(--line); border-radius: 6px; padding: 12px 14px; display: grid; gap: 3px; }
  .up-tile b { font: 300 28px/1.1 var(--serif); }
  .up-tile span { font-size: 13px; color: var(--ink-2); }
  .up-tile i { font-style: normal; font-size: 11.5px; color: var(--muted); }
  .up-h { font: 400 21px/1.2 var(--serif); margin: 30px 0 10px; }
  .up-sub td { padding-top: 0 !important; border-top: 0 !important; }
  .up-sub summary { cursor: pointer; font-size: 12.5px; color: var(--muted); }`;
  document.head.appendChild(style);

  async function init() {
    if (cat) return;
    try {
      cat = await api({ action: "catalogue" });
      st = load() || blank(cat.today);
      if (LIVE) st.today = cat.today; // live: the real date; the agent runs each morning on the server
      const wait = () => (firm ? render() : setTimeout(wait, 100));
      wait();
    } catch (err) {
      $u("upMain").innerHTML = `<div class="error">Couldn't load the updates agent: ${esc(err.message)}</div>`;
    }
  }
  document.querySelector('[data-view="updates"]')?.addEventListener("click", () => { init(); if (cat && st) render(); });
  if (location.hash === "#updates") { showView("updates"); init(); }
})();
