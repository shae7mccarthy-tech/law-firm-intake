// Links to the firm's own systems: its diaries (Outlook or Google Calendar), its case
// management system (Clio or LEAP) and its CRM, the enquiry pipeline (Clio Grow or HubSpot).
//
// After the agent has finished an enquiry, this file copies the result to where fee earners
// already work:
//   - a booked consultation becomes an event in the department head's diary
//   - a booked or awaiting-callback enquiry becomes a contact, a matter and a fee-earner note
//     in the case system
// Rules, enforced here in code:
//   - Escalated enquiries (possible conflict, someone in danger) are NOT copied anywhere.
//     A person decides first, so the case system never holds a record of someone the firm
//     may be acting against.
//   - Enquiries the firm doesn't cover are NOT copied (data minimisation: we don't keep
//     personal data we have no use for).
//   - The diary event carries only the client's name, the practice area and the reference.
//     The full note goes to the case system, which has the firm's access controls, not the
//     diary, which is often shared with secretaries and the whole team.
//   - The CRM gets only what it needs to follow up a lead: name, contact details, where the
//     enquiry came from, practice area, urgency, outcome and the next step. Never the client's
//     own words, the other parties or risk flags: CRMs are often open to marketing staff.
//   - Every lead the firm can act on goes to the CRM, including ones still awaiting a call
//     back, so the firm can see which enquiries turn into instructions and which go cold.
//
// Each connector builds the exact API request the real service expects. In this demo nothing
// is sent: the request is recorded and a realistic reply is simulated, so the back office can
// show it. Live sending needs the firm's own sign-in (OAuth), set up on the server for a
// pilot: INTEGRATIONS_LIVE=1 plus the connector's token variable. Choices made in a visitor's
// browser can never switch on live sending.

import { slotLabel } from "./calendar.js";
import { areaLabel, areaFor } from "./settings.js";

const CONSULT_MINUTES = 45;
const TZ = "Europe/London";

export const CONNECTORS = {
  outlook: {
    id: "outlook", kind: "diary", name: "Outlook", vendor: "Microsoft 365",
    blurb: "Books consultations straight into each fee earner's Outlook calendar, and reads their busy times so the agent never double-books a hearing.",
    scopes: ["Read and write calendars you can access (Calendars.ReadWrite.Shared)", "Read free/busy times for your team"],
    tokenEnv: "MS_GRAPH_TOKEN",
  },
  google: {
    id: "google", kind: "diary", name: "Google Calendar", vendor: "Google Workspace",
    blurb: "Books consultations straight into each fee earner's Google Calendar, and reads their busy times so the agent never double-books a hearing.",
    scopes: ["See and edit events on calendars you can access (calendar.events)", "See free/busy times (calendar.freebusy)"],
    tokenEnv: "GOOGLE_CALENDAR_TOKEN",
  },
  clio: {
    id: "clio", kind: "case", name: "Clio Manage", vendor: "Clio (UK and EU data region)",
    blurb: "Creates the client contact, opens a pending matter in the right practice area and files the fee-earner note on it.",
    scopes: ["Contacts: read and write", "Matters: read and write", "Notes: write"],
    tokenEnv: "CLIO_TOKEN",
  },
  leap: {
    id: "leap", kind: "case", name: "LEAP", vendor: "LEAP Legal Software",
    blurb: "Creates the client card, opens a new matter of the right type and saves the fee-earner note to the matter.",
    scopes: ["Cards: create", "Matters: create", "Matter notes: write"],
    tokenEnv: "LEAP_TOKEN",
    note: "LEAP connections go through LEAP's integration partner programme, so the request shape here is ours until we're approved.",
  },
  clio_grow: {
    id: "clio_grow", kind: "crm", name: "Clio Grow", vendor: "Clio's intake CRM (EU data region)",
    blurb: "Puts every new enquiry in Grow's lead inbox, with where it came from, the practice area, urgency and the next step, so you can see which enquiries become instructions.",
    scopes: ["Lead inbox: add new leads (using the inbox token from Grow's settings)"],
    tokenEnv: "CLIO_GROW_INBOX_TOKEN", auth: "body",
    note: "Grow's lead inbox only takes new enquiries, so document progress stays on the Documents tab.",
  },
  hubspot: {
    id: "hubspot", kind: "crm", name: "HubSpot", vendor: "HubSpot CRM (free or paid)",
    blurb: "Adds a contact and a deal in an Enquiries pipeline for every new enquiry, then moves the deal along as the consultation is booked and the client's documents come in.",
    scopes: ["Contacts: read and write", "Deals: read and write", "Notes on deals: write", "Set up an Enquiries pipeline and five Tenet fields"],
    tokenEnv: "HUBSPOT_TOKEN",
  },
};

