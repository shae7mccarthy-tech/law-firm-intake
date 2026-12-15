import { callClaude } from "./claude.js";
import { mockAssess, mockSummarise } from "./mock.js";
import { cleanSettings, applyUrgencyRules } from "./settings.js";
import { resolveLanguage, CY_SAFETY_MESSAGE, WELSH_STAFF_NOTE } from "./language.js";
import {
  URGENCY_LEVELS,
  areaKeys,
  assessSystemPrompt,
  assessUserPrompt,
  summarySystemPrompt,
  summaryUserPrompt,
} from "./prompts.js";

// settings: the firm's settings (see lib/settings.js). Optional: without them the defaults
// apply, so the evals and anything else that doesn't pass settings behave as before.
const firmSettings = (settings) => cleanSettings(settings).settings;

export const isDemoMode = () => !process.env.ANTHROPIC_API_KEY;

// Triage runs on the small, cheap model first (lib/claude.js STEP_MODELS). Its answer is
// re-checked on the bigger model when getting it wrong would cost the most, or when the small
// model says it's unsure:
//   - it is less than TRIAGE_CHECK_BELOW confident (default 0.8),
//   - it would turn the client away ("other": the firm doesn't cover it),
//   - it thinks someone may be in danger ("emergency"),
//   - the enquiry is in Welsh (the follow-up questions must be good Welsh),
//   - its answer didn't parse.
// Set TRIAGE_CHECK=off to never re-check, or MODEL_TRIAGE=claude-sonnet-5-5 to skip the small model.
const CHECK_BELOW = () => Number(process.env.TRIAGE_CHECK_BELOW) || 0.8;
export function needsCheck(raw, settings, lang = "en") {
  if (!raw || typeof raw !== "object") return "no answer";
  if (!areaKeys(settings).includes(raw.practice_area)) return "unknown practice area";
  if (raw.practice_area === "other") return "would refer the client elsewhere";
  if (raw.urgency === "emergency") return "possible emergency";
  if (lang === "cy") return "Welsh enquiry";
  if (!(Number(raw.confidence) >= CHECK_BELOW())) return "low confidence";
  return null;
}

// language: "cy" if the enquirer picked Cymraeg; otherwise it's worked out from what they wrote.
export async function assessEnquiry(enquiry, { forceMock = false, settings, language } = {}) {
  const s = firmSettings(settings);
  const lang = resolveLanguage(language, enquiry);
  const finish = (raw) => applyUrgencyRules(s, normaliseAssessment(raw, s, lang), enquiry);
  if (forceMock || isDemoMode()) return finish(mockAssess(enquiry, s, lang));
  const ask = (step) =>
    callClaude({ system: assessSystemPrompt(s, lang), user: assessUserPrompt(enquiry), maxTokens: 2000, step });
  let raw = null;
  let checked = null;
  try {
    raw = await ask("triage").catch((err) => {
      console.error("Triage on the small model failed, trying the bigger one:", err.message);
      return null;
    });
    checked = process.env.TRIAGE_CHECK === "off" && raw ? null : needsCheck(raw, s, lang);
    if (checked) raw = await ask("triage_check");
  } catch (err) {
    // No AI available (out of budget, API down): use the rule-based triage so the enquiry
    // still goes through, and flag it so a person reads the original.
    console.error("Triage failed, using rule-based fallback:", err.message);
    return { ...finish(mockAssess(enquiry, s, lang)), missing_info: [], ai_unavailable: true };
  }
  // The firm's urgency phrases are also checked in code, so they hold even if the model misses one.
  const a = finish(raw);
  return checked ? { ...a, rechecked: checked } : a;
}

// The note is always in English. For a Welsh enquiry, code (not the model) adds the client's
// own words verbatim, so the fee earner can check the translation against the original.
export async function summariseEnquiry(input, { forceMock = false, settings, language } = {}) {
  const s = firmSettings(settings);
  const text = [input.enquiry, ...(input.answers || []).map((a) => a.answer)].join(" ");
  const lang = input.assessment?.language === "cy" ? "cy" : resolveLanguage(language, text);
  const finish = (raw) => applyUrgencyRules(s, withLanguage(normaliseSummary(raw, s), lang, input), text);
  if (forceMock || isDemoMode()) return finish(mockSummarise(input));
  try {
    const raw = await callClaude({
      system: summarySystemPrompt(s, lang),
      user: summaryUserPrompt(input),
      maxTokens: 4000,
      step: "note",
    });
    return finish(raw);
  } catch (err) {
    // Never lose an enquiry because the AI step failed: fall back to a basic note
    // built from the triage, and flag it so a human reads the original.
    console.error("Summary failed, using fallback:", err.message);
    const fallback = mockSummarise(input);
    fallback.risk_flags = ["AI note unavailable: read the original enquiry in full"];
    return finish(fallback);
  }
}

// Never trust model output blindly: coerce it into the shape the app expects.
const arr = (v) => (Array.isArray(v) ? v.filter(Boolean) : []);
const pick = (v, allowed, fallback) => (allowed.includes(v) ? v : fallback);

// A practice area the firm has switched off (or never had) becomes "other", so it's referred.
function normaliseAssessment(a = {}, settings = firmSettings(), language = "en") {
  const practice_area = pick(a.practice_area, areaKeys(settings), "other");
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
        ? a.safety_message || (language === "cy" ? CY_SAFETY_MESSAGE : "If you or anyone else is in immediate danger, please call 999 now.")
        : null,
    language,
  };
}

// Adds the client's language to the note. Welsh notes get the original words, quoted exactly.
function withLanguage(note, language, { enquiry, answers }) {
  if (language !== "cy") return { ...note, client_language: "en" };
  return {
    ...note,
    client_language: "cy",
    language_note: WELSH_STAFF_NOTE,
    original_enquiry: String(enquiry || ""),
    original_answers: (answers || []).filter((a) => a.answer).map((a) => ({ question: String(a.question || ""), answer: String(a.answer) })),
  };
}

export function normaliseSummary(s = {}, settings = firmSettings()) {
  const welsh = s.client_language === "cy";
  return {
    headline: String(s.headline || "New enquiry"),
    practice_area: pick(s.practice_area, areaKeys(settings), "other"),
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
    client_language: welsh ? "cy" : "en",
    ...(s.enquiry_in_english ? { enquiry_in_english: String(s.enquiry_in_english) } : {}),
    ...(welsh ? {
      language_note: String(s.language_note || WELSH_STAFF_NOTE),
      original_enquiry: String(s.original_enquiry || ""),
      original_answers: arr(s.original_answers).map((a) => ({ question: String(a?.question || ""), answer: String(a?.answer || "") })),
    } : {}),
  };
}
