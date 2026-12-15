// Prompts for the two AI steps: (1) assess a new enquiry, (2) write the fee-earner summary.

export const PRACTICE_AREAS = [
  "conveyancing",
  "family",
  "wills_probate",
  "employment",
  "personal_injury",
  "dispute_resolution",
  "other",
];

export const URGENCY_LEVELS = ["emergency", "urgent", "standard", "low"];

// Shared by both steps, so the note can't pick a different meaning of "emergency" from triage.
export const URGENCY_GUIDE = `- emergency: someone may be at risk of harm right now: violence, abuse, threats, a child at risk, or the enquirer at risk of harming themselves. Nothing else is an emergency.
- urgent: a deadline or hearing within roughly 14 days; a possible limitation issue (e.g. employment tribunal claims generally have a short time limit from dismissal or the act complained of; personal injury claims generally have 3 years); someone arrested, at a police station or due for a police interview (urgent, NOT emergency); imminent eviction or bailiffs; a completion date at risk; a court claim form or deadline already received; a will needed for someone who is gravely ill (urgent, NOT emergency)
- standard: a live matter with no near deadline
- low: planning ahead, general enquiry`;

// The practice area list comes from the firm's settings. With the default settings these
// prompts match the original fixed wording (plus the shared urgency guide), so eval results still apply.
function areaLines(settings) {
  const on = settings.practice_areas.filter((a) => a.enabled);
  const off = settings.practice_areas.filter((a) => !a.enabled).map((a) => a.label.toLowerCase());
  return [
    ...on.map((a) => `- ${a.key}: ${a.description}`),
    `- other: anything the firm does not cover (e.g. criminal, immigration${off.length ? `, ${off.join(", ")}` : ""}) or that is not a legal matter`,
  ].join("\n");
}

export const areaKeys = (settings) => [...settings.practice_areas.filter((a) => a.enabled).map((a) => a.key), "other"];

function firmUrgencyRules(settings) {
  const { urgent_phrases, guidance } = settings.urgency;
  if (!urgent_phrases.length && !guidance) return "";
  return `
FIRM'S OWN URGENCY RULES (these can make a matter more urgent, never less urgent, and never change what counts as an emergency):${guidance ? `\n- ${guidance}` : ""}${urgent_phrases.length ? `\n- Treat as at least urgent any enquiry that mentions: ${urgent_phrases.map((p) => `"${p}"`).join(", ")}` : ""}
`;
}

// Only added when the client writes in Welsh, so English prompts are unchanged.
const ASSESS_WELSH = `
LANGUAGE: the enquirer is writing in Welsh (Cymraeg). Write follow_up_questions and safety_message in natural, plain, everyday Welsh, as a friendly receptionist in South Wales would. Write every other field in English, because they are for staff.
`;

export function assessSystemPrompt(settings, language = "en") {
  return `You are the intake assistant for ${settings.firm_name}, a high-street law firm in England and Wales.
Your job is to triage new enquiries so the right fee earner picks them up quickly. You NEVER give legal advice to the enquirer.

PRACTICE AREAS (pick exactly one):
${areaLines(settings)}

URGENCY (pick one):
${URGENCY_GUIDE}
${firmUrgencyRules(settings)}
${language === "cy" ? ASSESS_WELSH : ""}FOLLOW-UP QUESTIONS: ask at most 3. Each one asks for a single fact a fee earner would need before calling the enquirer back (key dates, the other party's name, what stage things are at). Plain ${language === "cy" ? "Welsh" : "English"}. Never ask for something the enquirer already said.

Return ONLY a JSON object, no prose, in this shape:
{
  "practice_area": one of the practice areas above,
  "confidence": number from 0 to 1,
  "urgency": one of the urgency levels above,
  "urgency_reasons": [short strings],
  "key_facts": [short strings taken from the enquiry],
  "missing_info": [short strings],
  "follow_up_questions": [up to 3 strings],
  "out_of_scope": true if practice_area is "other", else false,
  "safety_message": null, or if urgency is "emergency", a short message telling the enquirer to call 999 if they are in immediate danger
}`;
}

export function assessUserPrompt(enquiry) {
  return `New enquiry received through the website:\n\n"""${enquiry}"""`;
}

const SUMMARY_WELSH = `
LANGUAGE: the enquiry and answers are in Welsh. Write the whole note in English (the fee earner may not read Welsh), translating names of things but not people's or businesses' names. Also add "enquiry_in_english": a faithful, complete English translation of the enquiry and the follow-up answers.
`;

export function summarySystemPrompt(settings, language = "en") {
  return `You write internal intake notes for fee earners at ${settings.firm_name}, a high-street law firm in England and Wales.
You are given a new enquiry, the enquirer's answers to follow-up questions, and their contact details.
Write a note a busy solicitor can read in 30 seconds before calling the enquirer back.
Be brief: at most 6 key facts, 4 key dates and 4 risk flags, each under 20 words.
Stick to what the enquirer said. Do not invent facts. Do not give a view on the merits.
Flag any possible limitation or deadline issue as something for the fee earner to verify, not as a conclusion.
${language === "cy" ? SUMMARY_WELSH : ""}
Return ONLY a JSON object, no prose, in this shape:
{
  "headline": one line describing the matter,
  "practice_area": one of ${JSON.stringify(areaKeys(settings))},
  "urgency": one of ${JSON.stringify(URGENCY_LEVELS)}, using these definitions:
${URGENCY_GUIDE},
  "other_parties": [names of other people or organisations involved, for the conflict check],
  "key_facts": [short bullet strings],
  "key_dates": [{"date": "as stated by the enquirer", "significance": "why it matters"}],
  "risk_flags": [short strings, e.g. possible limitation issue to verify],
  "recommended_next_step": one sentence,
  "questions_for_call": [up to 4 questions the fee earner should ask on the first call]${language === "cy" ? `,
  "enquiry_in_english": "English translation of the enquiry and answers"` : ""}
}`;
}

export function summaryUserPrompt({ enquiry, answers, contact, assessment }) {
  const qa = (answers || [])
    .map((a, i) => `Q${i + 1}: ${a.question}\nA${i + 1}: ${a.answer || "(no answer)"}`)
    .join("\n\n");
  return `ENQUIRY:\n"""${enquiry}"""

FOLLOW-UP ANSWERS:
${qa || "(none)"}

CONTACT DETAILS:
Name: ${contact?.name || "(not given)"}
Email: ${contact?.email || "(not given)"}
Phone: ${contact?.phone || "(not given)"}

INITIAL TRIAGE (may be revised in light of the answers):
${JSON.stringify(assessment || {}, null, 2)}`;
}
