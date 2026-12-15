// VoithAI shared renderer. Each page sets window.PAGE = {el:{...},en:{...},ru:{...}}; keys missing there fall back to COMMON.
const WA="35796351119";
const I={
 calendar:'<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
 calx:'<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18M14 14l-4 4M10 14l4 4"/>',
 bell:'<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
 globe:'<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',
 moon:'<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z"/>',
 phoneoff:'<path d="M10.7 13.3a16 16 0 0 0 3.4 2.6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.5 2.7.6a2 2 0 0 1 1.7 2v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.4 19.4 0 0 1-3.3-2.6M5.2 13.4A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8"/><path d="M22 2 2 22"/>',
 chat:'<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
 help:'<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01"/>',
 alert:'<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01"/>',
 handoff:'<circle cx="9" cy="7" r="4"/><path d="M3 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2M16 11l2 2 4-4"/>',
 repeat:'<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14M7 22l-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
 list:'<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
 clock:'<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
 sparkles:'<path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2z"/><path d="M19 3v4M17 5h4"/>',
 tooth:'<path d="M7 3C4.5 3 3 5 3 7.5c0 3 1.5 4.5 2 7 .5 3 1 6.5 2.5 6.5S9.5 17 10 15c.4-1.5 1-2 2-2s1.6.5 2 2c.5 2 1 6 2.5 6s1.5-3.5 2-6.5c.5-2.5 2-4 2-7C21 5 19.5 3 17 3c-2 0-3 1-5 1S9 3 7 3z"/>',
 physio:'<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
 check:'<path d="M20 6 9 17l-5-5"/>',
 shield:'<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
 zap:'<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>',
 arrow:'<path d="M5 12h14M13 6l6 6-6 6"/>',
 send:'<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>',
 euro:'<path d="M4 10h12M4 14h9M19 6a7.7 7.7 0 0 0-5.2-2A7.9 7.9 0 0 0 6 12c0 4.4 3.5 8 7.8 8 2 0 3.8-.8 5.2-2"/>',
 star:'<path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z"/>'
};
const ico=(n,c)=>'<svg class="i'+(c?' '+c:'')+'" viewBox="0 0 24 24" aria-hidden="true">'+(I[n]||I.chat)+'</svg>';
const WAICON='<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.2-.4.7-1.4.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.9 11.9 0 0 0 4.6 4c1.7.7 2.4.8 3.2.7.5-.1 1.5-.6 1.8-1.2.2-.6.2-1.1.1-1.2l-.4-.3z"/></svg>';
const COMMON={
 el:{chipA:"Νέο ραντεβού",chipAs:"Πέμπτη 18:30 · επιβεβαιώθηκε",chipB:"Μπήκε στο Google Calendar",chipBs:"αυτόματα, σε δευτερόλεπτα",chipC:"Απάντησε στις 23:47",chipCs:"ενώ εσείς κοιμόσασταν",profE:"Επαγγέλματα",profL:"Κάθε επάγγελμα έχει δικές του ερωτήσεις. Ο βοηθός ρυθμίζεται με τις δικές σας υπηρεσίες, τιμές και κανόνες.",probL:"Κάθε μήνυμα χωρίς απάντηση είναι πελάτης που πάει αλλού.",featL:"Ένας βοηθός που ξέρει την επιχείρησή σας και δουλεύει όσο εσείς είστε απασχολημένοι.",home:"Αρχική",fDent:"Οδοντιατρεία",fPhys:"Φυσιοθεραπευτήρια",fAes:"Αισθητική & laser",cta:"Μιλήστε μαζί μας στο WhatsApp",navHow:"Πώς δουλεύει",navPrice:"Τιμή",navFaq:"Ερωτήσεις",online:"online",typeMsg:"Μήνυμα",
  pill:"Για επιχειρήσεις στην Κύπρο · ΕΛ / EN / RU / HE",
  reassure:["Σύνδεση σε 24 ώρες","14 μέρες δωρεάν δοκιμή","Γραπτή σύμβαση GDPR"],
  stats:[["24/7","απαντά, και αργίες"],["4","γλώσσες: ΕΛ, EN, RU, HE"],["24 ώρες","μέχρι να λειτουργεί"],["14 μέρες","δωρεάν δοκιμή"]],
  probE:"Το πρόβλημα",featE:"Η λύση",howE:"Διαδικασία",cmpE:"Σύγκριση",priceE:"Τιμή",faqE:"Ερωτήσεις",
  howT:"Από το πρώτο μήνυμα μέχρι να δουλεύει: 4 βήματα",
  steps:[["Μας γράφετε","Ένα μήνυμα στο WhatsApp. Σε 15 λεπτά καταλαβαίνουμε τι χρειάζεστε."],["Μας δίνετε τα στοιχεία","Ωράριο, υπηρεσίες, τιμές, συχνές ερωτήσεις. Τίποτα τεχνικό."],["Το στήνουμε εμείς","Στο WhatsApp της επιχείρησής σας, μέσα σε 24 ώρες. Viber, SMS και τηλέφωνο: σύντομα."],["Το δοκιμάζετε 14 μέρες","Συνεχίζετε μόνο αν σας φέρνει ραντεβού."]],
  cmpT:"Δεν αντικαθιστά τη γραμματέα σας. Την καλύπτει.",cmpL:"Όταν είναι στο τηλέφωνο, σε διάλειμμα ή εκτός ωραρίου, ο βοηθός απαντά για εκείνη.",
  cmp:[["","Επιπλέον υπάλληλος","VoithAI"],["Κόστος","€1.000+ τον μήνα","Μικρό μηνιαίο πάγιο"],["Διαθεσιμότητα","~40 ώρες την εβδομάδα","24 ώρες, 7 μέρες"],["Γλώσσες","Συνήθως 1–2","Ελληνικά, Αγγλικά, Ρωσικά, Εβραϊκά"],["Χρόνος απάντησης","Όταν προλάβει","Σε δευτερόλεπτα"],["Άδειες, ασθένειες","Ναι","Ποτέ"]],
  cmpNote:"Ό,τι δεν ξέρει ή είναι επείγον, ο βοηθός το περνά σε άνθρωπο. Δεν μαντεύει ποτέ.",
  priceT:"Μία απλή τιμή. Χωρίς ψιλά γράμματα.",priceH:"Όλα όσα χρειάζεσαι",setup:"εφάπαξ στήσιμο",monthly:"/ μήνα",trialB:"Πρώτες 14 μέρες δωρεάν. Αν δεν σας φέρει ραντεβού, δεν πληρώνετε τίποτα.",
  inclT:"Τι περιλαμβάνεται",
  incl:["Στήσιμο στο WhatsApp της επιχείρησής σας","Ρύθμιση με τις δικές σας υπηρεσίες και τιμές","Αυτόματα ραντεβού (υπενθυμίσεις: σύντομα)","Ειδοποίηση σε εσάς για επείγοντα","Αλλαγές σε τιμές και ωράριο όποτε θες","Υποστήριξη απευθείας στο WhatsApp"],
  faqT:"Συχνές ερωτήσεις",finalT:"Θέλετε να το δείτε με τα στοιχεία της επιχείρησής σας;",finalP:"Στείλτε ένα μήνυμα. Σας στήνουμε δοκιμαστική εκδοχή και τη δοκιμάζετε πριν αποφασίσετε.",
  fPriv:"Πολιτική απορρήτου",fDpa:"Σύμβαση GDPR (DPA)",gdprE:"GDPR & απόρρητο",gdprT:"Τα δεδομένα των πελατών σας μένουν δικά σας.",gdprL:"Εσείς είστε ο υπεύθυνος επεξεργασίας, η VoithAI ο εκτελών. Όλα γραπτά, πριν ξεκινήσει η δοκιμή.",gdpr:[["Γραπτή σύμβαση GDPR από την 1η μέρα", "Υπογράφουμε σύμβαση επεξεργασίας δεδομένων (DPA, άρθρο 28) πριν ξεκινήσει η δοκιμή.", "shield"], ["Μόνο τα απαραίτητα", "Όνομα, τηλέφωνο, ώρα και σύντομος λόγος ραντεβού. Ποτέ ιατρικό ιστορικό.", "list"], ["Διαγραφή σε 30–90 μέρες", "Οι συνομιλίες σβήνονται αυτόματα. Το ραντεβού μένει μόνο στο δικό σας ημερολόγιο.", "clock"], ["Λέει ότι είναι AI", "Σε κάθε συνομιλία και κλήση συστήνεται ως ψηφιακός βοηθός (EU AI Act) και περνά σε άνθρωπο όταν ζητηθεί.", "sparkles"]],gdprLink:"Διαβάστε την πολιτική απορρήτου και το πρότυπο σύμβασης",
  foot:"VoithAI · AI βοηθοί για επιχειρήσεις στην Κύπρο",waMsg:"Γεια σας, ενδιαφέρομαι για τον AI βοηθό VoithAI",more:"Δες περισσότερα",soon:"Σύντομα"},
 en:{chipA:"New booking",chipAs:"Thursday 18:30 · confirmed",chipB:"Added to Google Calendar",chipBs:"automatically, in seconds",chipC:"Replied at 23:47",chipCs:"while you were asleep",profE:"Professions",profL:"Every profession has its own questions. The assistant is set up with your services, prices and rules.",probL:"Every unanswered message is a customer going elsewhere.",featL:"An assistant that knows your business and works while you are busy.",home:"Home",fDent:"Dental clinics",fPhys:"Physiotherapy",fAes:"Aesthetics & laser",cta:"Message us on WhatsApp",navHow:"How it works",navPrice:"Pricing",navFaq:"FAQ",online:"online",typeMsg:"Message",
  pill:"For businesses in Cyprus · GR / EN / RU / HE",
  reassure:["Live in 24 hours","14-day free trial","Written GDPR agreement"],
  stats:[["24/7","answers, holidays too"],["4","languages: GR, EN, RU, HE"],["24 hours","until it's live"],["14 days","free trial"]],
  probE:"The problem",featE:"The solution",howE:"Process",cmpE:"Comparison",priceE:"Pricing",faqE:"FAQ",
  howT:"From first message to live: 4 steps",
  steps:[["You message us","One WhatsApp message. In 15 minutes we understand what you need."],["You send the details","Hours, services, prices, common questions. Nothing technical."],["We set it up","On your business WhatsApp within 24 hours. Viber, SMS and phone: coming soon."],["You try it for 14 days","Keep it only if it brings you bookings."]],
  cmpT:"It doesn't replace your receptionist. It covers for them.",cmpL:"When they're on the phone, on a break or off the clock, the assistant answers.",
  cmp:[["","Extra employee","VoithAI"],["Cost","€1,000+ a month","A small monthly fee"],["Availability","~40 hours a week","24 hours, 7 days"],["Languages","Usually 1–2","Greek, English, Russian, Hebrew"],["Reply time","When they can","Seconds"],["Leave, sick days","Yes","Never"]],
  cmpNote:"Anything it doesn't know or anything urgent goes to a human. It never guesses.",
  priceT:"One simple price. No small print.",priceH:"Everything you need",setup:"one-off setup",monthly:"/ month",trialB:"First 14 days free. If it brings you no bookings, you pay nothing.",
  inclT:"What's included",
  incl:["Setup on your business WhatsApp","Configured with your services and prices","Automatic bookings (reminders: coming soon)","Alerts to you for anything urgent","Price and hours changes whenever you want","Support directly on WhatsApp"],
  faqT:"Frequently asked questions",finalT:"Want to see it with your business's details?",finalP:"Send a message. We'll set up a trial version and you test it before you decide.",
  fPriv:"Privacy policy",fDpa:"GDPR agreement (DPA)",gdprE:"GDPR & privacy",gdprT:"Your customers' data stays yours.",gdprL:"You are the data controller, VoithAI is the processor. All in writing, before the trial starts.",gdpr:[["Written GDPR agreement from day 1", "We sign a data processing agreement (DPA, Article 28) before the trial starts.", "shield"], ["Only what's needed", "Name, phone, time and a short reason for the booking. Never medical history.", "list"], ["Deleted in 30–90 days", "Conversations are deleted automatically. The booking stays only in your own calendar.", "clock"], ["It says it's an AI", "In every chat and call it introduces itself as a digital assistant (EU AI Act) and hands over to a person when asked.", "sparkles"]],gdprLink:"Read the privacy policy and the agreement template",
  foot:"VoithAI · AI assistants for Cyprus businesses",waMsg:"Hi, I'm interested in the VoithAI assistant",more:"Learn more",soon:"Soon"},
 ru:{chipA:"Новая запись",chipAs:"Четверг 18:30 · подтверждено",chipB:"Добавлено в Google Календарь",chipBs:"автоматически, за секунды",chipC:"Ответил в 23:47",chipCs:"пока вы спали",profE:"Профессии",profL:"У каждой профессии свои вопросы. Ассистент настраивается под ваши услуги, цены и правила.",probL:"Каждое сообщение без ответа — клиент, который ушёл к другим.",featL:"Ассистент, который знает ваш бизнес и работает, пока вы заняты.",home:"Главная",fDent:"Стоматологии",fPhys:"Физиотерапия",fAes:"Эстетика и лазер",cta:"Напишите нам в WhatsApp",navHow:"Как работает",navPrice:"Цена",navFaq:"Вопросы",online:"в сети",typeMsg:"Сообщение",
  pill:"Для бизнеса на Кипре · GR / EN / RU / HE",
  reassure:["Запуск за 24 часа","14 дней бесплатно","Письменный договор GDPR"],
  stats:[["24/7","отвечает, и в праздники"],["4","языка: GR, EN, RU, HE"],["24 часа","до запуска"],["14 дней","бесплатно"]],
  probE:"Проблема",featE:"Решение",howE:"Процесс",cmpE:"Сравнение",priceE:"Цена",faqE:"Вопросы",
  howT:"От первого сообщения до запуска: 4 шага",
  steps:[["Вы пишете нам","Одно сообщение в WhatsApp. За 15 минут понимаем, что нужно."],["Присылаете данные","Часы работы, услуги, цены, частые вопросы. Ничего технического."],["Мы всё настраиваем","В WhatsApp вашего бизнеса, за 24 часа. Viber, SMS и телефон: скоро."],["14 дней пробуете","Продолжаете, только если он приносит записи."]],
  cmpT:"Он не заменяет администратора. Он его подстраховывает.",cmpL:"Когда администратор на звонке, на перерыве или после работы, отвечает ассистент.",
  cmp:[["","Ещё один сотрудник","VoithAI"],["Стоимость","€1 000+ в месяц","Небольшая абонплата"],["Доступность","~40 часов в неделю","24 часа, 7 дней"],["Языки","Обычно 1–2","Греческий, английский, русский, иврит"],["Скорость ответа","Когда успеет","Секунды"],["Отпуска, больничные","Да","Никогда"]],
  cmpNote:"Всё, чего он не знает, и всё срочное передаётся человеку. Он никогда не угадывает.",
  priceT:"Одна простая цена. Без мелкого шрифта.",priceH:"Всё, что нужно",setup:"разовая настройка",monthly:"/ месяц",trialB:"Первые 14 дней бесплатно. Нет записей, нет оплаты.",
  inclT:"Что входит",
  incl:["Подключение к WhatsApp вашего бизнеса","Настройка под ваши услуги и цены","Автоматическая запись (напоминания: скоро)","Сигнал вам о срочных случаях","Изменение цен и часов в любое время","Поддержка прямо в WhatsApp"],
  faqT:"Частые вопросы",finalT:"Хотите увидеть его с данными вашего бизнеса?",finalP:"Напишите нам. Мы настроим пробную версию, и вы проверите её до решения.",
  fPriv:"Политика конфиденциальности",fDpa:"Договор GDPR (DPA)",gdprE:"GDPR и конфиденциальность",gdprT:"Данные ваших клиентов остаются вашими.",gdprL:"Вы — контролёр данных, VoithAI — обработчик. Всё письменно, до начала пробного периода.",gdpr:[["Письменный договор GDPR с первого дня", "Подписываем договор об обработке данных (DPA, статья 28) до начала пробного периода.", "shield"], ["Только необходимое", "Имя, телефон, время и краткая причина записи. Никакой медицинской истории.", "list"], ["Удаление через 30–90 дней", "Переписка удаляется автоматически. Запись остаётся только в вашем календаре.", "clock"], ["Говорит, что он ИИ", "В каждом чате и звонке представляется цифровым ассистентом (EU AI Act) и по просьбе передаёт разговор человеку.", "sparkles"]],gdprLink:"Политика конфиденциальности и шаблон договора",
  foot:"VoithAI · AI-ассистенты для бизнеса на Кипре",waMsg:"Здравствуйте, меня интересует ассистент VoithAI",more:"Подробнее",soon:"Скоро"},
 he:{"chipA": "תור חדש", "chipAs": "יום חמישי 18:30 · אושר", "chipB": "נוסף ליומן Google", "chipBs": "אוטומטית, תוך שניות", "chipC": "ענתה ב-23:47", "chipCs": "בזמן שישנתם", "profE": "מקצועות", "profL": "לכל מקצוע יש שאלות משלו. מזכירת ה-AI מוגדרת לפי השירותים, המחירים והכללים שלכם.", "probL": "כל הודעה שלא נענתה היא לקוח שהולך למקום אחר.", "featL": "עוזרת שמכירה את העסק שלכם ועובדת בזמן שאתם עסוקים.", "home": "דף הבית", "fDent": "מרפאות שיניים", "fPhys": "פיזיותרפיה", "fAes": "אסתטיקה ולייזר", "cta": "דברו איתנו בוואטסאפ", "navHow": "איך זה עובד", "navPrice": "מחיר", "navFaq": "שאלות", "online": "מחובר/ת", "typeMsg": "הודעה", "pill": "לעסקים בקפריסין · GR / EN / RU / HE", "reassure": ["חיבור תוך 24 שעות", "14 יום ניסיון חינם", "הסכם GDPR בכתב"], "stats": [["24/7", "עונה, גם בחגים"], ["4", "שפות: GR, EN, RU, HE"], ["24 שעות", "עד שזה פועל"], ["14 יום", "ניסיון חינם"]], "probE": "הבעיה", "featE": "הפתרון", "howE": "התהליך", "cmpE": "השוואה", "priceE": "מחיר", "faqE": "שאלות", "howT": "מההודעה הראשונה ועד שזה פועל: 4 שלבים", "steps": [["אתם כותבים לנו", "הודעת וואטסאפ אחת. תוך 15 דקות נבין מה אתם צריכים."], ["אתם שולחים את הפרטים", "שעות פעילות, שירותים, מחירים, שאלות נפוצות. שום דבר טכני."], ["אנחנו מקימים הכול", "בוואטסאפ של העסק שלכם, תוך 24 שעות. ויבר, SMS וטלפון: בקרוב."], ["14 יום ניסיון", "ממשיכים רק אם זה מביא לכם תורים."]], "cmpT": "היא לא מחליפה את המזכירה שלכם. היא מגבה אותה.", "cmpL": "כשהמזכירה בטלפון, בהפסקה או אחרי שעות העבודה, מזכירת ה-AI עונה במקומה.", "cmp": [["", "עובד נוסף", "VoithAI"], ["עלות", "€1,000+ בחודש", "תשלום חודשי קטן"], ["זמינות", "כ-40 שעות בשבוע", "24 שעות, 7 ימים"], ["שפות", "בדרך כלל 1–2", "יוונית, אנגלית, רוסית, עברית"], ["זמן תגובה", "כשמתפנים", "שניות"], ["חופשות, מחלות", "כן", "אף פעם"]], "cmpNote": "כל מה שהיא לא יודעת או שדחוף עובר לאדם. היא אף פעם לא מנחשת.", "priceT": "מחיר אחד פשוט.", "priceH": "כל מה שצריך", "setup": "הקמה חד-פעמית", "monthly": "/ חודש", "trialB": "14 הימים הראשונים חינם.", "inclT": "מה כלול", "incl": ["הקמה בוואטסאפ של העסק שלכם", "הגדרה לפי השירותים והמחירים שלכם", "קביעת תורים אוטומטית (תזכורות: בקרוב)", "התראה אליכם על מקרים דחופים", "שינויי מחירים ושעות מתי שתרצו", "תמיכה ישירות בוואטסאפ"], "faqT": "שאלות נפוצות", "finalT": "רוצים לראות את זה עם הפרטים של העסק שלכם?", "finalP": "שלחו הודעה. נקים לכם גרסת ניסיון ותבדקו אותה לפני שתחליטו.", "fPriv": "מדיניות פרטיות", "fDpa": "הסכם GDPR (DPA)", "gdprE": "GDPR ופרטיות", "gdprT": "המידע של הלקוחות שלכם נשאר שלכם.", "gdprL": "אתם בעלי השליטה במידע (controller), VoithAI היא המעבדת (processor). הכול בכתב, לפני תחילת הניסיון.", "gdpr": [["הסכם GDPR בכתב מהיום הראשון", "אנחנו חותמים על הסכם עיבוד מידע (DPA, סעיף 28) לפני תחילת הניסיון.", "shield"], ["רק מה שצריך", "שם, טלפון, שעה וסיבה קצרה לתור. אף פעם לא היסטוריה רפואית.", "list"], ["מחיקה תוך 30–90 יום", "השיחות נמחקות אוטומטית. התור נשאר רק ביומן שלכם.", "clock"], ["אומרת שהיא AI", "בכל שיחה ובכל הודעה היא מציגה את עצמה כעוזרת דיגיטלית (EU AI Act) ומעבירה לאדם כשמבקשים.", "sparkles"]], "gdprLink": "למדיניות הפרטיות ולתבנית ההסכם", "foot": "VoithAI · עוזרי AI לעסקים בקפריסין", "waMsg": "Hi, I'm interested in an AI receptionist on WhatsApp for my business / שלום, אני מעוניין/ת במזכירת AI בוואטסאפ לעסק שלי", "more": "לפרטים נוספים", "soon": "בקרוב"}
};
let lang="el";
try{const q=new URLSearchParams(location.search).get("lang");const s=localStorage.getItem("vlang");lang=COMMON[q]?q:(COMMON[s]?s:"el");}catch(e){}
const t=k=>(PAGE[lang]&&PAGE[lang][k]!==undefined)?PAGE[lang][k]:COMMON[lang][k];
const esc=s=>String(s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const R={
 reassure:a=>a.map(x=>'<span>'+ico("check")+esc(x)+'</span>').join(""),
 stats:a=>a.map(x=>'<div class="stat"><b>'+esc(x[0])+'</b><span>'+esc(x[1])+'</span></div>').join(""),
 profs:a=>a.map(x=>{const link=x[3];const tag=x[4]?'<span class="tag'+(x[5]?" soon":"")+'">'+esc(x[4])+'</span>':"";
  const inner=tag+'<div class="tile">'+ico(x[2])+'</div><h3>'+esc(x[0])+'</h3><p>'+esc(x[1])+'</p><span class="more">'+esc(link?t("more"):t("cta"))+ico("arrow")+'</span>';
  return link?'<a class="card reveal" href="'+link+'?lang='+lang+'">'+inner+'</a>':'<a class="card reveal wa" href="#">'+inner+'</a>';}).join(""),
 probs:a=>a.map(x=>'<div class="card prob reveal"><div class="tile">'+ico(x[2])+'</div><h3>'+esc(x[0])+'</h3><p>'+esc(x[1])+'</p></div>').join(""),
 feats:a=>a.map(x=>'<div class="card reveal">'+(x[3]?'<span class="tag soon">'+esc(t("soon"))+'</span>':"")+'<div class="tile">'+ico(x[2])+'</div><h3>'+esc(x[0])+'</h3><p>'+esc(x[1])+'</p></div>').join(""),
 steps:a=>a.map(x=>'<li class="reveal"><b>'+esc(x[0])+'</b><span>'+esc(x[1])+'</span></li>').join(""),
 cmp:a=>a.map(r=>'<div class="crow">'+r.map(c=>'<div>'+esc(c)+'</div>').join("")+'</div>').join(""),
 incl:a=>a.map(x=>'<li>'+ico("check")+'<span>'+esc(x)+'</span></li>').join(""),
 gdpr:a=>R.feats(a),
 doc:a=>a.map(x=>{let h='<h3>'+esc(x[0])+'</h3>',ul=false;x.slice(1).forEach(p=>{const li=p.startsWith("• ");if(li!==ul){h+=li?'<ul>':'</ul>';ul=li;}h+=li?'<li>'+esc(p.slice(2))+'</li>':'<p>'+esc(p)+'</p>';});return h+(ul?'</ul>':'');}).join(""),
 dpa:a=>R.doc(a),
 faq:a=>a.map(x=>'<details><summary>'+esc(x[0])+'</summary><p>'+esc(x[1])+'</p></details>').join("")
};
let chatTimer=[];
function playChat(){
 const box=document.getElementById("msgs");if(!box)return;
 chatTimer.forEach(clearTimeout);chatTimer=[];box.innerHTML="";
 document.getElementById("chatName").textContent=t("chatName");
 const msgs=t("chat")||[];const reduce=matchMedia("(prefers-reduced-motion: reduce)").matches;
 let time=0,min=41;
 const add=(m)=>{const d=document.createElement("div");d.className="msg "+(m[0]==="c"?"in":"out");d.innerHTML=esc(m[1])+'<time>18:'+(min++)+(m[0]==="c"?"":" ✓✓")+'</time>';box.appendChild(d);};
 if(reduce){msgs.forEach(add);return;}
 msgs.forEach(m=>{
  if(m[0]==="b"){chatTimer.push(setTimeout(()=>{const ty=document.createElement("div");ty.className="typing";ty.id="ty";ty.innerHTML="<i></i><i></i><i></i>";box.appendChild(ty);},time));time+=1100;
   chatTimer.push(setTimeout(()=>{const ty=document.getElementById("ty");if(ty)ty.remove();add(m);},time));}
  else chatTimer.push(setTimeout(()=>add(m),time));
  time+=m[0]==="b"?1400:900;
 });
}
function reveal(){
 const els=document.querySelectorAll(".reveal:not(.in)");
 if(!("IntersectionObserver" in window)){els.forEach(e=>e.classList.add("in"));return;}
 document.documentElement.classList.add("rv");
 const io=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting){e.target.classList.add("in");io.unobserve(e.target);}}),{rootMargin:"0px 0px 10% 0px"});
 els.forEach(e=>io.observe(e));
}
function seo(){
 const q=s=>document.querySelector(s),c=q('link[rel=canonical]');if(!c)return;
 if(!c.dataset.base)c.dataset.base=c.href.split("?")[0];
 const url=c.dataset.base+(lang==="el"?"":"?lang="+lang);c.href=url;
 const set=(s,v)=>{const m=q(s);if(m&&v)m.content=v;};
 set('meta[property="og:url"]',url);set('meta[property="og:title"]',t("title"));set('meta[name="twitter:title"]',t("title"));
 if(lang!=="el"){const d=t("desc")||t("sub");set('meta[name=description]',d);set('meta[property="og:description"]',d);set('meta[name="twitter:description"]',d);}
}
const BASE=((document.currentScript||{}).src||"").replace(/common\.js.*$/,"");
(function(){const ft=document.querySelector("footer .wrap");if(!ft)return;
 if(!document.body.hasAttribute("data-nogdpr"))document.querySelector("footer").insertAdjacentHTML("beforebegin",'<section id="gdpr" class="alt"><div class="wrap"><div class="eyebrow" data-t="gdprE"></div><h2 data-t="gdprT"></h2><p class="lead" data-t="gdprL"></p><div class="grid" data-r="gdpr"></div><p class="note"><span data-ico="shield"></span><a style="color:var(--accent);font-weight:600" data-href="'+BASE+'privacy/" href="'+BASE+'privacy/" data-t="gdprLink"></a></p></div></section>');
 let nav=ft.querySelector("nav");if(!nav){nav=document.createElement("nav");ft.firstElementChild.after(nav);}
 nav.insertAdjacentHTML("beforeend",'<a data-href="'+BASE+'privacy/" href="'+BASE+'privacy/" data-t="fPriv"></a><a data-href="'+BASE+'privacy/" data-hash="#dpa" href="'+BASE+'privacy/#dpa" data-t="fDpa"></a>');})();
