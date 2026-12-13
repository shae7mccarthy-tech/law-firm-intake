import { callClaude } from "./claude.js";
import { mockAssess, mockSummarise } from "./mock.js";
import {
  PRACTICE_AREAS,
  URGENCY_LEVELS,
  assessSystemPrompt,
  assessUserPrompt,
  summarySystemPrompt,
  summaryUserPrompt,
} from "./prompts.js";

const firmName = () => process.env.FIRM_NAME || "Harbour & Co Solicitors";

export const isDemoMode = () => !process.env.ANTHROPIC_API_KEY;

export async function assessEnquiry(enquiry, { forceMock = false } = {}) {
  const raw =
    forceMock || isDemoMode()
      ? mockAssess(enquiry)
      : await callClaude({
          system: assessSystemPrompt(firmName()),
          user: assessUserPrompt(enquiry),
          maxTokens: 2000,
        });
  return normaliseAssessment(raw);
}

export async function summariseEnquiry(input, { forceMock = false } = {}) {
  if (forceMock || isDemoMode()) return normaliseSummary(mockSummarise(input));
  try {
    const raw = await callClaude({
      system: summarySystemPrompt(firmName()),
      user: summaryUserPrompt(input),
      maxTokens: 4000,
    });
    return normaliseSummary(raw);
  } catch (err) {
    // Never lose an enquiry because the AI step failed: fall back to a basic note
    // built from the triage, and flag it so a human reads the original.
    console.error("Summary failed, using fallback:", err.message);
    const fallback = mockSummarise(input);
    fallback.risk_flags = ["AI note unavailable: read the original enquiry in full"];
    return normaliseSummary(fallback);
  }
}

// Never trust model output blindly: coerce it into the shape the app expects.
const arr = (v) => (Array.isArray(v) ? v.filter(Boolean) : []);
const pick = (v, allowed, fallback) => (allowed.includes(v) ? v : fallback);

function normaliseAssessment(a = {}) {
  const practice_area = pick(a.practice_area, PRACTICE_AREAS, "other");
  const urgency = pick(a.urgency, URGENCY_LEVELS, "standard");
  return {
    practice_area,
    confidence: Math.max(0, Math.min(1, Number(a.confidence) || 0)),
    urgency,
    urgency_reasons: arr(a.urgency_reasons).map(String),
    key_facts: arr(a.key_facts).map(String),
    missing_info: arr(a.missing_info).map(String),
    follow_up_questions: arr(a.follow_up_questions).map(String).slice(0, 3),
    out_of_scope: practice_area === "other",
    safety_message:
      urgency === "emergency"
        ? a.safety_message || "If you or anyone else is in immediate danger, please call 999 now."
        : null,
  };
}

export function normaliseSummary(s = {}) {
  return {
    headline: String(s.headline || "New enquiry"),
    practice_area: pick(s.practice_area, PRACTICE_AREAS, "other"),
    urgency: pick(s.urgency, URGENCY_LEVELS, "standard"),
    other_parties: arr(s.other_parties).map(String),
    key_facts: arr(s.key_facts).map(String),
    key_dates: arr(s.key_dates).map((d) => ({
      date: String(d?.date || ""),
      significance: String(d?.significance || ""),
    })),
    risk_flags: arr(s.risk_flags).map(String),
    recommended_next_step: String(s.recommended_next_step || ""),
    questions_for_call: arr(s.questions_for_call).map(String).slice(0, 4),
  };
}
