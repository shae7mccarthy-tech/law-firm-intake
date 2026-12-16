// Back office: the Documents tab, for the document chasing agent (lib/documents.js).
// Loaded after firm.html's own script. Everything is inside this function so nothing clashes
// with that script's names; it uses its globals (firm, store, renderAll, showView, openMatter).
//
// Files live in this browser, like the diary. The agent's rules run on the server
// (/api/documents) on every action, and the simulated clock lets you watch two weeks of
// chasing in twenty seconds.

(() => {
  const DOCS_KEY = "harbour-docs-v1";
  const $d = (id) => document.getElementById(id);
  let cat = null;          // what can be asked for, from the server
  let st = null;           // { today, files, nextId, scripts }
  let busy = false, playing = false, stopPlay = false;

  // ---------- storage ----------
  const blank = (today) => ({ today, files: [], nextId: 1, scripts: {} });
  const load = () => { try { const s = JSON.parse(FirmStorage.getItem(DOCS_KEY)); if (s && Array.isArray(s.files)) return s; } catch {} return null; };
  const save = () => { try { FirmStorage.setItem(DOCS_KEY, JSON.stringify(st)); } catch {} };
  // "Reset the firm" clears documents too.
  const origReset = FirmStore.reset;
  FirmStore.reset = () => { origReset(); try { FirmStorage.removeItem(DOCS_KEY); } catch {} if (cat) { st = blank(cat.today); render(); } };

  async function api(payload) {
    const settings = FirmSettings.load();
    const conn = FirmIntegrations.load(); // only the CRM matters here: deals move as documents come in
    const res = await fetch("/api/documents", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ integrations: { crm: conn.crm || null }, ...payload, ...(settings ? { settings } : {}) }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Something went wrong.");
    return data;
  }

  // ---------- dates (UTC noon, so no timezone drift) ----------
  const pad = (n) => String(n).padStart(2, "0");
  const D = (iso) => new Date(`${iso}T12:00:00Z`);
  const addDays = (iso, n) => { const d = D(iso); d.setUTCDate(d.getUTCDate() + n); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
  const fmt = (iso, o) => D(iso).toLocaleDateString("en-GB", { timeZone: "UTC", ...o });
  const short = (iso) => fmt(iso, { weekday: "short", day: "numeric", month: "short" });
  const isHoliday = (iso) => cat?.bank_holidays.includes(iso);
  const isWeekend = (iso) => [0, 6].includes(D(iso).getUTCDay());

  // ---------- recording emails in the firm's inbox ----------
  function toInbox(emails, date) {
    if (!emails?.length) return;
    store = FirmStore.load();
    for (const e of emails) store.outbox.unshift({ ...e, matter_id: e.matter_id || e.file_id || "", at: new Date().toISOString(), simTime: short(date) });
    FirmStore.save(store);
    renderAll();
  }
  function replaceFile(f) {
    const i = st.files.findIndex((x) => x.id === f.id);
    if (i === -1) st.files.push(f); else st.files[i] = f;
  }
  const withFile = (emails, f) => emails.map((e) => ({ ...e, file_id: f.id, matter_id: f.matter_id }));

  // ---------- actions ----------
  async function openFor({ matter_id, contact, area }) {
    const id = `D-${String(st.nextId++).padStart(3, "0")}`;
    const r = await api({ action: "open", id, matter_id, contact, area, date: st.today });
    replaceFile(r.file);
    save();
    toInbox(withFile(r.emails, r.file), st.today);
    return r.file;
  }

  async function nextDay() {
    st.today = addDays(st.today, 1);
    const live = st.files.filter((f) => !["complete"].includes(f.status));
    if (live.length) {
      const r = await api({ action: "day", files: live, date: st.today });
      r.files.forEach(replaceFile);
      toInbox(r.emails, st.today);
    }
    save();
    flash = new Set(st.files.flatMap((f) => f.events.filter((e) => e.date === st.today).map(() => f.id)));
  }

  async function upload(f, item, problem) {
    const r = await api({ action: "upload", file: f, item, problem: problem || null, date: st.today });
    replaceFile(r.file); save(); toInbox(withFile(r.emails, r.file), st.today);
  }
  async function reply(f, text) {
    const r = await api({ action: "reply", file: f, text, date: st.today });
    replaceFile(r.file); save(); toInbox(withFile(r.emails, r.file), st.today);
    return r.classification;
  }
  async function staff(f, op, item) {
    const r = await api({ action: "staff", file: f, op, item, date: st.today });
    replaceFile(r.file); save(); toInbox(withFile(r.emails, r.file), st.today);
  }

  // ---------- the demo: three clients, two weeks ----------
  // Days are counted from the day the files are opened. Fictional people.
  const DEMO = [
    { contact: { name: "Hannah Price", email: "hannah.price@example.com" }, area: "conveyancing", script: {
      0: [["upload", "photo_id"]],
      1: [["upload", "proof_of_address", "old"]],
      3: [["upload", "proof_of_address"], ["upload", "client_care_letter"]],
      9: [["upload", "source_of_funds"]],
    } },
    { contact: { name: "Rachel Hopkins", email: "rachel.hopkins@example.com" }, area: "wills_probate", script: {
      1: [["upload", "death_certificate"], ["upload", "will_copy", "pages_missing"]],
      2: [["reply", "Thanks for this. I'm staying at my sister's in Swansea over Christmas and Mum's original will and my passport are back at home. I'm back on the 29th and will send everything then."]],
      14: [["upload", "will_copy"], ["upload", "photo_id"]],
    } },
    { contact: { name: "Lewis Griffiths", email: "lewis.griffiths@example.com" }, area: "personal_injury", script: {} },
  ];
  const DEMO_DAYS = 14;

  async function loadDemo() {
    st = blank(cat.today);
    for (const d of DEMO) {
      if (!firm.departments[d.area]) continue; // switched off in this firm's settings
      store = FirmStore.load();
      const m = store.matters.find((x) => x.contact?.name === d.contact.name);
      const f = await openFor({ matter_id: m?.id || "", contact: d.contact, area: d.area });
      st.scripts[f.id] = { start: st.today, script: d.script };
    }
    save();
    await runScripts();
  }

  // Do whatever the demo clients do today, after the morning run.
  async function runScripts() {
    for (const [id, s] of Object.entries(st.scripts || {})) {
      const day = Math.round((D(st.today) - D(s.start)) / 86400000);
      for (const step of s.script[day] || []) {
        const f = st.files.find((x) => x.id === id);
        if (!f) continue;
        if (step[0] === "upload") {
          const it = f.items.find((i) => i.key === step[1]);
          if (it && it.status !== "received" && f.status !== "complete") await upload(f, step[1], step[2]);
        } else if (step[0] === "reply") {
          render(`Reading ${f.client.name.split(" ")[0]}'s reply…`);
          await reply(f, step[1]);
        }
        render();
        await sleep(playing ? 350 : 0);
      }
    }
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function play() {
    if (!st.files.length) await loadDemo();
    playing = true; stopPlay = false;
    const start = Object.values(st.scripts)[0]?.start || st.today;
    // The first play runs the demo's two weeks; after that, each play runs two more.
    const end = st.today < addDays(start, DEMO_DAYS) ? addDays(start, DEMO_DAYS) : addDays(st.today, DEMO_DAYS);
    render();
    await sleep(600);
    while (!stopPlay && st.today < end) {
      await nextDay();
      render();
      await sleep(500);
      await runScripts();
      render();
      await sleep(650);
    }
    playing = false;
    render();
  }

  async function guard(fn) {
    if (busy) return;
    busy = true; $d("dcError").textContent = "";
    render();
    try { await fn(); } catch (err) { $d("dcError").textContent = err.message; playing = false; }
    busy = false;
    render();
  }

  // ---------- rendering ----------
  let flash = new Set();
  const ICONS = { opened: "+", request: "✉", update: "✉", reminder: "↻", received: "✓", rejected: "✕", quiet: "–", paused: "‖", resumed: "▸", stalled: "!", complete: "★", with_fee_earner: "→", handed_over: "✉", reply: "“", staff: "→", guardrail: "!", crm: "◆" };
  const STATUS = {
    collecting: ["Collecting", "coll"], paused: ["Paused", "pause"], complete: ["Complete", "done"],
    stalled: ["Stalled: with fee earner", "stall"], with_fee_earner: ["With fee earner", "stall"],
  };

  function renderStrip() {
    const opened = st.files.map((f) => f.opened).sort()[0] || st.today;
    const first = opened < st.today ? opened : st.today;
    const last = addDays(first, Math.max(DEMO_DAYS, Math.round((D(st.today) - D(first)) / 86400000) + 2));
    const days = [];
    for (let d = first; d <= last; d = addDays(d, 1)) days.push(d);
    return `<div class="dc-strip">${days.map((d) => {
      const evs = st.files.flatMap((f) => f.events.filter((e) => e.date === d && e.type !== "quiet").map((e) => ({ e, f })));
      const cls = [d === st.today ? "today" : "", d > st.today ? "future" : "", isHoliday(d) ? "hol" : isWeekend(d) ? "wkend" : ""].join(" ");
      const dots = evs.slice(0, 8).map(({ e, f }) => `<i class="dc-dot ${["stalled", "with_fee_earner", "rejected"].includes(e.type) ? "bad" : e.type === "complete" ? "good" : ""}" style="--c:${areaColour(f.area)}" title="${esc(f.client.name)}: ${esc(e.text)}"></i>`).join("");
      return `<div class="dc-day ${cls}"><span class="dw">${fmt(d, { weekday: "short" })}</span><span class="dn">${fmt(d, { day: "numeric" })}</span><span class="dm">${isHoliday(d) ? "Bank hol" : fmt(d, { month: "short" })}</span><span class="dots">${dots}</span></div>`;
    }).join("")}</div>`;
  }

  function renderFile(f) {
    const got = f.items.filter((i) => i.status === "received").length;
    const pct = Math.round((got / f.items.length) * 100);
    const [label, cls] = STATUS[f.status] || [f.status, ""];
    const head = firm.departments[f.area]?.head || "the team";
    const items = f.items.map((i) => {
      const meta = cat.items[i.key];
      const sub = i.status === "received" ? `Received ${short(i.on)}${i.by === "staff" ? " in person" : ""}`
        : i.status === "rejected" ? `Not accepted: ${cat.problems[i.problem]?.split(/[,.]/)[0] || ""}`
        : "Waiting";
      return `<li class="dc-item ${i.status}"><span class="ic">${i.status === "received" ? "✓" : i.status === "rejected" ? "✕" : ""}</span><div><b>${esc(meta.label)}</b><span>${esc(sub)}</span></div></li>`;
    }).join("");
    const events = f.events.slice().reverse().filter((e, n) => e.type !== "quiet" || n < 3).map((e) => {
      const mail = e.email ? `<details class="dc-mail"><summary>${e.email.kind === "staff" ? "Email to" : "Email to client"} ${esc(e.email.to_name)}: <b>${esc(e.email.subject)}</b></summary><div class="quote">${esc(e.email.text)}</div></details>` : "";
      return `<li class="ev-${esc(e.type)} ${e.date === st.today ? "new" : ""}"><span class="ei">${ICONS[e.type] || "·"}</span><div><span class="ed">${esc(short(e.date))}</span> ${esc(e.text)}${mail}</div></li>`;
    }).join("");
    const next = f.next ? `<div class="dc-next"><b>Next:</b> ${esc(f.next.text)}${f.next.date ? ` · ${esc(short(f.next.date))}` : ""}</div>` : `<div class="dc-next done">Nothing more to do. The fee earner has the file.</div>`;
    const waiting = f.items.filter((i) => i.status !== "received");
    const canAct = f.status !== "complete" && !playing;
    const sim = canAct ? `<details class="dc-sim"><summary>Act as the client or the fee earner</summary>
      <div class="dc-simrow">${waiting.map((i) => `<label>${esc(cat.items[i.key].label)}<select data-up="${f.id}" data-item="${i.key}"><option value="">Client sends…</option><option value="ok">A good copy</option>${cat.items[i.key].problems.map((p) => `<option value="${p}">One with a problem: ${esc(cat.problems[p].split(/[,.]/)[0])}</option>`).join("")}<option value="staff">Fee earner: received in person</option></select></label>`).join("")}</div>
      <label class="f">The client replies<textarea data-replytext="${f.id}" placeholder="e.g. I'm away until next Friday, can it wait till then"></textarea></label>
      <div class="dc-btns"><button class="btn secondary" data-reply="${f.id}">Send the reply</button>
      ${["stalled", "with_fee_earner", "paused"].includes(f.status) ? `<button class="btn secondary" data-staff="${f.id}" data-op="resume">Fee earner: hand back to the agent</button>` : `<button class="btn secondary" data-staff="${f.id}" data-op="hold">Fee earner: take over</button>`}</div>
    </details>` : "";
    return `<article class="dc-file ${flash.has(f.id) ? "flash" : ""}" style="--c:${areaColour(f.area)}">
      <div class="dc-head"><div><div class="meta">${esc(f.id)}${f.matter_id ? ` · <a href="#" data-matter="${esc(f.matter_id)}">${esc(f.matter_id)}</a>` : ""} · ${esc(AREA_LABELS[f.area] || f.area)} · for ${esc(head)}</div>
        <div class="title">${esc(f.client.name)}</div></div><span class="dc-status ${cls}">${esc(label)}</span></div>
      <div class="dc-prog"><div style="width:${pct}%"></div></div>
      <div class="meta" style="margin-top:6px">${got} of ${f.items.length} documents in · ${f.reminders} of 3 reminders sent</div>
      <div class="dc-cols"><ul class="dc-items">${items}</ul><ol class="dc-events">${events}</ol></div>
      ${next}${sim}
    </article>`;
  }

  function render(status) {
    if (!cat || !st || !firm) return;
    const startable = FirmStore.load().matters.filter((m) => firm.departments[m.summary?.practice_area] && ["booked", "awaiting_callback"].includes(m.agent?.outcome) && !st.files.some((f) => f.matter_id === m.id));
    const ctrlOff = busy || playing ? "disabled" : "";
    $d("dcMain").innerHTML = `
      <div class="dc-bar">
        <div><span class="eyebrow">${LIVE ? "Today" : "Simulated date"}</span><div class="dc-date">${esc(fmt(st.today, { weekday: "long", day: "numeric", month: "long" }))}</div></div>
        <div class="dc-btns">
          ${playing ? `<button class="btn secondary" id="dcStop">Pause</button>` : `<button class="btn" id="dcPlay" ${ctrlOff}>▶ ${st.files.length ? "Play the next two weeks" : "Play the demo: three clients, two weeks"}</button>`}
          <button class="btn secondary" id="dcNext" ${ctrlOff || (!st.files.length ? "disabled" : "")}>Next day →</button>
          ${!st.files.length ? `<button class="btn secondary" id="dcDemo" ${ctrlOff}>Load the demo files</button>` : ""}
        </div>
        <span class="meta" id="dcStatus">${busy && !playing ? `<span class="spinner"></span> ${esc(status || "Working…")}` : playing ? `<span class="spinner"></span> ${esc(status || "Running the agent each morning…")}` : ""}</span>
      </div>
      <div class="error" id="dcError"></div>
      ${st.files.length ? renderStrip() : ""}
      ${startable.length && !playing ? `<div class="dc-start"><span class="meta">Firm agreed to act?</span><select id="dcMatter">${startable.map((m) => `<option value="${esc(m.id)}">${esc(m.id)} · ${esc(m.contact?.name)} · ${esc(AREA_LABELS[m.summary.practice_area])}</option>`).join("")}</select><button class="btn secondary" id="dcOpen" ${ctrlOff}>Start collecting documents</button></div>` : ""}
      <div class="dc-files">${st.files.length ? st.files.map(renderFile).join("") : `<div class="empty">No files yet. Press play to watch the agent collect documents from three clients over two weeks, or book a consultation first and start collecting for that matter.</div>`}</div>
      ${st.files.length && !playing ? `<div class="simbar" style="margin-top:26px"><button class="btn danger" id="dcReset">Clear documents</button><span class="meta">Clears the files and puts the date back to today. Emails stay in the inbox.</span></div>` : ""}`;
    wire();
  }

  let clearArmed = false;
  function wire() {
    $d("dcPlay")?.addEventListener("click", () => guard(play));
    $d("dcStop")?.addEventListener("click", () => { stopPlay = true; });
    $d("dcNext")?.addEventListener("click", () => guard(async () => { await nextDay(); await runScripts(); }));
    $d("dcDemo")?.addEventListener("click", () => guard(loadDemo));
    $d("dcOpen")?.addEventListener("click", () => guard(async () => {
      const m = FirmStore.load().matters.find((x) => x.id === $d("dcMatter").value);
      if (m) await openFor({ matter_id: m.id, contact: m.contact, area: m.summary.practice_area });
    }));
    $d("dcReset")?.addEventListener("click", () => {
      if (!clearArmed) { clearArmed = true; $d("dcReset").textContent = "Tap again to confirm"; setTimeout(() => { clearArmed = false; if ($d("dcReset")) $d("dcReset").textContent = "Clear documents"; }, 4000); return; }
      clearArmed = false; st = blank(cat.today); save(); render();
    });
    document.querySelectorAll("#dcMain [data-matter]").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); openMatter(a.dataset.matter); }));
    document.querySelectorAll("#dcMain [data-up]").forEach((s) => s.addEventListener("change", () => {
      const f = st.files.find((x) => x.id === s.dataset.up);
      const v = s.value;
      if (!f || !v) return;
      guard(() => (v === "staff" ? staff(f, "received", s.dataset.item) : upload(f, s.dataset.item, v === "ok" ? null : v)));
    }));
    document.querySelectorAll("#dcMain [data-reply]").forEach((b) => b.addEventListener("click", () => {
      const f = st.files.find((x) => x.id === b.dataset.reply);
      const text = document.querySelector(`[data-replytext="${b.dataset.reply}"]`).value.trim();
      if (f && text) guard(() => reply(f, text));
    }));
    document.querySelectorAll("#dcMain [data-staff]").forEach((b) => b.addEventListener("click", () => {
      const f = st.files.find((x) => x.id === b.dataset.staff);
      if (f) guard(() => staff(f, b.dataset.op));
    }));
  }

  // ---------- styles ----------
  const css = `
  .dc-bar { display: flex; gap: 18px; align-items: end; flex-wrap: wrap; }
  .dc-date { font: 300 30px/1.1 var(--serif); letter-spacing: -.5px; margin-top: 6px; min-width: 300px; }
  .dc-btns { display: flex; gap: 8px; flex-wrap: wrap; }
  .dc-strip { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(48px, 1fr); gap: 4px; margin: 20px 0 6px; overflow-x: auto; padding-bottom: 4px; }
  .dc-day { background: var(--card); border: 1px solid var(--line); border-radius: 5px; padding: 7px 4px 6px; text-align: center; display: flex; flex-direction: column; gap: 2px; min-height: 86px; transition: background .3s, border-color .3s; }
  .dc-day .dw, .dc-day .dm { font: 500 9.5px/1 var(--mono); letter-spacing: .05em; text-transform: uppercase; color: var(--muted); }
  .dc-day .dn { font: 400 19px/1.1 var(--serif); }
  .dc-day.wkend, .dc-day.hol { background: repeating-linear-gradient(-45deg, #f3f0ec, #f3f0ec 5px, #eeeae5 5px, #eeeae5 10px); }
  .dc-day.hol .dm { color: var(--amber); }
  .dc-day.future { opacity: .45; }
  .dc-day.today { border-color: var(--ink); box-shadow: inset 0 0 0 1px var(--ink); opacity: 1; }
  .dc-day .dots { display: flex; flex-wrap: wrap; gap: 3px; justify-content: center; margin-top: 4px; }
  .dc-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--c); display: inline-block; }
  .dc-dot.bad { box-shadow: 0 0 0 2px var(--red-soft); background: var(--red); }
  .dc-dot.good { box-shadow: 0 0 0 2px var(--green-soft); background: var(--green); }
  .dc-start { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin: 16px 0 0; }
  .dc-start select, .dc-simrow select { font: 400 13px/1.3 var(--sans); padding: 8px; border: 1px solid var(--line-2); border-radius: 4px; background: var(--card); max-width: 100%; }
  .dc-files { display: grid; gap: 14px; margin-top: 18px; }
  .dc-file { background: var(--card); border: 1px solid var(--line); border-left: 4px solid var(--c); border-radius: 6px; padding: 16px 18px; transition: box-shadow .4s; }
  .dc-file.flash { box-shadow: 0 0 0 3px color-mix(in srgb, var(--c) 22%, transparent); }
  .dc-file > .dc-head { display: flex; justify-content: space-between; gap: 12px; align-items: start; }
  .dc-file .meta a { color: inherit; }
  .dc-status { font: 500 10.5px/1 var(--mono); letter-spacing: .05em; text-transform: uppercase; padding: 6px 8px; border-radius: 4px; white-space: nowrap; background: var(--bg); color: var(--ink-2); border: 1px solid var(--line); }
  .dc-status.done { background: var(--green-soft); color: var(--green); border-color: transparent; }
  .dc-status.stall { background: var(--red-soft); color: var(--red); border-color: transparent; }
  .dc-status.pause { background: var(--amber-soft); color: var(--amber); border-color: transparent; }
  .dc-prog { height: 6px; background: var(--line); border-radius: 3px; margin-top: 12px; overflow: hidden; }
  .dc-prog > div { height: 100%; background: var(--green); transition: width .5s; }
  .dc-cols { display: grid; grid-template-columns: minmax(220px, 300px) 1fr; gap: 22px; margin-top: 14px; }
  .dc-items { list-style: none; margin: 0; padding: 0; }
  .dc-item { display: grid; grid-template-columns: 22px 1fr; gap: 10px; padding: 8px 0; border-bottom: 1px solid var(--line); font-size: 14px; }
  .dc-item:last-child { border-bottom: 0; }
  .dc-item .ic { width: 20px; height: 20px; border-radius: 50%; border: 1.5px solid var(--line-2); display: grid; place-items: center; font: 600 11px/1 var(--mono); margin-top: 1px; transition: background .3s; }
  .dc-item.received .ic { background: var(--green); border-color: var(--green); color: #fff; }
  .dc-item.rejected .ic { background: var(--red-soft); border-color: var(--red); color: var(--red); }
  .dc-item b { display: block; font-weight: 500; }
  .dc-item span { font-size: 12.5px; color: var(--muted); }
  .dc-item.rejected span { color: var(--red); }
  .dc-item.received span { color: var(--green); }
  .dc-events { list-style: none; margin: 0; padding: 0 4px 0 0; max-height: 300px; overflow-y: auto; font-size: 13.5px; }
  .dc-events li { display: grid; grid-template-columns: 20px 1fr; gap: 8px; padding: 6px 0; border-bottom: 1px dashed var(--line); color: var(--ink-2); }
  .dc-events li.new { animation: dcIn .5s ease; }
  @keyframes dcIn { from { background: color-mix(in srgb, var(--c) 14%, white); } to { background: transparent; } }
  .dc-events .ei { font: 500 12px/1.5 var(--mono); color: var(--muted); text-align: center; }
  .dc-events .ed { font: 500 11px/1 var(--mono); color: var(--muted); margin-right: 4px; }
  .dc-events .ev-quiet { color: var(--faint); }
  .dc-events .ev-stalled, .dc-events .ev-with_fee_earner, .dc-events .ev-rejected { color: var(--red); }
  .dc-events .ev-complete, .dc-events .ev-received { color: var(--green); }
  .dc-events .ev-paused { color: var(--amber); }
  .dc-events .ev-reply { font-style: italic; }
  .dc-events .ev-crm { color: #b4532a; }
  .dc-mail { margin-top: 4px; }
  .dc-mail summary { cursor: pointer; font-size: 12.5px; color: var(--muted); }
  .dc-mail .quote { margin-top: 6px; font-size: 12.5px; font-style: normal; }
  .dc-next { margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--line); font-size: 13.5px; color: var(--ink-2); }
  .dc-next.done { color: var(--green); }
  .dc-sim { margin-top: 10px; }
  .dc-sim > summary { cursor: pointer; font: 500 11px/1 var(--mono); letter-spacing: .05em; text-transform: uppercase; color: var(--muted); padding: 6px 0; }
  .dc-simrow { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; margin-top: 8px; }
  .dc-simrow label { font-size: 12.5px; color: var(--ink-2); display: grid; gap: 4px; }
  .dc-sim .btn { padding: 9px 12px; font-size: 13px; }
  .dc-sim .dc-btns { margin-top: 10px; }
  .dc-rules { margin-top: 28px; }
  .dc-rules ul { margin: 8px 0 0; padding-left: 18px; font-size: 13.5px; color: var(--ink-2); columns: 2; column-gap: 32px; }
  .dc-rules li { margin-bottom: 6px; break-inside: avoid; }
  @media (max-width: 860px) {
    .dc-cols { grid-template-columns: 1fr; }
    .dc-date { font-size: 24px; min-width: 0; }
    .dc-rules ul { columns: 1; }
  }`;
  const style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);

  // ---------- start ----------
  async function init() {
    if (cat) return;
    try {
      cat = await api({ action: "catalogue" });
      st = load() || blank(cat.today);
      if (!st.today || LIVE) st.today = cat.today; // live: the real date; the agent runs each morning on the server
      const wait = () => (firm ? render() : setTimeout(wait, 100));
      wait();
    } catch (err) {
      $d("dcMain").innerHTML = `<div class="error">Couldn't load the documents agent: ${esc(err.message)}</div>`;
    }
  }
  document.querySelector('[data-view="documents"]')?.addEventListener("click", () => { init(); if (cat && st) render(); });
  // For the follow-up agent (firm-pipeline.js): once a client instructs, start collecting
  // their documents. Returns the new file.
  window.FirmDocs = {
    async openFor({ matter_id, contact, area }) {
      await init();
      if (!st || !contact?.email) return null;
      const existing = st.files.find((f) => f.client.email === contact.email && f.area === area);
      if (existing) return existing;
      const f = await openFor({ matter_id, contact, area });
      render();
      return f;
    },
  };
  if (location.hash === "#documents") { showView("documents"); init(); }
})();
