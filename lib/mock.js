import { CY_KEYWORDS, CY_URGENT, CY_EMERGENCY, CY_FOLLOW_UPS, CY_SAFETY_MESSAGE } from "./language.js";

// Demo mode: a crude keyword-based stand-in used when no API key is set.
// It lets you click through the UI without spending API credit. It is NOT the product.
// It also acts as a baseline: `npm run eval:mock` vs `npm run eval` shows what the model adds.

const KEYWORDS = {
  conveyancing: ["buying a house", "buy a house", "buying our", "selling our", "flat", "mortgage", "completion", "exchange", "conveyanc", "first home", "remortgage"],
  family: ["divorce", "custody", "child arrangements", "separat", "husband", "wife", "my ex", "the kids", "children"],
  wills_probate: ["will", "probate", "passed away", "died", "estate", "executor", "inheritance", "power of attorney"],
  employment: ["dismiss", "sacked", "fired", "employer", "redundan", "tribunal", "grievance", "discriminat", "settlement agreement", "my job"],
  personal_injury: ["accident", "injur", "crash", "slipped", "tripped", "whiplash", "broke my", "neck pain"],
  dispute_resolution: ["landlord", "tenant", "deposit", "owed", "invoice", "debt", "contract", "builder", "county court", "claim form", "evict", "bailiff"],
};

const URGENT = ["tomorrow", "this week", "friday", "hearing", "deadline", "court date", "completion", "arrested", "police station", "evict", "bailiff", "dismissed", "sacked", "14 days", "claim form", "years and"];
const EMERGENCY = ["violent", "in danger", "scared for my safety", "threatened to kill", "hurt me"];

const FOLLOW_UPS = {
  conveyancing: ["Are you buying, selling, or both?", "What is the property price and where is it?", "Do you have a target date for exchange or completion?"],
  family: ["Are you married, in a civil partnership, or neither?", "Are there children involved, and how old are they?", "Has anything already been agreed or started in court?"],
  wills_probate: ["Who is the will for (you, or someone else)?", "If someone has died, when did they die and was there a will?", "Roughly what does the estate include (e.g. a house, savings)?"],
  employment: ["When did the key event happen (e.g. your dismissal date)?", "How long have you worked for this employer?", "What is the employer's name?"],
  personal_injury: ["When did the accident happen?", "What injuries did you have and did you see a doctor?", "Who do you think was at fault (name of person or business)?"],
  dispute_resolution: ["Who is the other party (person or business name)?", "How much money is involved?", "Have you received or sent any court papers, and if so when?"],
  other: ["Can you tell us a little more about what you need help with?"],
};

const hits = (text, words) => words.filter((w) => text.includes(w)).length;

// settings: the firm's settings. Areas it has switched off are never picked; its own areas
// are matched on the keywords it gave them.
// language: "cy" asks the enquirer its questions in Welsh (Welsh keywords are always matched).
export function mockAssess(enquiry, settings, language = "en") {
  const text = enquiry.toLowerCase();
  let best = "other";
  let bestScore = 0;
  const keywords = settings
    ? Object.fromEntries(settings.practice_areas.filter((a) => a.enabled).map((a) => [a.key, [...(KEYWORDS[a.key] || []), ...(CY_KEYWORDS[a.key] || []), ...a.keywords]]))
    : Object.fromEntries(Object.entries(KEYWORDS).map(([k, w]) => [k, [...w, ...(CY_KEYWORDS[k] || [])]]));
  for (const [area, words] of Object.entries(keywords)) {
    const score = hits(text, words);
    if (score > bestScore) {
      best = area;
      bestScore = score;
    }
  }
  const emergency = hits(text, [...EMERGENCY, ...CY_EMERGENCY]) > 0;
  const urgent = hits(text, [...URGENT, ...CY_URGENT]) > 0;
  const welsh = language === "cy";
  const urgency = emergency ? "emergency" : urgent ? "urgent" : "standard";

  return {
    practice_area: best,
    confidence: bestScore === 0 ? 0.2 : Math.min(0.5 + bestScore * 0.1, 0.8),
    urgency,
    urgency_reasons: urgency === "standard" ? [] : ["Keyword match (demo mode)"],
    key_facts: [enquiry.slice(0, 140) + (enquiry.length > 140 ? "…" : "")],
    missing_info: ["Demo mode: run with an API key for a real assessment"],
    follow_up_questions: (welsh ? CY_FOLLOW_UPS : FOLLOW_UPS)[best] || (welsh ? CY_FOLLOW_UPS : FOLLOW_UPS).other,
    out_of_scope: best === "other",
    safety_message: emergency
      ? (welsh ? CY_SAFETY_MESSAGE : "If you or anyone else is in immediate danger, please call 999 now.")
      : null,
  };
}

export function mockSummarise({ enquiry, answers, contact, assessment }) {
  return {
    headline: `New ${assessment?.practice_area || "general"} enquiry from ${contact?.name || "website visitor"}`,
    practice_area: assessment?.practice_area || "other",
    urgency: assessment?.urgency || "standard",
    other_parties: [],
    key_facts: [
      enquiry.slice(0, 200) + (enquiry.length > 200 ? "…" : ""),
      ...(answers || []).filter((a) => a.answer).map((a) => `${a.question} ${a.answer}`),
    ],
    key_dates: [],
    risk_flags: ["Demo mode: summary not generated by AI"],
    enquiry_in_english: "(Demo mode: no translation without the AI. Read the original below.)",
    recommended_next_step: "Call the enquirer back to take full instructions.",
    questions_for_call: [],
  };
}
