// Welsh-language enquiries.
//
// An enquirer who writes in Welsh, or picks Cymraeg on the form, gets the whole client side in
// Welsh: the follow-up questions, the 999 safety message, the thank-you message and every email.
// Emails go out in Welsh first with the English underneath, as is usual in Wales, so nothing is
// lost if a phrase reads oddly. Staff always work in English: the fee-earner note, alerts and
// escalations are in English, with the client's original words quoted alongside a translation.
//
// The Welsh wording here was written without a native speaker. Have a fluent Welsh speaker
// check it before any firm uses it with real clients.

import { FIRM } from "./firm.js";
import { checkLine, checkTemplate } from "./settings.js";

export const LANGUAGES = ["en", "cy"];

// ---------- detection ----------
// Common Welsh words that are not also English words. A few hits in a short message is a
// strong sign; mutated forms (fy ngŵr, fy nhŷ) are included because people write them.
const WELSH_WORDS = new Set(`
yn mae fy ac yr wedi ddim dw dwi rydw rwy rwyf roedd oedd oeddwn eisiau isio gyda efo ond eu nhw ein
sydd bod beth sut pam diolch plis plîs os gallwch helpu angen mynd gael cael wnaeth gwnaeth ddydd dydd
cyfreithiwr cyfreithwyr gwaith ngwaith swydd nhŷ tŷ prynu gwerthu ysgariad ysgaru plant ewyllys
farw marw heddlu gorsaf mab merch gŵr ngŵr gwraig ngwraig damwain diswyddo diswyddwyd cyflogwr
landlord blaendal dyled anfoneb llys hawlio wythnos diwethaf yfory heddiw nawr rŵan hefyd iawn
fawr mwy llawer ar hyn hynny hwn hon y'n i'r o'r a'r yw ydy ydw ydi oes nid na nad
fe'i mewn perygl ofn bygwth arestio arestiwyd cartref morgais fflat mam dad tad nain taid
`.trim().split(/\s+/));
// Words that are Welsh but also English, so they don't count on their own.
const SHARED = new Set(["a", "i", "am", "hi", "fe", "chi", "ei", "y", "o", "at", "to", "un", "dan", "pan", "man"]);

