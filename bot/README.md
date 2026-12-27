# VoithAI bot (Cloudflare Worker + D1 + Workers AI)

Γραμματέας WhatsApp για μικρές επιχειρήσεις. Κώδικας: `src/`. Πελάτες: `clients/*.json`.

## Μεταβλητές / Secrets (μόνο στο Cloudflare, ποτέ στο repo)
| Όνομα | Υποχρεωτικό | Χρήση |
|---|---|---|
| `WA_TOKEN` | ναι | Meta access token (αποστολή μηνυμάτων) |
| `WA_APP_SECRET` | ναι | Επαλήθευση υπογραφής webhook. Χωρίς αυτό ΟΛΑ τα webhook απορρίπτονται (401) |
| `WA_VERIFY_TOKEN` | ναι | Επαλήθευση webhook από το Meta |
| `ADMIN_KEY` | ναι | Κωδικός εισόδου στο `/admin` (φόρμα) |
| `SESSION_SECRET` | προτείνεται | Κλειδί υπογραφής sessions. Αν λείπει χρησιμοποιείται το `ADMIN_KEY` |
| `SIM_KEY` | όχι | Ενεργοποιεί το `/sim` (POST, header `Authorization: Bearer`). Χωρίς αυτό το `/sim` δίνει 404 |
| `GOOGLE_SA_JSON` | όχι | Service account για Google Calendar |
| `ANTHROPIC_API_KEY`, `AI_PROVIDER`, `AI_MODEL` | όχι | Προαιρετικός άλλος πάροχος AI |
| `RETENTION_DAYS` | όχι | Ημέρες διατήρησης δεδομένων (προεπιλογή 30) |
| `REMINDERS_ENABLED` | όχι | `true` μόνο με εγκεκριμένο Meta template |

## Πρόσβαση
- **Επιχείρηση:** γράφει «σελίδα» στο WhatsApp του bot → παίρνει link 15 λεπτών → cookie 8 ωρών (`HttpOnly; Secure; SameSite=Strict`), δεμένο σε ΜΙΑ επιχείρηση.
- **Admin (operator):** `/admin` → φόρμα με `ADMIN_KEY` → cookie 8 ωρών. Βλέπει όλες τις επιχειρήσεις (σκόπιμα).
- Τα παλιά links `?k=` δεν δουλεύουν πια.
- Όρια: 10 προσπάθειες σύνδεσης / 10 λεπτά ανά IP· 15 μηνύματα / 10 λεπτά και 150 / ημέρα ανά αριθμό πελάτη.

## Deploy
Το Cloudflare Git integration κάνει build σε κάθε push στο `main`: **merge στο main = deploy**. Οι νέοι πίνακες D1 (`deliveries`, `rate`) δημιουργούνται αυτόματα (`CREATE TABLE IF NOT EXISTS`), δεν αλλάζουν υπάρχοντα δεδομένα.

## Τεστ
Node 22: `cd bot && npm ci && npm test`. Το CI (`.github/workflows/bot-ci.yml`) τρέχει σε κάθε Pull Request και αποτυγχάνει αν αποτύχει τεστ. Για να μπλοκάρει το merge: GitHub → Settings → Branches → Add rule για `main` → Require status checks → `test`.

## Έλεγχος διπλών κρατήσεων στα υπάρχοντα δεδομένα (μόνο ανάγνωση)
Τρέξτε στο Cloudflare → D1 → Console. Δεν διαγράφει τίποτα:
```sql
SELECT a.id, b.id AS other, a.client, a.start, a.end FROM bookings a JOIN bookings b
 ON a.client=b.client AND a.id<b.id AND a.start<b.end AND a.end>b.start
 WHERE a.status IN ('pending','confirmed') AND b.status IN ('pending','confirmed');
```

## Γνωστοί περιορισμοί
- Ένας πάροχος/καρέκλα ανά επιχείρηση (δύο ραντεβού δεν επικαλύπτονται ποτέ).
- Μηνύματα εκτός 24ώρου από το τελευταίο μήνυμα του πελάτη απορρίπτονται από το Meta (χρειάζονται εγκεκριμένα templates, δεν έχουν στηθεί). Η αποτυχία καταγράφεται και φαίνεται στη σελίδα της επιχείρησης.
- Δεν υπάρχει μεταγραφή φωνητικών: ο πελάτης καλείται να γράψει κείμενο.
- Το link εισόδου (15 λεπτά) μπορεί να ξαναχρησιμοποιηθεί μέσα στο διάστημα αυτό.
- Δεν ανιχνεύονται Εβραϊκά στο bot. Οι πελάτες ορίζονται ακόμα σε JSON στο repo.
- Ο στόχος webhook του Meta δεν έχει επαληθευτεί ότι δείχνει σε αυτό το Worker.

## Rollback
Revert του merge commit στο `main` (νέο deploy), ή Cloudflare → Workers → voithai-bot → Deployments → προηγούμενη έκδοση → Rollback. Οι πίνακες που προστέθηκαν είναι αθροιστικοί, ο παλιός κώδικας τους αγνοεί.