// The Enquiries pipeline Tenet sets up in HubSpot on connection. HubSpot gives custom stages
// numeric ids; these are the demo's, and a real connection stores the ids HubSpot returns.
export const CRM_STAGES = {
  new_enquiry: { id: "1180437701", label: "New enquiry: call back" },
  consultation_booked: { id: "1180437702", label: "Consultation booked" },
  collecting_documents: { id: "1180437703", label: "Instructed: collecting documents" },
  documents_complete: { id: "1180437704", label: "Documents complete" },
  needs_fee_earner: { id: "1180437705", label: "Needs the fee earner" },
  deciding: { id: "1180437706", label: "Consultation held: deciding" },
  lost: { id: "closedlost", label: "Not instructed" },
};
const HUBSPOT_PIPELINE = "1180437700";
// A document file's status, and the pipeline stage it puts the deal in.
const DOC_STAGE = { collecting: "collecting_documents", paused: "collecting_documents", complete: "documents_complete", stalled: "needs_fee_earner", with_fee_earner: "needs_fee_earner" };

// What the browser may send: which diary and which case system are connected. Nothing else
// is taken from it.
export function cleanIntegrations(raw) {
  const pick = (id, kind) => (CONNECTORS[id]?.kind === kind ? id : null);
  return { diary: pick(raw?.diary, "diary"), case: pick(raw?.case, "case"), crm: pick(raw?.crm, "crm") };
}

export const isLive = (id) => process.env.INTEGRATIONS_LIVE === "1" && !!process.env[CONNECTORS[id]?.tokenEnv];

// ---------- small helpers ----------
const pad = (n) => String(n).padStart(2, "0");
function endOf(slotId, minutes = CONSULT_MINUTES) {
  const [date, time] = slotId.split("T");
  const [h, m] = time.split(":").map(Number);
  const total = h * 60 + m + minutes;
  return `${date}T${pad(Math.floor(total / 60))}:${pad(total % 60)}:00`;
}
const splitName = (name = "") => {
  const parts = String(name).trim().split(/\s+/);
  return { first: parts.length > 1 ? parts.slice(0, -1).join(" ") : parts[0] || "", last: parts.length > 1 ? parts.at(-1) : "" };
};
// Stable fake ids, so the same enquiry always gets the same ids in the demo.
function fakeId(seed, len = 10, alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ0123456789") {
  let h = 2166136261;
  for (const c of String(seed)) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  let out = "";
  for (let i = 0; i < len; i++) { h = Math.imul(h ^ (h >>> 13), 2654435761) >>> 0; out += alphabet[h % alphabet.length]; }
  return out;
}
const fakeNum = (seed, min, max) => min + (parseInt(fakeId(seed, 6, "0123456789"), 10) % (max - min));

// The fee-earner note as plain text, for the case system.
export function noteText({ summary, contact, enquiry, agent, ref }) {
  const s = summary;
  return [
    s.headline,
    ``,
    `Practice area: ${s.practice_area} · Urgency: ${s.urgency}`,
    `Client: ${contact.name || ""}${contact.email ? " · " + contact.email : ""}${contact.phone ? " · " + contact.phone : ""}`,
    agent.booking ? `Consultation: ${agent.booking.label} (${agent.booking.booking_id})` : `No consultation booked yet: call the client back.`,
    s.other_parties?.length ? `Other parties: ${s.other_parties.join(", ")} (conflict check clear at intake)` : `Other parties: none named yet. Re-run the conflict check once they are.`,
    s.key_dates?.length ? `Key dates: ${s.key_dates.map((d) => `${d.date}: ${d.significance}`).join("; ")}` : "",
    s.risk_flags?.length ? `Risk flags: ${s.risk_flags.join("; ")}` : "",
    s.recommended_next_step ? `Suggested next step: ${s.recommended_next_step}` : "",
    ``,
    `Client's own words:`,
    `"${String(enquiry || "").slice(0, 1500)}"`,
    ``,
    `Written by the intake agent (${ref}). A solicitor reviews before any advice is given.`,
  ].filter((l) => l !== "").join("\n");
}

