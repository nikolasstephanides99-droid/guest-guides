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

// Text the BUSINESS wrote itself (info, FAQ, hours): medical words that appear there are the business's own wording
// and are allowed in a model reply (e.g. "pregnant women please call us"). Anything else is not.
export function replyIsSensitive(reply, cfg) {
  const kinds = findSensitive(reply);
  if (kinds.some((k) => k !== "medical")) return true;
  if (!kinds.length) return false;
  const t = norm(reply);
  const own = norm([cfg?.info, cfg?.hours_text, ...(cfg?.faq || []).map((f) => `${f.q} ${f.a}`)].join(" "));
  for (const re of MEDICAL) for (const m of t.matchAll(new RegExp(re.source, "g"))) if (!own.includes(m[0].trim())) return true; // every medical word must be the business's own
  return false;
}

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
// Error text for logs: the error name and status/code always; the message only for our own / database / calendar
// errors (they never contain customer text). Provider and WhatsApp messages can echo what the customer wrote, so
// their text is never logged. No stacks. Digits and e-mails are masked, capped.
const INTERNAL = /^(Calendar|Google|UNIQUE|constraint|NOT NULL|D1_|SQLITE|replacement|proposal|Provided value|no such|injected)/i;
export function safeErr(e) {
  const m = String(e?.message ?? (typeof e === "string" ? e : "")).replace(/\s+/g, " ");
  const code = e?.status ?? e?.code;
  const shown = INTERNAL.test(m) ? ": " + m.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]").replace(/\+?\d[\d ()-]{5,}\d/g, "[number]").replace(/["'«»][^"'«»]{12,}["'«»]/g, "[text]").slice(0, 160) : "";
  return `${e?.name || "Error"}${code ? ` (${code})` : ""}${shown}`;
}
export const logErr = (label, e) => console.log(label, safeErr(e));