export function welshScore(text) {
  const words = String(text || "").toLowerCase().replace(/[’`]/g, "'").match(/[a-zâêîôûŵŷäëïöüẁẃ']+/g) || [];
  if (!words.length) return { words: 0, hits: 0 };
  const hits = words.filter((w) => !SHARED.has(w) && WELSH_WORDS.has(w)).length;
  const accents = (String(text).match(/[ŵŷâêîôû]/gi) || []).length;
  return { words: words.length, hits: hits + Math.min(accents, 3) };
}

export function looksWelsh(text) {
  const s = welshScore(text);
  if (!s.words) return false;
  // At least three Welsh words, and at least one in six words Welsh.
  return s.hits >= 3 && s.hits / s.words >= 1 / 6;
}

// The client's language: Welsh if they picked Cymraeg or wrote in Welsh, otherwise English.
export function resolveLanguage(requested, ...texts) {
  if (requested === "cy") return "cy";
  return looksWelsh(texts.filter(Boolean).join(" ")) ? "cy" : "en";
}

// ---------- Welsh wording ----------
// Tenet's standard Welsh wording. A firm's folder can replace any of it (see welshWording).
const STANDARD_CY_AREA_LABELS = {
  conveyancing: "Trawsgludo",
  family: "Cyfraith Teulu",
  wills_probate: "Ewyllysiau a Phrofiant",
  employment: "Cyflogaeth",
  personal_injury: "Anafiadau Personol",
  dispute_resolution: "Datrys Anghydfodau",
};

const STANDARD_CY_DOCUMENTS = {
  "mortgage in principle": "cytundeb morgais mewn egwyddor",
  "photo ID": "prawf adnabod gyda llun",
  "proof of address": "prawf o'ch cyfeiriad",
  "memorandum of sale from the estate agent": "memorandwm gwerthu gan yr asiant tai",
  "marriage or civil partnership certificate": "tystysgrif priodas neu bartneriaeth sifil",
  "any court papers": "unrhyw bapurau llys",
  "details of the family home and mortgage": "manylion cartref y teulu a'r morgais",
  "a copy of the will": "copi o'r ewyllys",
  "the death certificate": "y dystysgrif marwolaeth",
  "a list of known assets and debts": "rhestr o'r asedau a'r dyledion sy'n hysbys",
  "contract of employment": "contract cyflogaeth",
  "dismissal letter or email": "llythyr neu e-bost diswyddo",
  "last three months' payslips": "slipiau cyflog y tri mis diwethaf",
  "the grievance and any replies": "y gŵyn ac unrhyw atebion",
  "details and photos of the accident": "manylion a lluniau o'r ddamwain",
  "GP or hospital notes": "nodiadau meddyg teulu neu ysbyty",
  "receipts for any losses": "derbynebau am unrhyw golledion",
  "the claim form and all court papers": "y ffurflen hawlio a holl bapurau'r llys",
  "the contract or order": "y contract neu'r archeb",
  "invoices and correspondence with the other side": "anfonebau a gohebiaeth gyda'r parti arall",
};

const STANDARD_CY_TEMPLATES = {
  acknowledgement_standard: {
    subject: "Rydym wedi cael eich ymholiad",
    body: "Annwyl {first_name},\n\nDiolch am gysylltu â {firm_name}. Rydym wedi cael eich ymholiad a bydd aelod o'n tîm yn cysylltu â chi, fel arfer o fewn un diwrnod gwaith.",
  },
  acknowledgement_priority: {
    subject: "Eich ymholiad: byddwn yn cysylltu â chi cyn bo hir",
    body: "Annwyl {first_name},\n\nDiolch am gysylltu â {firm_name}. Rydym wedi nodi bod eich ymholiad yn flaenoriaeth a bydd rhywun yn cysylltu â chi cyn gynted â phosibl, heddiw os gallwn ni.",
  },
  booking_confirmation: {
    subject: "Eich ymgynghoriad: {booking_time}",
    body: "Annwyl {first_name},\n\nDiolch am gysylltu â {firm_name}. Mae eich ymgynghoriad cyntaf dros y ffôn gyda'n tîm {area} wedi'i drefnu ar gyfer {booking_time} (cyfeirnod {booking_ref}). Byddwn yn eich ffonio ar y rhif a roesoch i ni. Os nad yw'r amser hwnnw'n gyfleus, atebwch yr e-bost hwn.",
  },
  request_documents: {
    subject: "Cyn eich ymgynghoriad",
    body: "Annwyl {first_name},\n\nEr mwyn i ni wneud y gorau o'ch ymgynghoriad, byddai'n ddefnyddiol cael y canlynol wrth law os oes gennych chi nhw:\n{documents}\n\nPeidiwch â phoeni os na allwch chi ddod o hyd i bopeth.",
  },
  out_of_scope_referral: {
    subject: "Eich ymholiad",
    body: "Annwyl {first_name},\n\nDiolch am gysylltu â {firm_name}. Yn anffodus, nid yw hwn yn faes cyfraith rydym yn ymdrin ag ef, felly ni allwn helpu y tro hwn. Gall gwasanaeth Find a Solicitor Cymdeithas y Gyfraith (solicitors.lawsociety.org.uk) eich helpu i ddod o hyd i gwmni sy'n gallu helpu.",
  },
};

// A firm's own Welsh wording, from its folder (firms/<firm-id>/welsh.json and emails/cy/).
// Every piece goes through the same checks as the English wording; anything that fails keeps
// Tenet's standard Welsh. The footer, police station line and 999 message below stay fixed.
export function welshWording(raw) {
  const warnings = [];
  const pick = (std, given, file, max) => {
    const out = { ...std };
    for (const [k, v] of Object.entries(given && typeof given === "object" ? given : {})) {
      const { value, problem } = checkLine(v, max);
      if (problem) warnings.push(`welsh.json ${file} "${k}": ${problem}. Skipped.`);
      else out[k] = value;
    }
    return out;
  };
  const area_labels = pick(STANDARD_CY_AREA_LABELS, raw?.area_labels, "area_labels", 40);
  const documents = pick(STANDARD_CY_DOCUMENTS, raw?.documents, "documents", 80);
  const templates = JSON.parse(JSON.stringify(STANDARD_CY_TEMPLATES));
  for (const [k, t] of Object.entries(raw?.templates || {})) {
    if (!templates[k]) continue;
    const { value, problem } = checkTemplate(k, t);
    if (problem) warnings.push(`emails/cy/${k.replace(/_/g, "-")}.txt: ${problem}. Using the standard Welsh.`);
    else templates[k] = value;
  }
  return { area_labels, documents, templates, warnings };
}
const FIRM_WELSH = welshWording(FIRM.welsh);
export const CY_AREA_LABELS = FIRM_WELSH.area_labels;
export const CY_DOCUMENTS = FIRM_WELSH.documents;
export const CY_TEMPLATES = FIRM_WELSH.templates;
export const firmWelshWarnings = FIRM_WELSH.warnings;

export const CY_FOOTER = "Nid yw'r neges hon yn gyngor cyfreithiol, ac nid ydym wedi cytuno eto i weithredu ar eich rhan.";
export const CY_POLICE_STATION_LINE = "Os oes rhywun yn cael ei gadw mewn gorsaf heddlu, mae ganddo hawl i gyngor cyfreithiol am ddim gan y cyfreithiwr ar ddyletswydd. Gall ofyn i'r swyddog yn y ddalfa am hyn ar unrhyw adeg.";
export const CY_SIGN_OFF = "Cofion caredig,";
export const CY_SAFETY_MESSAGE = "Os ydych chi neu unrhyw un arall mewn perygl uniongyrchol, ffoniwch 999 nawr.";
export const ENGLISH_DIVIDER = "--- English ---";

const CY_DAYS = ["Dydd Sul", "Dydd Llun", "Dydd Mawrth", "Dydd Mercher", "Dydd Iau", "Dydd Gwener", "Dydd Sadwrn"];
const CY_MONTHS = ["Ionawr", "Chwefror", "Mawrth", "Ebrill", "Mai", "Mehefin", "Gorffennaf", "Awst", "Medi", "Hydref", "Tachwedd", "Rhagfyr"];

// "2026-12-16T09:30" -> "Dydd Mercher 16 Rhagfyr, 09:30"
export function slotLabelCy(slotId) {
  const [date, time] = String(slotId || "").split("T");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return "";
  const d = new Date(`${date}T12:00:00Z`);
  return `${CY_DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${CY_MONTHS[d.getUTCMonth()]}, ${time}`;
}

// Fill a Welsh template the same way as the English one: one pass, so client-typed text
// can't smuggle in another placeholder. Footer and police station line added in code.
export function renderWelshTemplate(key, values, { policeStation = false, firmName = "" } = {}) {
  const tpl = CY_TEMPLATES[key];
  const fill = (text) => text.replace(/\{([a-z_]+)\}/g, (_, p) => (values[p] ?? ""));
  const police = key === "out_of_scope_referral" && policeStation ? `\n\n${CY_POLICE_STATION_LINE}` : "";
  return { subject: fill(tpl.subject), text: `${fill(tpl.body)}${police}\n\n${CY_SIGN_OFF}\n${firmName}\n\n${CY_FOOTER}` };
}

// Welsh first, English underneath, one email.
export function bilingual(cy, en) {
  return { subject: `${cy.subject} / ${en.subject}`, text: `${cy.text}\n\n${ENGLISH_DIVIDER}\n\n${en.text}` };
}

// Follow-up questions for demo mode (no API key), by practice area.
export const CY_FOLLOW_UPS = {
  conveyancing: ["Ydych chi'n prynu, yn gwerthu, neu'r ddau?", "Beth yw pris yr eiddo a ble mae e?", "Oes gennych chi ddyddiad targed ar gyfer cyfnewid neu gwblhau?"],
  family: ["Ydych chi'n briod, mewn partneriaeth sifil, neu'r naill na'r llall?", "Oes plant yn rhan o hyn, a faint yw eu hoed?", "Oes unrhyw beth wedi'i gytuno neu wedi dechrau yn y llys yn barod?"],
  wills_probate: ["I bwy mae'r ewyllys (chi, neu rywun arall)?", "Os oes rhywun wedi marw, pryd bu farw ac a oedd ewyllys?", "Yn fras, beth sydd yn yr ystad (e.e. tŷ, cynilion)?"],
  employment: ["Pryd ddigwyddodd y prif beth (e.e. dyddiad eich diswyddo)?", "Ers faint ydych chi wedi gweithio i'r cyflogwr hwn?", "Beth yw enw'r cyflogwr?"],
  personal_injury: ["Pryd ddigwyddodd y ddamwain?", "Pa anafiadau gawsoch chi, ac a welsoch chi feddyg?", "Pwy ydych chi'n meddwl oedd ar fai (enw'r person neu'r busnes)?"],
  dispute_resolution: ["Pwy yw'r parti arall (enw'r person neu'r busnes)?", "Faint o arian sydd dan sylw?", "Ydych chi wedi cael neu anfon unrhyw bapurau llys, ac os felly pryd?"],
  other: ["Allwch chi ddweud ychydig mwy wrthym am beth sydd angen help arnoch chi?"],
};

// Welsh keywords for the demo-mode matcher (lib/mock.js).
export const CY_KEYWORDS = {
  conveyancing: ["prynu tŷ", "prynu ein", "gwerthu ein", "fflat", "morgais", "cwblhau", "cyfnewid", "cartref cyntaf"],
  family: ["ysgariad", "ysgaru", "gwahanu", "fy ngŵr", "fy ngwraig", "fy nghyn", "y plant"],
  wills_probate: ["ewyllys", "profiant", "wedi marw", "bu farw", "ystad", "ysgutor", "atwrneiaeth"],
  employment: ["diswyddo", "diswyddwyd", "cyflogwr", "fy swydd", "tribiwnlys", "colli fy swydd", "dileu swydd"],
  personal_injury: ["damwain", "anaf", "wedi brifo", "torri fy", "gwrthdrawiad"],
  dispute_resolution: ["landlord", "blaendal", "dyled", "anfoneb", "ffurflen hawlio", "adeiladwr", "troi allan", "beilïaid"],
};
export const CY_URGENT = ["yfory", "yr wythnos hon", "wythnos yma", "dydd gwener", "gwrandawiad", "dyddiad cau", "arestio", "arestiwyd", "gorsaf heddlu", "troi allan", "beilïaid", "diswyddo", "diswyddwyd", "ffurflen hawlio"];
export const CY_EMERGENCY = ["treisgar", "mewn perygl", "ofn am fy niogelwch", "bygwth fy lladd", "fy mrifo", "wedi fy nharo"];

// What staff see about the client's language.
export const WELSH_STAFF_NOTE = "Client wrote in Welsh. Emails to them go out in Welsh and English. Offer a Welsh-speaking fee earner if the firm has one.";