// ---------- diary connectors ----------
function diaryEvent(id, { booking, area, head, headEmail, client, ref }) {
  const start = `${booking.slot_id}:00`;
  const end = endOf(booking.slot_id);
  const title = `Initial consultation: ${client} (${area})`;
  const body = `Phone consultation booked by the intake agent.\nRef: ${ref === booking.booking_id ? ref : `${ref} · ${booking.booking_id}`}\nThe fee-earner note is on the matter in the case system.`;
  if (id === "outlook") {
    return {
      method: "POST",
      url: `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(headEmail)}/events`,
      body: {
        subject: title,
        body: { contentType: "text", content: body },
        start: { dateTime: start, timeZone: "GMT Standard Time" },
        end: { dateTime: end, timeZone: "GMT Standard Time" },
        categories: ["Intake agent"],
        showAs: "busy",
        isReminderOn: true, reminderMinutesBeforeStart: 15,
      },
      summary: `Event in ${head}'s Outlook calendar`,
      reply: () => ({ id: `AAMkAG${fakeId(ref + "o", 22)}=`, webLink: "https://outlook.office365.com/calendar/item/…" }),
    };
  }
  return {
    method: "POST",
    url: `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(headEmail)}/events`,
    body: {
      summary: title,
      description: body,
      start: { dateTime: start, timeZone: TZ },
      end: { dateTime: end, timeZone: TZ },
      colorId: "9",
      reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 15 }] },
    },
    summary: `Event in ${head}'s Google Calendar`,
    reply: () => ({ id: fakeId(ref + "g", 26, "abcdefghijklmnopqrstuv0123456789").toLowerCase(), htmlLink: "https://calendar.google.com/calendar/event?eid=…" }),
  };
}

// ---------- case system connectors ----------
function caseRequests(id, { contact, areaName, headline, note, ref, status, urgency }) {
  const { first, last } = splitName(contact.name);
  const contactNo = fakeNum(ref + "c", 10_000_000, 99_999_999);
  const matterNo = fakeNum(ref + "m", 10_000_000, 99_999_999);
  const displayNo = `${String(fakeNum(ref + "d", 120, 999)).padStart(5, "0")}-${(last || first).replace(/[^A-Za-z]/g, "")}`;
  const description = `${areaName}: ${headline}`.slice(0, 250);
  if (id === "clio") {
    const base = "https://eu.app.clio.com/api/v4";
    return {
      refs: { contact: String(contactNo), matter: displayNo },
      summary: `Contact, pending ${areaName} matter ${displayNo} and fee-earner note in Clio`,
      requests: [
        { label: "Client contact", method: "POST", url: `${base}/contacts.json`, body: { data: {
          type: "Person", first_name: first, last_name: last,
          email_addresses: contact.email ? [{ name: "Home", address: contact.email, default_email: true }] : [],
          phone_numbers: contact.phone ? [{ name: "Mobile", number: contact.phone, default_number: true }] : [],
        } }, reply: { data: { id: contactNo } } },
        { label: "Matter", method: "POST", url: `${base}/matters.json`, body: { data: {
          client: { id: contactNo }, description, status: "Pending",
          practice_area: { name: areaName }, // looked up to its id on first connection
          custom_field_values: [{ field_name: "Intake status", value: status }, { field_name: "Urgency", value: urgency }],
        } }, reply: { data: { id: matterNo, display_number: displayNo } } },
        { label: "Fee-earner note", method: "POST", url: `${base}/notes.json`, body: { data: {
          type: "Matter", matter: { id: matterNo }, subject: `Intake note (${ref})`, detail: note,
        } }, reply: { data: { id: fakeNum(ref + "n", 100_000_000, 999_999_999) } } },
      ],
    };
  }
  const base = "https://api.leap.co.uk/v1"; // partner API, base URL confirmed on approval
  const leapMatter = `${String(fakeNum(ref + "l", 1000, 9999))}/${new Date().getFullYear()}`;
  return {
    refs: { contact: `CARD-${fakeId(ref + "c", 6)}`, matter: leapMatter },
    summary: `Client card, new ${areaName} matter ${leapMatter} and fee-earner note in LEAP`,
    requests: [
      { label: "Client card", method: "POST", url: `${base}/cards`, body: {
        type: "Person", firstName: first, lastName: last, email: contact.email || "", mobile: contact.phone || "",
      }, reply: { cardId: `CARD-${fakeId(ref + "c", 6)}` } },
      { label: "Matter", method: "POST", url: `${base}/matters`, body: {
        clientCardId: `CARD-${fakeId(ref + "c", 6)}`, matterType: areaName, description, status: "Enquiry",
      }, reply: { matterId: fakeId(ref + "m", 12), matterNumber: leapMatter } },
      { label: "Fee-earner note", method: "POST", url: `${base}/matters/${leapMatter}/notes`, body: {
        subject: `Intake note (${ref})`, text: note,
      }, reply: { noteId: fakeId(ref + "n", 12) } },
    ],
  };
}

