# VoithAI bot: εγκατάσταση (δωρεάν, χωρίς κάρτα)

Χρόνος: ~45 λεπτά. Κράτα ένα σημείωμα ανοιχτό για να αντιγράφεις κωδικούς.
Όπου λέει «στείλε στον Claude», γράψ' το στο thread.

## 1. Cloudflare (εκεί τρέχει το bot)
1. Άνοιξε https://dash.cloudflare.com/sign-up → email + κωδικός → επιβεβαίωσε το email.
2. Αριστερά: **Compute (Workers)** → **Workers & Pages** → **Create** → **Import a repository**.
3. **Connect GitHub** → διάλεξε `guest-guides` → **Begin setup**.
4. Project name: `voithai-bot`. Άνοιξε **Advanced settings** → **Path / Root directory**: `bot`. Τα υπόλοιπα όπως είναι → **Deploy**.
5. Περίμενε 1–2 λεπτά. Πάνω δεξιά θα δεις διεύθυνση τύπου `https://voithai-bot.ΧΧΧ.workers.dev`. Άνοιξέ τη: πρέπει να γράφει «VoithAI bot is running.» **Στείλε στον Claude τη διεύθυνση.**
6. Μέσα στο worker: **Settings** → **Variables and Secrets** → **Add** → Type **Secret**. Πρόσθεσε:
   - `ADMIN_KEY` = ένας μεγάλος τυχαίος κωδικός (π.χ. 30 γράμματα/αριθμοί). Είναι ο κωδικός εισόδου στο /admin (βλ. ενότητα 5).
   - `WA_VERIFY_TOKEN` = μια λέξη, π.χ. `voithai2026`.
   Πάτα **Deploy** / **Save** μετά από κάθε προσθήκη.

## 2. Meta / WhatsApp (δοκιμαστικός αριθμός, δωρεάν)
1. https://developers.facebook.com → **Get Started** με τον λογαριασμό σου στο Facebook → επιβεβαίωσε τηλέφωνο.
2. **My Apps** → **Create App** → όνομα `VoithAI` → Use case **Connect with customers through WhatsApp** → δημιούργησε business portfolio όταν σου ζητηθεί → **Create app**.
3. Αριστερά **WhatsApp** → **API Setup**:
   - Στο **To** πρόσθεσε το κινητό σου και βάλε τον κωδικό που θα έρθει. (Μέχρι 5 αριθμοί για δοκιμή.)
   - Αντέγραψε **Phone number ID** → secret `WA_PHONE_ID` στο Cloudflare.
   - Αντέγραψε **Temporary access token** → secret `WA_TOKEN` (λήγει σε 24 ώρες, βλ. βήμα 5).
4. **App settings** → **Basic** → **App secret** → **Show** → secret `WA_APP_SECRET`.
5. Μόνιμο token: https://business.facebook.com/settings → **Users** → **System users** → **Add** (όνομα `voithai`, ρόλος Admin) → **Assign assets**: το app (Full control) και το WhatsApp account (Full control) → **Generate token** → app VoithAI, λήξη **Never**, δικαιώματα `whatsapp_business_messaging` και `whatsapp_business_management` → αντέγραψε → αντικατέστησε το secret `WA_TOKEN`.
6. **WhatsApp** → **Configuration** → **Webhook** → **Edit**:
   - Callback URL: `https://voithai-bot.ΧΧΧ.workers.dev/webhook`
   - Verify token: ό,τι έβαλες στο `WA_VERIFY_TOKEN` → **Verify and save**.
   - Στο **Webhook fields** βρες `messages` → **Subscribe**.
7. Δοκιμή: από το κινητό σου στείλε «Γεια» στον δοκιμαστικό αριθμό. Πρέπει να απαντήσει ο βοηθός.

## 3. Ποιος εγκρίνει τα ραντεβού
**Στείλε στον Claude** το κινητό που θα παίρνει τα αιτήματα (μορφή `3579XXXXXXX`). Το βάζω στο config.
- Παίρνει μήνυμα με κουμπιά **✅ Επιβεβαίωση / ❌ Απόρριψη**.
- Γράφοντας «σελίδα» στο bot παίρνει τη σελίδα ραντεβού (λίστα, επιβεβαίωση, ακύρωση, χωρίς Google).
- Κανόνας της Meta: το bot μπορεί να του στείλει δωρεάν μόνο αν εκείνος έγραψε στο bot τις τελευταίες 24 ώρες. Αλλιώς τα αιτήματα φαίνονται μόνο στη σελίδα. Λύση: να γράφει «σελίδα» κάθε πρωί.
- Οτιδήποτε άλλο γράψει, το bot του απαντά σαν σε πελάτη, για δοκιμή.

