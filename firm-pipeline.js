// Back office: the Pipeline tab, for the follow-up agent (lib/followup.js).
// Loaded after firm.html's own script, like firm-documents.js. Uses its globals (firm, store,
// renderAll, AREA_LABELS, areaColour, esc, flash, FirmStore, FirmSettings, FirmIntegrations).
//
// Leads live in this browser. The agent's rules run on the server (/api/pipeline) on every
// action, and the simulated clock lets you watch three weeks of follow-up in under a minute.

(() => {
  const KEY = "harbour-pipeline-v1";
  const $p = (id) => document.getElementById(id);
  let cat = null;
  let st = null;            // { now, start, leads, nextId, script, report }
  let busy = false, playing = false, stopPlay = false;

  // ---------- storage ----------
  const blank = (start) => ({ now: start, start, leads: [], nextId: 1, demo: false, report: null });
  const load = () => { try { const s = JSON.parse(FirmStorage.getItem(KEY)); if (s && Array.isArray(s.leads)) return s; } catch {} return null; };
  const save = () => { try { FirmStorage.setItem(KEY, JSON.stringify(st)); } catch {} };
  const origReset = FirmStore.reset;
  FirmStore.reset = () => { origReset(); try { FirmStorage.removeItem(KEY); } catch {} if (cat) { st = blank(demoStart()); render(); } };

  async function api(payload) {
    const settings = FirmSettings.load();
    const conn = FirmIntegrations.load();
    const res = await fetch("/api/pipeline", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ integrations: { crm: conn.crm || null }, ...payload, ...(settings ? { settings } : {}) }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Something went wrong.");
    return data;
  }

  // ---------- the clock (UK wall-clock strings, "YYYY-MM-DDTHH:MM") ----------
  const pad = (n) => String(n).padStart(2, "0");
  const D = (iso) => new Date(`${iso}T12:00:00Z`);
  const addDays = (iso, n) => { const d = D(iso); d.setUTCDate(d.getUTCDate() + n); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
  const isWorking = (iso) => ![0, 6].includes(D(iso).getUTCDay()) && !cat?.bank_holidays.includes(iso);
  const addWorking = (iso, n) => { let d = iso; while (n > 0) { d = addDays(d, 1); if (isWorking(d)) n--; } return d; };
  const short = (iso) => D(iso).toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
  const long = (iso) => D(iso).toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" });
  const stampLabel = (s) => `${short(s.slice(0, 10))}, ${s.slice(11, 16)}`;
  const gbp = (n) => "£" + Math.round(n).toLocaleString("en-GB");
  function nextRun(stamp) {
    const day = stamp.slice(0, 10), t = stamp.slice(11, 16);
    const later = cat.runs.find((r) => r > t);
    if (later && isWorking(day)) return `${day}T${later}`;
    let d = addDays(day, 1);
    while (!isWorking(d)) d = addDays(d, 1);
    return `${d}T${cat.runs[0]}`;
  }
  const todayIso = () => { const d = new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/London" })); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  // The demo starts on a Monday with three clear working weeks ahead, so bank holidays don't
  // swallow it (it skips Christmas, for instance).
  function demoStart() {
    let d = todayIso();
    while (D(d).getUTCDay() !== 1) d = addDays(d, 1);
    for (let i = 0; i < 10; i++, d = addDays(d, 7)) {
      let n = 0;
      for (let k = 0; k < 21; k++) if (isWorking(addDays(d, k))) n++;
      if (n >= 15 && isWorking(d)) break;
    }
    return `${d}T08:30`;
  }

  // ---------- the demo: eight enquiries, three weeks ----------
  // Fictional people. "at" is [working day from the start, time]. Actions happen just after the
  // agent's run at that time, as a fee earner reading their email would.
  const DEMO = [
    { contact: { name: "Siân Powell", email: "sian.powell@example.com", phone: "07700 900201" }, area: "conveyancing", headline: "First-time buyer, offer accepted on a house in Bridgend", source: "web", received: [0, "07:40"], after_hours: true,
      steps: [[[0, "13:00"], "called", { consult: 2 }], [[3, "11:00"], "instructed"]] },
    { contact: { name: "Dafydd Evans", email: "dafydd.evans@example.com", phone: "07700 900202" }, area: "family", headline: "Separating, wants to sort out time with the children", source: "sms", received: [0, "10:20"], booked: 1,
      steps: [[[2, "11:00"], "thinking"], [[5, "13:00"], "client_instructed"]] },
    { contact: { name: "Bethan Lloyd", email: "bethan.lloyd@example.com", phone: "07700 900203" }, area: "wills_probate", headline: "Mother died last month, named as executor", source: "web", received: [0, "14:10"], booked: 2,
      steps: [[[3, "13:00"], "instructed"]] },
    { contact: { name: "Gareth Pugh", email: "gareth.pugh@example.com", phone: "07700 900204" }, area: "personal_injury", headline: "Hurt in a fall at work, off for six weeks", source: "web", received: [1, "09:50"], booked: 3,
      steps: [[[4, "11:00"], "thinking"]] },
    { contact: { name: "Emma Rees", email: "emma.rees@example.com", phone: "07700 900205" }, area: "employment", headline: "Dismissed after raising a grievance", source: "web", received: [1, "11:30"],
      steps: [[[1, "13:00"], "called", { consult: 3 }], [[5, "15:00"], "lost", { reason: "price" }]] },
    { contact: { name: "Owen Jenkins", email: "owen.jenkins@example.com", phone: "07700 900206" }, area: "conveyancing", headline: "Selling a flat in Cardiff Bay", source: "sms", received: [1, "21:15"], after_hours: true,
      steps: [[[2, "09:00"], "called", {}], [[2, "11:00"], "thinking"], [[10, "11:00"], "client_instructed"]] },
    { contact: { name: "Rhys Thomas", email: "rhys.thomas@example.com", phone: "07700 900207" }, area: "dispute_resolution", headline: "Builder walked off the job, wants deposit back", source: "web", received: [3, "10:00"], booked: 5,
      steps: [[[6, "11:00"], "lost", { reason: "went_elsewhere" }]] },
    { contact: { name: "Ffion Hughes", email: "ffion.hughes@example.com", phone: "07700 900208" }, area: "family", headline: "Ex-partner has stopped paying child maintenance", source: "web", received: [4, "15:00"],
      steps: [[[5, "11:00"], "called", { consult: 7 }], [[8, "13:00"], "instructed"]] },
  ];
  const DEMO_DAYS = 15;
  const at = ([day, time]) => `${addWorking(st.start.slice(0, 10), day)}T${time}`;

  // ---------- actions ----------
  function toInbox(emails) {
    if (!emails?.length) return;
    store = FirmStore.load();
    for (const e of emails) store.outbox.unshift({ ...e, matter_id: e.matter_id || e.lead_id || "", at: new Date().toISOString(), simTime: stampLabel(st.now) });
    FirmStore.save(store);
    renderAll();
  }
  const replace = (l) => { const i = st.leads.findIndex((x) => x.id === l.id); if (i === -1) st.leads.push(l); else st.leads[i] = l; };

  async function addLead(x) {
    const id = `P-${String(st.nextId++).padStart(3, "0")}`;
    const r = await api({ action: "add", lead: { id, ...x } });
    replace(r.lead);
    return r.lead;
  }

  async function staff(l, op, extra = {}) {
    if (LIVE) st.now = londonNow();
    const r = await api({ action: "staff", lead: l, op, now: st.now, ...extra });
    replace(r.lead);
    toInbox(r.emails);
    // Instructed: start the document chasing agent for this client.
    if (["instructed", "client_instructed"].includes(op) && window.FirmDocs && firm.departments[l.area]) {
      try {
        const f = await window.FirmDocs.openFor({ matter_id: l.matter_id || l.id, contact: { name: l.client.name, email: l.client.email }, area: l.area });
        if (f) r.lead.events.push({ at: st.now, type: "docs", text: `Document chasing started (${f.id}) on the Documents tab.` });
      } catch {}
    }
  }

  // Move the clock to the next run, bring in any demo enquiries that have arrived, run the
  // agent on every live lead, then do whatever the demo's fee earners and clients do.
  async function step() {
    const to = nextRun(st.now);
    if (st.demo) {
      for (const d of DEMO) {
        if (!firm.departments[d.area]) continue;
        const rec = at(d.received);
        if (rec > to || st.leads.some((l) => l.client.email === d.contact.email)) continue;
        await addLead({ contact: d.contact, area: d.area, headline: d.headline, source: d.source, after_hours: !!d.after_hours, received: rec, booking_date: d.booked ? addWorking(st.start.slice(0, 10), d.booked) : null });
      }
    }
    st.now = to;
    const live = st.leads.filter((l) => !["instructed", "lost"].includes(l.stage));
    if (live.length) {
      const r = await api({ action: "run", leads: live, now: st.now });
      r.leads.forEach(replace);
      toInbox(r.emails);
    }
    if (st.demo) {
      for (const d of DEMO) {
        const l = st.leads.find((x) => x.client.email === d.contact.email);
        if (!l) continue;
        for (const [when, op, opt = {}] of d.steps) {
          if (at(when) !== st.now) continue;
          const extra = op === "called" ? { consult_date: opt.consult ? addWorking(st.start.slice(0, 10), opt.consult) : null } : op === "lost" ? { reason: opt.reason } : {};
          try { await staff(st.leads.find((x) => x.id === l.id), op, extra); } catch {}
        }
      }
    }
    save();
  }

  async function refreshReport() {
    st.report = st.leads.length ? await api({ action: "report", leads: st.leads }) : null;
    save();
  }

  async function play() {
    playing = true; stopPlay = false;
    if (!st.leads.length && !st.demo) { st = blank(demoStart()); st.demo = true; }
    const end = `${addWorking(st.now.slice(0, 10), DEMO_DAYS)}T17:00`;
    render("Running the agent through the working day…");
    while (st.now < end && !stopPlay) {
      await step();
      await refreshReport();
      render(`${stampLabel(st.now)}: running the follow-up agent…`);
      await new Promise((r) => setTimeout(r, 80));
    }
    playing = false;
    render();
  }

  async function nextDay() {
    const day = st.now.slice(0, 10);
    do { await step(); } while (st.now.slice(0, 10) === day || st.now.slice(11) !== cat.runs.at(-1));
    await refreshReport();
  }

  async function addFromMatters() {
    if (LIVE) st.now = londonNow();
    store = FirmStore.load();
    const have = new Set(st.leads.map((l) => l.matter_id).filter(Boolean));
    const ms = store.matters.filter((m) => ["booked", "awaiting_callback"].includes(m.agent?.outcome) && !have.has(m.id));
    for (const m of ms) {
      const bookDay = m.agent.booking?.slot_id?.slice(0, 10);
      await addLead({ matter_id: m.id, contact: m.contact, area: m.summary.practice_area, headline: m.summary.headline,
        source: m.agent.channel === "sms" ? "sms" : "web", after_hours: !!m.agent.after_hours, received: st.now,
        booking_date: bookDay && bookDay >= st.now.slice(0, 10) ? bookDay : bookDay ? addWorking(st.now.slice(0, 10), 1) : null });
    }
    save();
    await refreshReport();
    return ms.length;
  }

  async function guard(fn) {
    if (busy) return;
    busy = true; render("Working…");
    try { await fn(); $p("plError").textContent = ""; }
    catch (err) { playing = false; render(); $p("plError").textContent = err.message; }
    finally { busy = false; if (!playing) render(); }
  }

  // ---------- rendering ----------
  const COLS = [
    ["awaiting_callback", "Call back", "Waiting for a call from the firm"],
    ["booked", "Consultation booked", "The agent asks how it went"],
    ["deciding", "Deciding", "Polite check-ins, then gone cold"],
    ["instructed", "Instructed", "Documents agent takes over"],
    ["lost", "Not instructed", "With the reason"],
  ];
  const ICON = { new: "+", nudge: "!", escalate: "!!", called: "☎", ask: "?", thinking: "…", checkin: "✉", cold: "❄", instructed: "★", lost: "✕", crm: "◆", docs: "→", guardrail: "!" };

  function waitedText(l) {
    if (l.stage !== "awaiting_callback") return "";
    const mins = workingMins(l.received, st.now);
    const cls = mins >= cat.rules.escalate_after ? "bad" : mins >= cat.rules.nudge_after ? "warn" : "";
    return `<span class="pl-wait ${cls}">Waiting ${mins < 60 ? `${mins} min` : `${(Math.round(mins / 30) / 2).toString().replace(".5", "½")} working hrs`}</span>`;
  }
  // Same as the server's workingMinutes, for the live "waiting" badge.
  function workingMins(from, to) {
    if (to <= from) return 0;
    const m = (t) => +t.slice(11, 13) * 60 + +t.slice(14, 16);
    let total = 0;
    for (let d = from.slice(0, 10); d <= to.slice(0, 10); d = addDays(d, 1)) {
      if (!isWorking(d)) continue;
      const a = Math.max(540, d === from.slice(0, 10) ? m(from) : 0), b = Math.min(1050, d === to.slice(0, 10) ? m(to) : 1440);
      if (b > a) total += b - a;
    }
    return total;
  }

  function actions(l) {
    if (playing) return "";
    const b = (op, label, cls = "secondary") => `<button class="btn ${cls}" data-pl="${l.id}" data-op="${op}">${label}</button>`;
    const lost = `<select data-lost="${l.id}"><option value="">Not going ahead…</option>${Object.entries(cat.lost_reasons).filter(([k]) => k !== "no_response").map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("")}</select>`;
    if (l.stage === "awaiting_callback") return `<div class="pl-acts">${b("called_book", "Called: book a consultation", "")}${b("called", "Called: talked it through")}${lost}</div>`;
    if (l.stage === "booked") return `<div class="pl-acts">${b("instructed", "Instructed", "")}${b("thinking", "Thinking about it")}${lost}</div>`;
    if (l.stage === "deciding") return `<div class="pl-acts">${b(l.thinking ? "client_instructed" : "instructed", l.thinking ? "Client came back: instructed" : "Instructed", "")}${l.thinking ? "" : b("thinking", "Thinking about it")}${lost}</div>`;
    if (l.stage === "lost" && l.lost_reason === "no_response") return `<div class="pl-acts">${b("client_instructed", "Client came back: instructed")}</div>`;
    return "";
  }

  function card(l) {
    const fee = cat.fees[l.area] || 1500;
    const badges = [
      `<span class="pl-b">${l.source === "sms" ? "Missed call" : "Website"}</span>`,
      l.after_hours ? `<span class="pl-b night">Out of hours</span>` : "",
      l.won_back ? `<span class="pl-b won">Won back</span>` : "",
      l.stage === "lost" ? `<span class="pl-b lost">${esc(cat.lost_reasons[l.lost_reason] || "Lost")}</span>` : "",
    ].join("");
    const events = l.events.slice().reverse().map((e) => {
      const mail = e.email ? `<details class="dc-mail"><summary>${e.email.kind === "staff" ? "Email to" : "Email to client"} ${esc(e.email.to_name)}: <b>${esc(e.email.subject)}</b></summary><div class="quote">${esc(e.email.text)}</div></details>` : "";
      return `<li class="ev-${esc(e.type)}"><span class="ei">${ICON[e.type] || "·"}</span><div><span class="ed">${esc(stampLabel(e.at))}</span> ${esc(e.text)}${mail}</div></li>`;
    }).join("");
    const next = l.next?.text ? `<div class="pl-next">Next: ${esc(l.next.text)}${l.next.at ? ` · ${esc(stampLabel(l.next.at))}` : ""}</div>` : "";
    return `<article class="pl-card" style="--c:${areaColour(l.area)}">
      <div class="pl-top"><b>${esc(l.client.name)}</b><span class="meta">${gbp(fee)}</span></div>
      <div class="meta">${esc(AREA_LABELS[l.area] || l.area)}${l.consult_date && ["booked", "deciding"].includes(l.stage) ? ` · seen ${esc(short(l.consult_date))}`.replace("seen", l.stage === "booked" ? "consultation" : "seen") : ""}</div>
      <div class="pl-badges">${badges}${waitedText(l)}</div>
      ${next}${actions(l)}
      <details class="pl-log"><summary class="meta">What the agent did (${l.events.length})</summary><ol class="dc-events">${events}</ol></details>
    </article>`;
  }

  function renderReport() {
    const r = st.report;
    if (!r || !r.enquiries) return "";
    const sources = Object.entries(r.by_source).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v.enquiries}</td><td>${v.instructed}</td><td>${gbp(v.value)}</td></tr>`).join("");
    const reasons = r.lost_reasons.length ? r.lost_reasons.map((x) => `<li>${esc(x.reason)}: <b>${x.n}</b></li>`).join("") : "<li>None yet</li>";
    const med = r.callback_median_minutes;
    return `<div class="pl-report">
      <div class="pl-kpis">
        <div><span class="eyebrow">Instructed</span><b>${gbp(r.value_won)}</b><span>${r.instructed} client${r.instructed === 1 ? "" : "s"}${r.conversion !== null ? ` · ${r.conversion}% of decided` : ""}</span></div>
        <div class="hl"><span class="eyebrow">Won back by follow-up</span><b>${gbp(r.value_won_back)}</b><span>${r.won_back} client${r.won_back === 1 ? "" : "s"} who said "I'll think about it"</span></div>
        <div><span class="eyebrow">Not instructed</span><b>${gbp(r.value_lost)}</b><span>${r.lost} client${r.lost === 1 ? "" : "s"}</span></div>
        <div><span class="eyebrow">Still open</span><b>${gbp(r.value_open)}</b><span>${r.open} enquir${r.open === 1 ? "y" : "ies"}</span></div>
        <div><span class="eyebrow">Call-back time</span><b>${med === null ? "–" : med < 60 ? `${med} min` : `${(Math.round(med / 30) / 2).toString().replace(".5", "½")} hrs`}</b><span>median, working hours · ${r.callbacks_over_2h} over 2 hrs</span></div>
      </div>
      <div class="pl-rep2">
        <div><span class="eyebrow">Where clients came from</span><table class="pl-t"><tr><th>Source</th><th>Enquiries</th><th>Instructed</th><th>Fees</th></tr>${sources}</table></div>
        <div><span class="eyebrow">Why clients didn't instruct</span><ul class="pl-why">${reasons}</ul>
          <p class="meta" style="margin-top:10px">${r.after_hours} of ${r.enquiries} enquiries came in out of hours. ${esc(r.fees_note)}</p></div>
      </div>
    </div>`;
  }

  function render(status) {
    if (!cat || !st || !firm) return;
    const off = busy || playing ? "disabled" : "";
    store = FirmStore.load();
    const have = new Set(st.leads.map((l) => l.matter_id).filter(Boolean));
    const fromMatters = store.matters.filter((m) => ["booked", "awaiting_callback"].includes(m.agent?.outcome) && !have.has(m.id)).length;
    const cols = COLS.map(([key, label, hint]) => {
      const ls = st.leads.filter((l) => l.stage === key);
      return `<div class="pl-col"><div class="pl-colhead"><b>${label}</b> <span class="n">${ls.length}</span><div class="meta">${hint}</div></div>${ls.map(card).join("")}</div>`;
    }).join("");
    $p("plMain").innerHTML = `
      <div class="dc-bar">
        <div><span class="eyebrow">${LIVE ? "Now" : "Simulated time"}</span><div class="dc-date">${esc(long(st.now.slice(0, 10)))}, ${esc(st.now.slice(11))}</div></div>
        <div class="dc-btns">
          ${playing ? `<button class="btn secondary" id="plStop">Pause</button>` : `<button class="btn" id="plPlay" ${off}>▶ ${st.leads.length ? "Play the next three weeks" : "Play the demo: eight enquiries, three weeks"}</button>`}
          <button class="btn secondary" id="plNext" ${off || (!st.leads.length ? "disabled" : "")}>Next run →</button>
          <button class="btn secondary" id="plDay" ${off || (!st.leads.length ? "disabled" : "")}>Next day →</button>
          ${fromMatters && !playing ? `<button class="btn secondary" id="plAdd" ${off}>Add ${fromMatters} enquir${fromMatters === 1 ? "y" : "ies"} from Matters</button>` : ""}
        </div>
        <span class="meta" id="plStatus">${busy || playing ? `<span class="spinner"></span> ${esc(status || "Working…")}` : ""}</span>
      </div>
      <div class="error" id="plError"></div>
      ${renderReport()}
      ${st.leads.length ? `<div class="pl-board">${cols}</div>` : `<div class="empty" style="margin-top:18px">No enquiries in the pipeline yet. Press play to watch the follow-up agent work eight enquiries over three weeks, or send some enquiries through the intake agent and add them from Matters.</div>`}
      ${st.leads.length && !playing ? `<div class="simbar" style="margin-top:26px"><button class="btn danger" id="plReset">Clear the pipeline</button><span class="meta">Clears the enquiries here and resets the clock. Emails stay in the inbox and document files stay on the Documents tab.</span></div>` : ""}`;
    wire();
  }

  let armed = false;
  function wire() {
    $p("plPlay")?.addEventListener("click", () => guard(play));
    $p("plStop")?.addEventListener("click", () => { stopPlay = true; });
    $p("plNext")?.addEventListener("click", () => guard(async () => { await step(); await refreshReport(); }));
    $p("plDay")?.addEventListener("click", () => guard(nextDay));
    $p("plAdd")?.addEventListener("click", () => guard(async () => { const n = await addFromMatters(); flash(`${n} enquir${n === 1 ? "y" : "ies"} added. The agent will follow ${n === 1 ? "it" : "them"} up from here.`); }));
    $p("plReset")?.addEventListener("click", () => {
      if (!armed) { armed = true; $p("plReset").textContent = "Tap again to confirm"; setTimeout(() => { armed = false; if ($p("plReset")) $p("plReset").textContent = "Clear the pipeline"; }, 4000); return; }
      armed = false; st = blank(demoStart()); save(); render();
    });
    document.querySelectorAll("#plMain [data-pl]").forEach((b) => b.addEventListener("click", () => {
      const l = st.leads.find((x) => x.id === b.dataset.pl);
      if (!l) return;
      const op = b.dataset.op;
      guard(async () => {
        if (op === "called_book") await staff(l, "called", { consult_date: addWorking(st.now.slice(0, 10), 2) });
        else await staff(l, op);
        save(); await refreshReport();
      });
    }));
    document.querySelectorAll("#plMain [data-lost]").forEach((s) => s.addEventListener("change", () => {
      const l = st.leads.find((x) => x.id === s.dataset.lost);
      if (l && s.value) guard(async () => { await staff(l, "lost", { reason: s.value }); save(); await refreshReport(); });
    }));
  }

  // ---------- styles ----------
  const css = `
  .pl-report { margin-top: 20px; }
  .pl-kpis { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 10px; }
  .pl-kpis > div { background: var(--card); border: 1px solid var(--line); border-radius: 6px; padding: 12px 14px; display: flex; flex-direction: column; gap: 6px; }
  .pl-kpis b { font: 400 28px/1 var(--serif); letter-spacing: -.5px; }
  .pl-kpis span:last-child { font-size: 12.5px; color: var(--muted); }
  .pl-kpis .hl { border-color: var(--green); box-shadow: inset 0 0 0 1px var(--green); }
  .pl-kpis .hl b { color: var(--green); }
  .pl-rep2 { display: grid; grid-template-columns: 1.4fr 1fr; gap: 10px; margin-top: 10px; }
  .pl-rep2 > div { background: var(--card); border: 1px solid var(--line); border-radius: 6px; padding: 12px 14px; }
  .pl-t { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 13px; }
  .pl-t th, .pl-t td { text-align: left; padding: 5px 6px; border-bottom: 1px solid var(--line); }
  .pl-t th { font: 500 10.5px/1 var(--mono); letter-spacing: .05em; text-transform: uppercase; color: var(--muted); }
  .pl-t td:not(:first-child), .pl-t th:not(:first-child) { text-align: right; }
  .pl-why { margin: 8px 0 0; padding-left: 18px; font-size: 13.5px; }
  .pl-board { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 10px; margin-top: 18px; align-items: start; }
  .pl-col { background: color-mix(in srgb, var(--line) 35%, transparent); border-radius: 6px; padding: 8px; display: flex; flex-direction: column; gap: 8px; min-height: 120px; }
  .pl-colhead { padding: 4px 4px 2px; font-size: 13.5px; }
  .pl-colhead .n { font: 500 11px/1 var(--mono); background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 2px 6px; }
  .pl-colhead .meta { font-size: 11.5px; margin-top: 3px; }
  .pl-card { background: var(--card); border: 1px solid var(--line); border-left: 4px solid var(--c); border-radius: 5px; padding: 10px 11px; font-size: 13px; display: flex; flex-direction: column; gap: 5px; animation: dcIn .4s ease; }
  .pl-top { display: flex; justify-content: space-between; gap: 6px; }
  .pl-badges { display: flex; flex-wrap: wrap; gap: 4px; }
  .pl-b, .pl-wait { font: 500 9.5px/1 var(--mono); letter-spacing: .04em; text-transform: uppercase; padding: 4px 5px; border-radius: 3px; background: var(--bg); color: var(--ink-2); border: 1px solid var(--line); }
  .pl-b.night { background: #e6e9f5; color: #34407a; border-color: transparent; }
  .pl-b.won { background: var(--green-soft); color: var(--green); border-color: transparent; }
  .pl-b.lost { background: var(--red-soft); color: var(--red); border-color: transparent; }
  .pl-wait.warn { background: var(--amber-soft); color: var(--amber); border-color: transparent; }
  .pl-wait.bad { background: var(--red-soft); color: var(--red); border-color: transparent; }
  .pl-next { font-size: 12px; color: var(--muted); }
  .pl-acts { display: flex; flex-direction: column; gap: 5px; margin-top: 3px; }
  .pl-acts .btn { padding: 6px 8px; font-size: 12px; }
  .pl-acts select { font: 400 12px/1.3 var(--sans); padding: 6px; border: 1px solid var(--line-2); border-radius: 4px; background: var(--card); }
  .pl-log summary { cursor: pointer; font-size: 11.5px; }
  .pl-log .dc-events { max-height: 240px; font-size: 12.5px; margin-top: 6px; }
  .dc-events .ev-nudge, .dc-events .ev-escalate, .dc-events .ev-cold { color: var(--red); }
  .dc-events .ev-instructed { color: var(--green); }
  .dc-events .ev-checkin, .dc-events .ev-ask { color: var(--ink-2); }
  @media (max-width: 1100px) { .pl-board { grid-template-columns: repeat(2, minmax(0, 1fr)); } .pl-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); } .pl-rep2 { grid-template-columns: 1fr; } }
  @media (max-width: 640px) { .pl-board, .pl-kpis { grid-template-columns: 1fr; } }`;
  const style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);

  // ---------- start ----------
  async function init() {
    if (cat) return;
    try {
      cat = await api({ action: "catalogue" });
      st = load() || blank(demoStart());
      if (LIVE) st.now = londonNow(); // live: the real time; the agent runs every 15 minutes on the server
      const wait = () => (firm ? render() : setTimeout(wait, 100));
      wait();
    } catch (err) {
      $p("plMain").innerHTML = `<div class="error">Couldn't load the follow-up agent: ${esc(err.message)}</div>`;
    }
  }
  document.querySelector('[data-view="pipeline"]')?.addEventListener("click", () => { init(); if (cat && st) render(); });
  if (location.hash === "#pipeline") { showView("pipeline"); init(); }
})();