// ---------- CRM connectors ----------
const SOURCES = { web: "Website enquiry form", sms: "Missed call, then text-back" };
function sourceLabel(source) {
  const base = SOURCES[source?.channel] || SOURCES.web;
  return source?.after_hours ? `${base} (out of hours)` : base;
}

// What the CRM is told. Deliberately short: see the rules at the top of this file.
export function crmText({ summary, areaName, agent, ref, source }) {
  return [
    `${areaName}: ${summary.headline}`,
    `Source: ${sourceLabel(source)} · Urgency: ${summary.urgency}`,
    agent.booking ? `Consultation booked: ${agent.booking.label}` : `Awaiting a call back from the firm`,
    summary.recommended_next_step ? `Next step: ${summary.recommended_next_step}` : "",
    `Ref: ${ref}. The full intake note is with the fee earner.`,
  ].filter(Boolean).join("\n");
}

function crmRequests(id, { contact, areaName, practiceArea, summary, agent, ref, source }) {
  const { first, last } = splitName(contact.name);
  const text = crmText({ summary, areaName, agent, ref, source });
  const stage = CRM_STAGES[agent.booking ? "consultation_booked" : "new_enquiry"];
  if (id === "clio_grow") {
    // https://docs.developers.clio.com/guides/clio-grow/lead-inbox-api/
    return {
      ref: `Lead inbox · ${ref}`,
      summary: `New lead in Clio Grow's inbox, marked ${agent.booking ? "consultation booked" : "awaiting call back"} (${sourceLabel(source).toLowerCase()})`,
      requests: [{ label: "New lead", method: "POST", url: "https://eu.grow.clio.com/inbox_leads", body: {
        inbox_lead: {
          from_first: first || "Unknown", from_last: last || "(surname not given)",
          from_message: text, from_email: contact.email || undefined, from_phone: contact.phone || undefined,
          referring_url: source?.channel === "sms" ? "Missed call text-back handled by the Tenet intake agent" : "Website enquiry form (Tenet intake agent)",
          from_source: "Tenet intake agent",
        },
        inbox_lead_token: "•••• (from Grow's inbox settings, kept on the server)",
      }, reply: { inbox_lead: { id: fakeNum(ref + "gl", 1_000_000, 9_999_999), from_first: first, from_last: last || "(surname not given)" } } }],
    };
  }
  // HubSpot: https://developers.hubspot.com/docs/api-reference/crm-objects-v3/guide
  const base = "https://api.hubapi.com/crm/v3/objects";
  const seed = contact.email || ref; // same seed as crmDocumentUpdate, so the demo ids match
  const contactId = String(fakeNum(seed + "hc", 10_000_000, 99_999_999)) + "01";
  const dealId = String(fakeNum(seed + "hd", 10_000_000, 99_999_999)) + "02";
  const props = { firstname: first, lastname: last, ...(contact.email ? { email: contact.email } : {}), ...(contact.phone ? { phone: contact.phone } : {}), lifecyclestage: "lead", tenet_source: sourceLabel(source) };
  return {
    ref: `Deal ${dealId}`,
    summary: `Contact and deal in HubSpot's Enquiries pipeline, at "${stage.label}" (${sourceLabel(source).toLowerCase()})`,
    requests: [
      contact.email
        // Upsert by email, so a returning client doesn't become a duplicate contact.
        ? { label: "Client contact (matched on email)", method: "POST", url: `${base}/contacts/batch/upsert`, body: { inputs: [{ idProperty: "email", id: contact.email, properties: props }] }, reply: { status: "COMPLETE", results: [{ id: contactId, new: true }] } }
        : { label: "Client contact", method: "POST", url: `${base}/contacts`, body: { properties: props }, reply: { id: contactId } },
      { label: "Deal", method: "POST", url: `${base}/deals`, body: {
        properties: {
          dealname: `${contact.name || "New client"}: ${areaName}`, pipeline: HUBSPOT_PIPELINE, dealstage: stage.id,
          tenet_ref: ref, tenet_practice_area: practiceArea, tenet_urgency: summary.urgency, tenet_source: sourceLabel(source),
        },
        associations: [{ to: { id: contactId }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 3 }] }],
      }, reply: { id: dealId } },
      { label: "Note on the deal", method: "POST", url: `${base}/notes`, body: {
        properties: { hs_timestamp: new Date().toISOString(), hs_note_body: text },
        associations: [{ to: { id: dealId }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 214 }] }],
      }, reply: { id: String(fakeNum(ref + "hn", 10_000_000, 99_999_999)) + "03" } },
    ],
  };
}