## 4. Google Calendar (προαιρετικό)
1. https://console.cloud.google.com → πάνω αριστερά **Select project** → **New project** → `voithai` → **Create**. Δεν χρειάζεται κάρτα.
2. Αναζήτηση πάνω: **Google Calendar API** → **Enable**.
3. Μενού → **IAM & Admin** → **Service Accounts** → **Create service account** → όνομα `voithai-bot` → **Done**.
4. Πάτα πάνω του → **Keys** → **Add key** → **Create new key** → **JSON** → κατεβαίνει αρχείο. Άνοιξέ το με Notepad, αντέγραψε όλο → secret `GOOGLE_SA_JSON` στο Cloudflare.
5. Αντέγραψε το email του service account (τελειώνει σε `iam.gserviceaccount.com`).
6. Στο Google Calendar της επιχείρησης → ⚙ **Settings** → αριστερά το ημερολόγιο → **Share with specific people** → **Add people** → το email του βήματος 5 → **Make changes to events** → **Send**.
7. Στην ίδια σελίδα, **Integrate calendar** → **Calendar ID** → **στείλε το στον Claude**.

Το bot τότε βλέπει τις πιασμένες ώρες του ημερολογίου και γράφει μέσα τα επιβεβαιωμένα ραντεβού.

## 5. Η σελίδα σου (όλες οι συνομιλίες)
`https://voithai-bot.ΧΧΧ.workers.dev/admin` → γράφεις τον ADMIN_KEY στη φόρμα (ΔΕΝ μπαίνει πια σε link· μένεις συνδεδεμένος 8 ώρες). Οι επιχειρήσεις παίρνουν link εισόδου 15 λεπτών όταν γράψουν «σελίδα» στο WhatsApp του bot.
- Βλέπεις κάθε συνομιλία, απαντάς ως άνθρωπος (το bot σωπαίνει 12 ώρες σε αυτόν τον πελάτη).
- **Διόρθωση**: γράφεις ερώτηση + σωστή απάντηση. Το bot την ακολουθεί από το επόμενο μήνυμα.
- Από εκεί παίρνεις και τη σελίδα επιχείρησης για να τη στείλεις στον πελάτη σου.

## 6. Νέος πελάτης
Στείλε στον Claude: όνομα, διεύθυνση, ωράριο, υπηρεσίες με διάρκεια και τιμή, συχνές ερωτήσεις, τι απαγορεύεται να λέει, κινητό έγκρισης. Φτιάχνω νέο αρχείο στο `bot/clients/`.

## Τι ισχύει (χωρίς ωραιοποίηση)
- **Κόστος 0 €**: Cloudflare free, Meta δοκιμαστικός αριθμός, Google Calendar API δωρεάν.
- **Όριο AI**: ~100 μηνύματα πελατών τη μέρα στο δωρεάν πλάνο. Αν ξεπεραστεί, το bot λέει ότι θα απαντήσει άνθρωπος και ειδοποιεί.
- **Υπενθυμίσεις 24 ώρες πριν**: θέλουν εγκεκριμένο πρότυπο μήνυμα της Meta και κάρτα (λίγα λεπτά το μήνυμα). Είναι έτοιμες στον κώδικα, κλειστές (`REMINDERS_ENABLED`).
- **Αληθινοί πελάτες**: ο δοκιμαστικός αριθμός γράφει μόνο σε 5 αριθμούς. Για πελάτες χρειάζεται δικός σου αριθμός (+357 96351119) και το app σε **Live** (θέλει τη σελίδα απορρήτου: `https://nikolasstephanides99-droid.github.io/guest-guides/voithai/privacy/`).
- **GDPR**: στα ραντεβού κρατιούνται μόνο όνομα, τηλέφωνο, υπηρεσία, ώρα (χωρίς λόγο). Οι συνομιλίες σβήνονται αυτόματα στις 30 μέρες (`RETENTION_DAYS`). Το bot λέει από το πρώτο μήνυμα ότι είναι AI.

---
Τεχνικά (για τον Claude): Worker `bot/src/index.js`, D1 δημιουργείται αυτόματα στο deploy, cron ανά ώρα (σβήσιμο + υπενθυμίσεις). `npm test` τρέχει offline σενάρια. Για καλύτερο μοντέλο: `AI_PROVIDER = "anthropic"` στο `wrangler.toml` + secret `ANTHROPIC_API_KEY` (χρεώνεται).
