// Consultation diary. This is a DEMO adapter: slots are generated and bookings are held
// in memory, so they reset when the server restarts. A real deployment would swap these
// two functions for Google Calendar or Cal.com calls; the agent code wouldn't change.

const SLOT_TIMES = ["09:30", "11:00", "14:00", "15:30"];
const booked = new Map(); // slot id -> booking

const pad = (n) => String(n).padStart(2, "0");

// Working days starting tomorrow, as YYYY-MM-DD dates in UK time.
function workingDays(count, from = new Date()) {
  const days = [];
  const d = new Date(from.toLocaleString("en-US", { timeZone: "Europe/London" }));
  while (days.length < count) {
    d.setDate(d.getDate() + 1);
    const dow = d.getDay();
    if (dow !== 0 && dow !== 6) days.push(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
  }
  return days;
}

export function slotLabel(id) {
  const [date, time] = id.split("T");
  const d = new Date(`${date}T12:00:00Z`);
  const day = d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  return `${day}, ${time}`;
}

// Urgent matters only see the next two working days, so the agent can't book them late.
export function getAvailableSlots(practiceArea, urgency) {
  const days = workingDays(urgency === "urgent" ? 2 : 5);
  const slots = [];
  for (const date of days) {
    for (const time of SLOT_TIMES) {
      const id = `${date}T${time}`;
      if (!booked.has(`${practiceArea}:${id}`)) slots.push({ slot_id: id, label: slotLabel(id) });
    }
  }
  return slots.slice(0, 4);
}

export function bookSlot(practiceArea, slotId, client) {
  const key = `${practiceArea}:${slotId}`;
  if (booked.has(key)) return { ok: false, error: "That slot has just been taken. Get the available slots again." };
  const valid = getAvailableSlots(practiceArea, "standard").concat(getAvailableSlots(practiceArea, "urgent"));
  if (!valid.some((s) => s.slot_id === slotId)) return { ok: false, error: "Unknown slot_id. Use one returned by get_available_slots." };
  const booking = { booking_id: `BK-${Date.now().toString(36).toUpperCase()}`, slot_id: slotId, label: slotLabel(slotId), client };
  booked.set(key, booking);
  return { ok: true, booking };
}
