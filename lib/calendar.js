// The consultation diary.
//
// For the demo, each visitor has their own simulated firm: the diary lives in their browser
// and is sent with each enquiry, so nobody shares a diary and nothing resets at random.
// A diary is just a list of entries: { area, slot_id, kind: "booking" | "busy" }.
// A real deployment would swap these functions for Google Calendar or Cal.com calls; the
// agent and its tools wouldn't change.

export const SLOT_TIMES = ["09:30", "11:00", "14:00", "15:30"];

// England & Wales bank holidays (source: gov.uk/bank-holidays.json). No consultations on these.
export const BANK_HOLIDAYS = new Set([
  "2026-12-25", "2026-12-28",
  "2027-01-01", "2027-03-26", "2027-03-29", "2027-05-03", "2027-05-31", "2027-08-30", "2027-12-27", "2027-12-28",
]);

const pad = (n) => String(n).padStart(2, "0");
const STANDARD_DAYS = 5;
const URGENT_DAYS = 2;

// Working days starting tomorrow (UK time), skipping weekends and bank holidays.
export function workingDays(count, from = new Date()) {
  const days = [];
  const d = new Date(from.toLocaleString("en-US", { timeZone: "Europe/London" }));
  while (days.length < count) {
    d.setDate(d.getDate() + 1);
    const dow = d.getDay();
    const iso = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    if (dow !== 0 && dow !== 6 && !BANK_HOLIDAYS.has(iso)) days.push(iso);
  }
  return days;
}

export function dayLabel(date) {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

export function slotLabel(id) {
  const [date, time] = id.split("T");
  return `${dayLabel(date)}, ${time}`;
}

// Clean up a diary sent from the browser: keep only well-formed entries, cap the size.
export function cleanDiary(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, 500)
    .filter((e) => e && typeof e.area === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(e.slot_id)))
    .map((e) => ({ area: e.area, slot_id: String(e.slot_id), kind: e.kind === "busy" ? "busy" : "booking" }));
}

function freeSlots(diary, area, urgency) {
  const taken = new Set(diary.filter((e) => e.area === area).map((e) => e.slot_id));
  const days = workingDays(urgency === "urgent" ? URGENT_DAYS : STANDARD_DAYS);
  const slots = [];
  for (const date of days) {
    for (const time of SLOT_TIMES) {
      const id = `${date}T${time}`;
      if (!taken.has(id)) slots.push({ slot_id: id, label: slotLabel(id) });
    }
  }
  return slots;
}

// Urgent matters only see the next two working days, so the agent can't book them late.
export function getAvailableSlots(diary, area, urgency) {
  return freeSlots(diary, area, urgency).slice(0, 6);
}

export function bookSlot(diary, area, urgency, slotId, client) {
  if (diary.some((e) => e.area === area && e.slot_id === slotId)) {
    return { ok: false, error: "That slot is already taken. Get the available slots again." };
  }
  if (!freeSlots(diary, area, urgency).some((s) => s.slot_id === slotId)) {
    return { ok: false, error: urgency === "urgent"
      ? "That slot isn't free within the next two working days. Use one returned by get_available_slots."
      : "Unknown slot. Use one returned by get_available_slots." };
  }
  const booking = { booking_id: `BK-${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 4).toUpperCase()}`, area, slot_id: slotId, label: slotLabel(slotId), client };
  diary.push({ area, slot_id: slotId, kind: "booking" });
  return { ok: true, booking };
}

// What the firm view needs to draw the diary.
export function diaryWindow() {
  return { days: workingDays(STANDARD_DAYS).map((d) => ({ date: d, label: dayLabel(d) })), times: SLOT_TIMES };
}
