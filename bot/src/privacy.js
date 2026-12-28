// P0-03 data minimisation. Deterministic, offline checks for sensitive content in WhatsApp text (Greek, English,
// Russian, Greeklish). NO cloud classifier is used. This is a keyword/pattern filter: it reduces what is stored and
// sent onward, it does NOT guarantee that every sensitive message is recognised (see README, "Redaction limitations").

export const REDACTED = "[sensitive message removed]";
export const TOO_LONG = "[long message not stored]";

// lower-case, accents/diacritics removed (also Cyrillic й/ё), final sigma folded, zero-width characters dropped
export const norm = (s) =>
  String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f\u200b-\u200f\u2060\ufeff]/g, "").toLowerCase().replace(/ς/g, "σ");

// ---- medical: conditions, diagnoses, symptoms, medicines, history ----
const MEDICAL = [
  // Greek
  /διαγνωσ|διαβητ|υπερταση|υποταση|πιεση αιματοσ|καρδια[κ ]|καρδιολογ|καρκιν|χημειοθεραπ|ακτινοθεραπ|επιληψ|ασθμα|αλλεργ|εγκυ|κυηση|θηλασμ|ιατρικο ιστορικο|ιστορικο υγειασ|αιματολογικ|εξετασεισ αιματοσ|ηπατιτ|ειντζ|ψυχιατρ|καταθλιψ|αντικαταθλιπτικ|αγχοσ|ασθενει|νοσημα|νοσο[σς ]|συμπτωμα|φαρμακ|αντιβιωτικ|αντιπηκτικ|ινσουλιν|ασπιριν|παυσιπον|χαπι|δισκι[οα]|συνταγη|χειρουργ|εγχειρισ|πονο|πονα|πονε|πρηξιμο|πρηστηκ|πρηζεται|οιδημα|αιμορραγ|αιμα[τ ]|πυρετ|λοιμωξ|μολυνσ|αποστημα|καταγμα|τραυμα|ναυτια|ζαλαδ|μουδιασμ/,
  // English
  /diagnos|diabet|hypertens|blood pressure|heart (disease|condition|problem|attack)|cancer|chemo|radiotherap|epilep|asthma|allerg|pregnan|breastfeed|medical (history|condition|record|issue|problem)|health (issue|problem|condition|history)|blood test|hepatitis|\bhiv\b|\baids\b|psychiat|depress|bipolar|schizo|anxiety|\bmedic(ation|ine)|antibiotic|anticoag|blood thinner|insulin|aspirin|ibuprofen|paracetamol|painkiller|prescri|\bmg\b|\bpills?\b|surgery|operation|\bpain|\bache|toothache|swell|swollen|bleed|fever|infect|abscess|fractur|injur|\bnumb\b|numbness|nausea|dizz|symptom|disease|illness|\bsick\b/,
  // Russian
  /диагноз|диабет|давлени|гипертон|(^|[^а-я])рак($|[^а-я])|онколог|химиотерап|эпилепс|астм|аллерги|беременн|кормлю грудью|история болезни|анализ[аыов]* крови|гепатит|(^|[^а-я])вич($|[^а-я])|психиатр|депресс|тревожн|лекарств|таблетк|антибиотик|антикоагул|инсулин|аспирин|ибупрофен|парацетамол|обезбол|рецепт|операци|боль|болит|болею|болезн|заболеван|больн|опухол|отек|кровотеч|кровь|температур|лихорад|инфекц|гнойн|абсцесс|перелом|травм|тошнот|головокруж|онемени|симптом/,
  // Greeklish (Latin letters)
  /diagnosi|diavit|ipertasi|ypertasi|karkin|chemio|xhmio|alergi|egkim|egkyos|farmak|antiviotik|antibiotik|insulin|aspirin|xapi|xapia|syntagi|sintagi|istoriko ugeias|ponos|ponaei|ponao|ponaw|ponane|pono\b|prisimo|prixtike|prizete|oidima|aimorag|pireto|loimoxi|molinsi|apostima|asthen|nosima|simptom|chirourg|xeirourg|egxeirisi|iatriko istoriko/,
];

