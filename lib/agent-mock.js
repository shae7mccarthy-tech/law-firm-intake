// Demo mode stand-in for Claude in the agent loop. It follows fixed rules instead of
// reasoning, but it returns the same tool_use blocks a real model would, so the loop,
// tools and guardrails are exercised exactly as in live mode. It's also the baseline
// for `npm run eval:agent:mock`.

import { enabledAreas } from "./settings.js";

export function createMockModel({ summary, enquiry, settings }) {
  let n = 0;
  const use = (name, input) => ({ content: [{ type: "tool_use", id: `mock_${++n}`, name, input }], stop_reason: "tool_use" });

  return async ({ messages }) => {
    const last = messages[messages.length - 1];
    const lastResult = Array.isArray(last.content) ? JSON.parse(last.content[0].content) : null;
    const done = new Set(messages.filter((m) => m.role === "assistant").flatMap((m) => m.content.map((b) => b.name)));
    const urgent = summary.urgency === "urgent";
    const inScope = enabledAreas(settings).some((a) => a.key === summary.practice_area);

    if (!done.has("check_conflicts")) return use("check_conflicts", { names: summary.other_parties });
    if (lastResult?.status === "possible_conflict") return use("escalate_to_human", { reason: "Possible conflict of interest." });
    if (summary.urgency === "emergency" && !done.has("escalate_to_human")) return use("escalate_to_human", { reason: "Someone may be in danger." });
    if (done.has("escalate_to_human")) {
      if (!done.has("send_client_message")) return use("send_client_message", { template: urgent || summary.urgency === "emergency" ? "acknowledgement_priority" : "acknowledgement_standard" });
      if (summary.urgency === "emergency" && !done.has("alert_fee_earner")) return use("alert_fee_earner", { reason: "Possible risk to someone's safety." });
      if (!done.has("create_matter")) return use("create_matter", { status: "escalated", note: "Escalated to practice manager." });
      return use("finish", { staff_summary: "Escalated to a person; client acknowledged." });
    }

    if (!inScope) {
      if (!done.has("send_client_message")) {
        const police = /police station|arrested|gorsaf heddlu|arestio|arestiwyd/i.test(enquiry);
        return use("send_client_message", { template: "out_of_scope_referral", referral_type: police ? "criminal_police_station" : "general" });
      }
      if (!done.has("create_matter")) return use("create_matter", { status: "referred_elsewhere", note: "Outside our practice areas; referral sent." });
      return use("finish", { staff_summary: "Out of scope: referral sent and recorded." });
    }

    // Live deployment with no conflict list imported: never book; a person checks conflicts.
    const noList = messages.some((m) => m.role === "user" && Array.isArray(m.content) && m.content.some((c) => /"status":"no_conflict_list"/.test(c.content)));
    if (noList) {
      if (urgent && !done.has("alert_fee_earner")) return use("alert_fee_earner", { reason: "Marked urgent at triage, so a solicitor should see it today." });
      if (!done.has("send_client_message")) return use("send_client_message", { template: urgent ? "acknowledgement_priority" : "acknowledgement_standard" });
      if (!done.has("create_matter")) return use("create_matter", { status: "awaiting_callback", note: "Conflict list not loaded: check conflicts by hand before booking." });
      return use("finish", { staff_summary: "No conflict list loaded, so nothing was booked. Client acknowledged; check conflicts and call back." });
    }

    if (urgent && !done.has("alert_fee_earner")) return use("alert_fee_earner", { reason: summary.risk_flags.find((f) => !/demo mode/i.test(f)) || "Marked urgent at triage, so a solicitor should see it today." });
    if (!done.has("get_available_slots")) return use("get_available_slots", {});
    const diaryFull = messages.some((m) => m.role === "user" && Array.isArray(m.content) && m.content.some((c) => /"slots":\[\]/.test(c.content)));
    if (diaryFull) {
      if (!done.has("send_client_message")) return use("send_client_message", { template: urgent ? "acknowledgement_priority" : "acknowledgement_standard" });
      if (!done.has("create_matter")) return use("create_matter", { status: "awaiting_callback", note: "No free slots in the window: needs a call back." });
      return use("finish", { staff_summary: "Diary full, so the client was acknowledged and the fee earner will call back." });
    }
    if (!done.has("book_consultation")) return use("book_consultation", { slot_id: lastResult?.slots?.[0]?.slot_id || "" });
    if (!done.has("send_client_message")) return use("send_client_message", { template: "booking_confirmation" });
    if (!done.has("create_matter")) return use("create_matter", { status: "consultation_booked", note: "Booked by demo agent." });
    return use("finish", { staff_summary: "Conflict check clear, consultation booked, client confirmed." });
  };
}
