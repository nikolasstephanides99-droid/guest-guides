// Prototype check (not part of the bot): precision / recall of the status-question detector on a small labelled corpus.
import assert from "node:assert/strict";
import { isStatusQuestion } from "../proto/status-intent.js";
const yes = ["Τι ραντεβού έχω;", "τι ραντεβου εχω", "Έχω ραντεβού;", "Πότε είναι το ραντεβού μου;", "Είναι επιβεβαιωμένο το ραντεβού μου;", "What appointments do I have?", "Do I have an appointment?", "When is my appointment?", "Is my booking confirmed?", "my appointments", "Какие у меня записи?", "Когда моя запись?", "Есть запись?", "Моя запись подтверждена?", "ti rantevou exo?", "pote einai to rantevou mou", "exo rantevou;"];
const no = ["Θέλω ραντεβού αύριο", "Θέλω να ακυρώσω το ραντεβού μου", "Μπορώ να αλλάξω το ραντεβού;", "Τι ώρα ανοίγετε;", "Ποια είναι η τιμή;", "I want an appointment tomorrow", "Cancel my appointment", "Can I move my appointment to Friday?", "What time do you open?", "Хочу записаться", "Отмените запись", "Сколько стоит чистка?", "thelo rantevou", "Έχω πόνο και θέλω ραντεβού", "Do I have an appointment? Cancel it please", "Έχω ραντεβού αύριο, μπορώ να έρθω νωρίτερα;"];
const missed = yes.filter((t) => !isStatusQuestion(t)), fp = no.filter(isStatusQuestion);
assert.deepEqual(fp, [], "false positives"); assert.deepEqual(missed, [], "missed");
console.log(`status-intent prototype: ${yes.length}/${yes.length} detected, ${no.length}/${no.length} rejected`);