// ---- identity numbers ----
const ID_LABEL = /(ταυτοτητ|διαβατηρ|passport|identity|id card|id number|id no|αμκα|amka|αφμ|afm|ssn|social security|tax ?id|vat ?(no|number)|паспорт|удостоверен|инн\b|снилс|arc number|αδτ\b|φορολογικ)[^0-9a-zа-я]{0,25}[a-zα-ωа-я]{0,2}[ -]?\d{4,}/;
const ID_GREEK = /(^|[^a-zα-ωа-я0-9])[a-zα-ωа-я]{1,2}[ -]?\d{6,7}($|[^a-zα-ωа-я0-9])/; // e.g. "ΑΚ 123456"
const ID_ELEVEN = /(^|[^0-9])(\d{11})($|[^0-9])/; // AMKA = DDMMYY + 5 digits (only when the date part is a real date; phones are not)

// ---- payment details ----
const PAY_WORDS = /(cvv|cvc|security code|card (number|no)|expiry|expiration|exp date|pin code|iban|swift|σεκυριτι κοδ|κωδικοσ ασφαλειασ|αριθμοσ καρτασ|ημερομηνια λη[ξγ]ησ|номер карты|срок действия|код безопасности)[^0-9a-z]{0,25}[a-z0-9]{3,}/;
const IBAN = /(^|[^a-z0-9])[a-z]{2}\d{2}(?: ?[a-z0-9]{4}){3,7}(?: ?[a-z0-9]{1,4})?($|[^a-z0-9])/;
const CARD_GROUPS = /(^|[^0-9])\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{1,7}($|[^0-9])/;

const luhn = (digits) => {
  let sum = 0, alt = false;
  for (let i = digits.length - 1; i >= 0; i--) { let n = +digits[i]; if (alt) { n *= 2; if (n > 9) n -= 9; } sum += n; alt = !alt; }
  return sum % 10 === 0;
};
const cardNumber = (t) => (t.match(/\d[\d -]{11,22}\d/g) || []).some((run) => { const d = run.replace(/[ -]/g, ""); return d.length >= 13 && d.length <= 19 && luhn(d); });
const amka = (t) => { for (const m of t.matchAll(/(^|[^0-9])(\d{11})(?=$|[^0-9])/g)) { const dd = +m[2].slice(0, 2), mm = +m[2].slice(2, 4); if (dd >= 1 && dd <= 31 && mm >= 1 && mm <= 12) return true; } return false; };

// Returns the list of categories found ([] = nothing recognised). Never returns the content itself.
export function findSensitive(text) {
  const t = norm(text), out = [];
  if (MEDICAL.some((re) => re.test(t))) out.push("medical");
  if (ID_LABEL.test(t) || ID_GREEK.test(t) || amka(t)) out.push("id");
  if (PAY_WORDS.test(t) || IBAN.test(t) || CARD_GROUPS.test(t) || cardNumber(t)) out.push("payment");
  return out;
}
export const isSensitive = (text) => findSensitive(text).length > 0;

// A model reply is sensitive if it contains ANY recognised medical / ID / payment detail. There is no exemption for words
// that also appear in the business's info/FAQ (that would let a personalised claim through). The only exception is an
// approved FAQ/info answer repeated VERBATIM (the whole reply equals one approved text), which is fixed, non-personal wording.
export function replyIsSensitive(reply, cfg) {
  if (!findSensitive(reply).length) return false;
  const t = norm(reply).replace(/\s+/g, " ").trim();
  const approved = [...(cfg?.faq || []).map((f) => f.a), cfg?.hours_text].filter(Boolean).map((a) => norm(a).replace(/\s+/g, " ").trim());
  return !approved.includes(t);
}