(function(){if(document.querySelector("main"))return;const hd=document.querySelector("header.top"),ft=document.querySelector("footer");if(!hd||!ft)return;
 const m=document.createElement("main");m.id="main";let n=hd.nextSibling;while(n&&n!==ft){const x=n.nextSibling;m.appendChild(n);n=x;}ft.before(m);const fab=document.querySelector(".fab");if(fab)m.appendChild(fab);})();
function render(){
 document.documentElement.lang=lang;document.documentElement.dir=lang==="he"?"rtl":"ltr";document.title=t("title");
 seo();
 const h=document.getElementById("h1");if(h)h.innerHTML=esc(t("h1"))+" <em>"+esc(t("h1em"))+"</em>";
 document.querySelectorAll("[data-t]").forEach(e=>{const v=t(e.dataset.t);if(v!==undefined)e.textContent=v;});
 document.querySelectorAll("[data-r]").forEach(e=>{const v=t(e.dataset.r);if(v)e.innerHTML=R[e.dataset.r](v);});
 document.querySelectorAll("[data-ico]").forEach(e=>e.innerHTML=ico(e.dataset.ico));
 document.querySelectorAll(".langs button").forEach(b=>{b.classList.toggle("on",b.dataset.l===lang);b.setAttribute("aria-pressed",b.dataset.l===lang);});
 const href="https://wa.me/"+WA+"?text="+encodeURIComponent(t("waMsg"));
 document.querySelectorAll("a.wa").forEach(a=>{a.href=href;a.target="_blank";a.rel="noopener";});
 document.querySelectorAll("a[data-href]").forEach(a=>a.href=a.dataset.href+"?lang="+lang+(a.dataset.hash||""));
 document.querySelectorAll(".btn.wa .wi,.fab").forEach(e=>{if(!e.querySelector("svg"))e.insertAdjacentHTML("afterbegin",WAICON);});
 playChat();reveal();document.body.classList.add("ready");
}
document.querySelectorAll(".langs button").forEach(b=>b.onclick=()=>{lang=b.dataset.l;try{localStorage.setItem("vlang",lang);history.replaceState(null,"","?lang="+lang)}catch(e){}render();});
const topbar=document.querySelector(".top");addEventListener("scroll",()=>topbar&&topbar.classList.toggle("scrolled",scrollY>8),{passive:true});
const stage=document.getElementById("stage"),rig=document.getElementById("rig");
if(stage&&rig&&matchMedia("(pointer:fine)").matches&&!matchMedia("(prefers-reduced-motion: reduce)").matches){
 document.querySelector(".hero").addEventListener("pointermove",e=>{const r=stage.getBoundingClientRect();const x=(e.clientX-r.left)/r.width-.5,y=(e.clientY-r.top)/r.height-.5;
  rig.style.setProperty("--ry",(-16+x*14)+"deg");rig.style.setProperty("--rx",(7-y*10)+"deg");});
}
render();