// The document chasing agent moved a file to a new status: move the client's deal along.
// HubSpot finds the deal through the client's contact (by email), so nothing extra has to be
// stored on the file. Returns null when there's nothing to tell the CRM.
export async function crmDocumentUpdate({ integrations, file, from }) {
  const conn = cleanIntegrations(integrations);
  if (!conn.crm || !file || file.status === from) return null;
  const c = CONNECTORS[conn.crm];
  if (c.id === "clio_grow") {
    // Only said once, when the file is opened.
    return from === null ? { connector: c.id, name: c.name, kind: "crm", status: "skipped", summary: "Clio Grow's lead inbox only takes new enquiries, so document progress isn't sent to it." } : null;
  }
  const stageKey = DOC_STAGE[file.status];
  if (!stageKey || (from && DOC_STAGE[from] === stageKey)) return null;
  return crmMoveDeal(c, file.client?.email, stageKey);
}

// The follow-up agent recorded a new stage for a lead: move the client's deal to match.
// Clio Grow's lead inbox can't be updated, so it's only told about new leads.
const PIPELINE_STAGE = { booked: "consultation_booked", deciding: "deciding", instructed: "collecting_documents", lost: "lost" };
export async function crmPipelineUpdate({ integrations, lead, from, lostReason }) {
  const conn = cleanIntegrations(integrations);
  if (!conn.crm || conn.crm === "clio_grow" || !lead || lead.stage === from) return null;
  const stageKey = PIPELINE_STAGE[lead.stage];
  if (!stageKey) return null;
  return crmMoveDeal(CONNECTORS[conn.crm], lead.client?.email, stageKey, lostReason ? { closed_lost_reason: lostReason } : {});
}

