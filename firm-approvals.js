// The "To approve" tab (live mode only): messages the agent wrote to clients, waiting for a
// member of staff. The server sends a message only when it's approved here (lib/approvals.js).
// Uses $, esc, store, showView, openMatter and renderInbox from firm.html and firm-shared.js.
if (LIVE) (() => {
  let data = { waiting: [], decided: [] };
  let busy = false;
  let opened = false;
  const at = (iso) => new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  async function call(payload) {
    const res = await fetch("/api/approvals", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    const out = await res.json().catch(() => ({}));
    if (res.status === 401) { location.assign("/login"); throw new Error("Please log in again."); }
    if (!res.ok) throw new Error(out.error || "Something went wrong. Please try again.");
    return out;
  }

  // How a message in the Inbox stands now.
  window.Approvals = {
    describe(id) {
      const m = [...data.waiting, ...data.decided].find((x) => x.id === id);
      if (!m) return "";
      return m.status === "sent" ? `${m.delivery}, approved by ${m.decided_by}, ${at(m.decided_at)}`
        : m.status === "declined" ? `not sent: declined by ${m.decided_by}, ${at(m.decided_at)}`
        : m.status === "failed" ? `${m.delivery}` : "waiting for staff approval";
    },
  };

  function card(m) {
    const matter = store.matters.find((x) => x.id === m.matter_id);
    const a = matter?.agent || {};
    const warn = a.conflicts?.length ? "Possible conflict of interest. Check it before anyone contacts this person."
      : a.conflict_list_missing ? "Conflicts haven't been checked: no conflict list has been imported." : "";
    return `<div class="card ap" data-id="${esc(m.id)}" style="margin-bottom:16px">
      <div class="meta">${esc(m.matter_id)} · written ${esc(at(m.created_at))}${matter?.summary?.urgency ? ` · ${esc(matter.summary.urgency)}` : ""}</div>
      <h3 style="margin:6px 0 2px">${esc(matter?.summary?.headline || "Enquiry")}</h3>
      ${warn ? `<div style="color:var(--red);font-weight:600;font-size:14px;margin-top:8px">${esc(warn)}</div>` : ""}
      ${m.status === "failed" ? `<div style="color:var(--red);font-size:14px;margin-top:8px">Last try: ${esc(m.delivery)}</div>` : ""}
      ${matter ? `<details style="margin-top:12px"><summary class="meta" style="cursor:pointer">What they wrote</summary><div class="quote">${esc(matter.enquiry)}</div></details>` : ""}
      <div class="field"><b>Message</b><div>To: ${esc(m.to_name || "")} &lt;${esc(m.recipient)}&gt;</div><div style="margin-bottom:6px">Subject: ${esc(m.subject)}</div><div class="quote">${esc(m.body)}</div></div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:14px">
        <button type="button" class="btn" data-act="approve">Approve and send</button>
        <button type="button" class="btn secondary" data-act="decline">Decline: I'll reply myself</button>
        <button type="button" class="linkbtn" data-act="open">Open the matter</button>
      </div>
    </div>`;
  }

  function render() {
    $("nApprove").textContent = data.waiting.length;
    const past = data.decided.slice(0, 20);
    $("apMain").innerHTML = (data.waiting.map(card).join("") || `<div class="empty">Nothing is waiting for you.</div>`)
      + (past.length ? `<div style="margin-top:28px"><span class="eyebrow">Lately</span>${past.map((m) => `<div class="meta" style="margin-top:8px">${esc(m.matter_id)} · ${esc(m.subject)} · ${esc(window.Approvals.describe(m.id))}</div>`).join("")}</div>` : "");
  }

  async function refresh() {
    data = await call({ action: "list" });
    render();
    renderInbox();
  }

  $("apMain").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-act]");
    if (!b || busy) return;
    const id = b.closest(".ap").dataset.id;
    const act = b.dataset.act;
    if (act === "open") return openMatter(data.waiting.find((m) => m.id === id).matter_id);
    busy = true;
    $("apError").textContent = "";
    b.disabled = true;
    b.textContent = act === "approve" ? "Sending…" : "Declining…";
    try { await call({ action: act, id }); } catch (err) { $("apError").textContent = err.message; }
    await refresh().catch((err) => { $("apError").textContent = err.message; render(); });
    busy = false;
  });

  document.querySelector('[data-view="approvals"]').hidden = false;
  const load = () => refresh().then(() => {
    // Open on this tab when something is waiting, but only as the page loads.
    if (!opened && data.waiting.length) showView("approvals");
    opened = true;
  }).catch((err) => { $("apError").textContent = err.message; });
  load();
  setInterval(() => { if (!busy && !document.hidden) refresh().catch(() => {}); }, 60_000);
})();
