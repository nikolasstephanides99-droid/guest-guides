// Used by onCustomer AFTER the privacy / rate-limit / human checks and BEFORE any AI call: deterministic detection of "what are my appointments / what is the status?"
// questions in EL/EN/RU/greeklish. If wired, such a message would be answered from the database (verifiedStatus) with
// NO AI call: cheaper and with no free-text model claim. It is intentionally narrow: anything not clearly a status
// question returns false and keeps the existing flow (see docs/AI-RELIABILITY.md).
const norm = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/ς/g, "σ").replace(/ё/g, "е").replace(/\s+/g, " ").trim();

const STATUS = [
  // Greek
  /^(τι|ποια|ποιο|ποιες|ποιοσ) (ραντεβου|κρατηση|κρατησεισ|ραντεβου μου)( εχω| εχει| ειναι)?( μου)?( κλεισμενο| κλεισμενα)?[;?]*$/,
  /^(εχω|εχει) (κλεισμενο )?(ραντεβου|κρατηση)[;?]*$/,
  /^(ποτε|τι ωρα|τι μερα) (ειναι|εχω) (το )?(ραντεβου|κρατηση)( μου)?[;?]*$/,
  /^(ελεγχοσ|κατασταση|επιβεβαιωση) (του )?(ραντεβου|κρατησησ)( μου)?[;?]*$/,
  /^(ειναι )?(επιβεβαιωμενο|κλεισμενο) (το )?(ραντεβου|κρατηση)( μου)?[;?]*$/,
  // English
  /^(what|which) (appointments?|bookings?)( do)?( i have| have i got| are booked| do i have booked)?[?]*$/,
  /^(do i have|have i got|is there) (an? |any )?(appointments?|bookings?)( booked| scheduled)?[?]*$/,
  /^when (is|was) (my )?(next )?(appointment|booking|visit)[?]*$/,
  /^(is )?my (appointment|booking) (confirmed|booked|set)[?]*$/,
  /^(status|check) (of )?(my )?(appointment|booking)[?]*$/,
  /^(my )?(appointments?|bookings?)[?]*$/,
  // Russian
  /^(какие|какая|какой) (у меня )?(записи|запись|бронь|брони)( есть)?[?]*$/,
  /^когда (моя|у меня) (запись|бронь|приемa?|прием)[?]*$/,
  /^(у меня )?есть (запись|бронь)[?]*$/,
  /^моя запись подтверждена[?]*$/,
  /^(статус|проверить) (моей )?(записи|брони)[?]*$/,
  // greeklish
  /^(ti|poio|poia) (rantevou|kratisi) (exo|echo)( mou)?[;?]*$/,
  /^(exo|echo) (kleismeno )?(rantevou|kratisi)[;?]*$/,
  /^(pote|ti ora) (einai|exo) (to )?(rantevou|kratisi)( mou)?[;?]*$/,
  /^(einai )?(epivevaiomeno|epibebaiomeno) (to )?(rantevou)( mou)?[;?]*$/,
];
export const isStatusQuestion = (text) => {
  const t = norm(text);
  if (!t || t.length > 60) return false; // only short, clean questions: anything longer goes to the normal flow
  return STATUS.some((re) => re.test(t));
};