// HubSpot finds the deal through the client's contact (by email), so nothing extra has to be
// stored in the back office.
async function crmMoveDeal(c, email, stageKey, extra = {}) {
  const stage = CRM_STAGES[stageKey];
  if (!email) return { connector: c.id, name: c.name, kind: "crm", status: "skipped", summary: `No email for the client, so the deal can't be found in HubSpot. Move it to "${stage.label}" by hand.` };
  const base = "https://api.hubapi.com/crm/v3/objects";
  const dealId = String(fakeNum(email + "hd", 10_000_000, 99_999_999)) + "02";
  const find = { label: "Find the client's deal", method: "GET", url: `${base}/contacts/${encodeURIComponent(email)}?idProperty=email&associations=deals`, body: null,
    reply: { id: String(fakeNum(email + "hc", 10_000_000, 99_999_999)) + "01", associations: { deals: { results: [{ id: dealId, type: "contact_to_deal" }] } } } };
  const move = { label: "Move the deal", method: "PATCH", url: `${base}/deals/${dealId}`, body: { properties: { dealstage: stage.id, ...extra } }, reply: { id: dealId, properties: { dealstage: stage.id } } };
  try {
    const found = await deliver(c.id, find);
    const id = found.reply?.associations?.deals?.results?.[0]?.id;
    if (!id) throw new Error("no deal found for this client");
    move.url = `${base}/deals/${id}`;
    const moved = await deliver(c.id, move);
    return { connector: c.id, name: c.name, kind: "crm", status: found.live || moved.live ? "synced" : "simulated", summary: `Deal moved to "${stage.label}"`, external_id: `Deal ${id}`,
      requests: [{ ...find, reply: found.reply }, { ...move, reply: moved.reply }].map(({ label, method, url, body, reply }) => ({ label, method, url, body, reply })) };
  } catch (err) {
    return { connector: c.id, name: c.name, kind: "crm", status: "failed", summary: `Couldn't move the deal in HubSpot: ${err.message}. Move it to "${stage.label}" by hand.` };
  }
}