// Deterministic emergency signals (a short list, EL/EN/RU/greeklish). Best effort, like everything here.
const EMERGENCY = [
  /δυσκολι[αε]? (στην )?αναπνο|δεν μπορω να αναπνε|πνιγομαι|ασφυξ|πρηζεται (το )?προσωπο|πρηξιμο (στο )?(προσωπο|λαιμο)|πρηζεται ο λαιμοσ|βαρια αιμορραγ|πολυ αιμα|αιμορραγι[αε] (δεν )?σταματ|ψηλο πυρετο|υψηλο πυρετο|πονο στο στηθοσ|λιποθυμ|χασα τισ αισθησεισ|αναισθητ/,
  /heavy bleeding|bleeding (a lot|heavily|badly|won'?t stop|will not stop)|can'?t breathe|cannot breathe|difficulty breathing|trouble breathing|short of breath|choking|swollen (face|throat|neck)|(face|throat|neck) (is )?swell|high fever|chest pain|unconscious|fainted|passed out|anaphyla/,
  /сильн\S* кровотеч|сильно кровит|кровь не останавлива|кровотечение не|не могу дышать|трудно дышать|затрудн\S* дыхани|задыха|отек\S* (лица|горла|шеи)|опухло (лицо|горло)|высок\S* температур|боль в груди|потерял\S* сознани|без сознани/,
  /dyskolia anapnoi|den mporo na anapneo|pnigomai|prizetai to prosopo|prizetai o laimos|pola aima|aimorragia den stamataei|varia aimorragia|ipsilos pireto|psilo pireto|ponos sto stithos|lipothimi|exasa tis aisthisis/,
];
export const isEmergency = (text) => { const t = norm(text); return EMERGENCY.some((re) => re.test(t)); };

// What may be sent to the AI from stored history: sensitive messages are replaced, numbers / e-mails / links are masked,
// length is capped. (Old stored messages were never checked before P0-03.)
export function minimize(text, max = 300) {
  const raw = String(text ?? "");
  if (raw === REDACTED || raw === TOO_LONG || isSensitive(raw)) return "[removed]";
  return raw
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]")
    .replace(/https?:\/\/\S+/gi, "[link]")
    .replace(/\+?\d[\d ()-]{5,}\d/g, "[number]")
    .replace(/\s+/g, " ").trim().slice(0, max);
}

// Masks personal numbers / e-mails / links without dropping the sentence (owner-written corrections).
export const maskPersonal = (text, max = 600) => String(text ?? "").replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]").replace(/https?:\/\/\S+/gi, "[link]").replace(/\+?\d[\d ()-]{5,}\d/g, "[number]").slice(0, max);

// ---- logs ----
// Error text for logs: NEVER the message (provider, database, calendar and WhatsApp errors can echo what the customer
// wrote, and no prefix is trustworthy). Only the error class name and a short technical status/code, both checked
// against a strict character set, so no free text can pass through.
const ERR_NAMES = new Set(["Error", "TypeError", "RangeError", "SyntaxError", "ReferenceError", "AbortError", "TimeoutError"]);
const ERR_CODES = new Set(["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "ABORT_ERR", "SQLITE_BUSY", "SQLITE_CONSTRAINT", "SQLITE_ERROR", "D1_ERROR"]);
export function safeErr(e) {
  const name = ERR_NAMES.has(e?.name) ? e.name : "Error";
  const c = e?.status ?? e?.code;
  // only an HTTP-style status (100-599) or a code from the allowlist: provider fields can hold anything
  const code = Number.isInteger(c) && c >= 100 && c <= 599 ? c : typeof c === "string" && ERR_CODES.has(c) ? c : null;
  return code === null ? name : `${name} (${code})`;
}
export const logErr = (label, e) => console.log(label, safeErr(e));

// A provider error code is only ever a small integer (Meta: e.g. 131047). Anything else (strings, objects, long numbers:
// a provider field can hold anything, even secrets) becomes "error" BEFORE it is logged or stored.
export const safeCode = (c) => {
  const n = typeof c === "number" ? c : typeof c === "string" && /^\d{1,6}$/.test(c) ? Number(c) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 999999 ? n : null;
};
// Stored delivery error text: only fixed words or a small integer.
export const safeDeliveryError = (e) => {
  if (e === null || e === undefined || e === "") return null;
  const s = String(e);
  return s === "window_closed_24h" || s === "network" || s === "error" || s === "failed" || /^\d{1,6}$/.test(s) ? s : "error";
};