async function deliver(connectorId, req) {
  if (!isLive(connectorId)) return { live: false, reply: typeof req.reply === "function" ? req.reply() : req.reply };
  const c = CONNECTORS[connectorId];
  const token = process.env[c.tokenEnv];
  // Clio Grow's lead inbox takes its token in the body; the body shown on the matter keeps a
  // placeholder, so the token is never stored in the browser.
  const body = c.auth === "body" ? { ...req.body, inbox_lead_token: token } : req.body;
  const res = await fetch(req.url, {
    method: req.method,
    headers: { "content-type": "application/json", accept: "application/json", ...(c.auth === "body" ? {} : { authorization: `Bearer ${token}` }) },
    ...(req.method === "GET" ? {} : { body: JSON.stringify(body) }),
  });
  const reply = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${CONNECTORS[connectorId].name} said ${res.status}`);
  return { live: true, reply };
}

// Copy a finished enquiry to the firm's connected systems. Never throws: a failed sync is
// reported on the matter for a person to fix, and the enquiry itself is already safe.
export async function syncToFirmSystems({ integrations, settings, contact, enquiry, summary, agent, ref, source }) {
  const conn = cleanIntegrations(integrations);
  const out = [];
  if (!conn.diary && !conn.case && !conn.crm) return out;
  ref = ref || agent.booking?.booking_id || `ENQ-${fakeId(enquiry + contact.name, 6)}`;
  const dept = areaFor(settings, summary.practice_area);
  const areaName = areaLabel(settings, summary.practice_area);

  const held = agent.outcome === "escalated" ? "Escalated to a person, so nothing is copied until they decide. This keeps possible conflicts out of the case system."
    : agent.outcome === "referred" ? "Outside the firm's practice areas, so no client record is created (data minimisation)."
    : null;

  if (conn.diary) {
    const c = CONNECTORS[conn.diary];
    if (held || !agent.booking) {
      out.push({ connector: c.id, name: c.name, kind: "diary", status: "skipped", summary: held || "No consultation booked, so no diary event." });
    } else {
      const req = diaryEvent(c.id, { booking: agent.booking, area: areaName, head: dept?.head || "the team", headEmail: dept?.email || settings.supervisor.email, client: contact.name || "New client", ref });
      try {
        const r = await deliver(c.id, req);
        out.push({ connector: c.id, name: c.name, kind: "diary", status: r.live ? "synced" : "simulated", summary: `${req.summary}, ${slotLabel(agent.booking.slot_id)}`,
          external_id: r.reply.id, requests: [{ label: "Calendar event", method: req.method, url: req.url, body: req.body, reply: r.reply }] });
      } catch (err) {
        out.push({ connector: c.id, name: c.name, kind: "diary", status: "failed", summary: `Couldn't add the diary event: ${err.message}. The booking still stands in the intake diary.` });
      }
    }
  }

  if (conn.case) {
    const c = CONNECTORS[conn.case];
    if (held) {
      out.push({ connector: c.id, name: c.name, kind: "case", status: "skipped", summary: held });
    } else {
      const status = agent.booking ? "Consultation booked" : "Awaiting callback";
      const plan = caseRequests(c.id, { contact, areaName, headline: summary.headline, note: noteText({ summary, contact, enquiry, agent, ref }), ref, status, urgency: summary.urgency });
      try {
        const done = [];
        let live = false;
        for (const req of plan.requests) {
          const r = await deliver(c.id, req);
          live = live || r.live;
          done.push({ label: req.label, method: req.method, url: req.url, body: req.body, reply: r.reply });
        }
        out.push({ connector: c.id, name: c.name, kind: "case", status: live ? "synced" : "simulated", summary: plan.summary, external_id: plan.refs.matter, requests: done });
      } catch (err) {
        out.push({ connector: c.id, name: c.name, kind: "case", status: "failed", summary: `Couldn't file it in ${c.name}: ${err.message}. The matter is still on the intake register.` });
      }
    }
  }
  if (conn.crm) {
    const c = CONNECTORS[conn.crm];
    if (held) {
      out.push({ connector: c.id, name: c.name, kind: "crm", status: "skipped", summary: held.replace("case system", "CRM") });
    } else {
      const plan = crmRequests(c.id, { contact, areaName, practiceArea: summary.practice_area, summary, agent, ref, source });
      try {
        const done = [];
        let live = false;
        for (const req of plan.requests) {
          const r = await deliver(c.id, req);
          live = live || r.live;
          done.push({ label: req.label, method: req.method, url: req.url, body: req.body, reply: r.reply });
        }
        out.push({ connector: c.id, name: c.name, kind: "crm", status: live ? "synced" : "simulated", summary: plan.summary, external_id: plan.ref, requests: done });
      } catch (err) {
        out.push({ connector: c.id, name: c.name, kind: "crm", status: "failed", summary: `Couldn't add the lead to ${c.name}: ${err.message}. The enquiry is still on the intake register.` });
      }
    }
  }
  return out;
}

// Busy times read from a newly connected diary. Real: Microsoft Graph getSchedule or Google
// freeBusy. Demo: a believable week of commitments that weren't in the intake diary, so the
// agent visibly books around them.
export function importBusyTimes(id, window) {
  const c = CONNECTORS[id];
  if (!c || c.kind !== "diary" || !window?.days?.length) return [];
  const d = window.days.map((x) => x.date);
  const rows = [
    ["family", 2, "11:00", "Cardiff Family Court: child arrangements"],
    ["family", 3, "14:00", "Counsel conference"],
    ["employment", 1, "14:00", "ET1 drafting (blocked)"],
    ["conveyancing", 2, "09:30", "Completion: Bridgend purchase"],
    ["conveyancing", 3, "15:30", "Team meeting"],
    ["wills_probate", 1, "11:00", "Probate registry call"],
    ["personal_injury", 1, "09:30", "Swansea County Court: CCMC"],
    ["dispute_resolution", 3, "09:30", "Without-prejudice meeting"],
    ["dispute_resolution", 4, "11:00", "Leave (half day)"],
  ];
  return rows.filter(([, day]) => d[day]).map(([area, day, time, note]) => ({ area, slot_id: `${d[day]}T${time}`, kind: "busy", note, source: id }));
}

export function connectorList() {
  return Object.values(CONNECTORS).map(({ tokenEnv, ...c }) => ({ ...c, live: isLive(c.id) }));
}
