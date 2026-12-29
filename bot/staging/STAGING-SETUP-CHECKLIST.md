# Staging: exact setup checklist (synthetic gym). Nothing here has been executed.

Status: planning only. No deployment, no Cloudflare/Meta/Google change was made. Every step below needs Nik's explicit go-ahead (see the approval checklist in `../STAGING-PLAN.md` §8).
Hard rules: no production identifier, no production credential, no real customer data, no real phone number except testers' own, no paid features.

## A. Names that MUST differ from production
| Item | Production | Staging (use exactly) |
|---|---|---|
| Worker | `voithai-bot` | `voithai-bot-staging` |
| D1 database | `voithai` | `voithai-staging-gym` (new, empty) |
| Meta app | production app | NEW separate Meta **test** app |
| WhatsApp number | the production number | the test app's free test number (+ up to 5 tester numbers added in Meta) |
| Webhook URL | production Worker URL | `https://voithai-bot-staging.<account>.workers.dev/webhook` (only in the TEST app) |
| Google Calendar | business calendar | NEW empty calendar "VoithAI staging gym" |
| Service account | production one | NEW service account, shared ONLY on the staging calendar |
| Secrets | production | all NEW values (see §D) |
| Client id | the production clients | `staging-gym` |

## B. Cloudflare (staging Worker and D1)
1. Cloudflare → Storage & databases → D1 → Create database → name `voithai-staging-gym`. Copy its **Database ID**.
2. Work on a separate local copy or staging branch (NOT `main`). Copy `bot/staging/wrangler.staging.toml.template` to a file outside `main` (e.g. `wrangler.staging.toml` on the staging branch), replace `<STAGING-D1-DATABASE-ID>`. Do not touch `bot/wrangler.toml`.
3. Deploy manually to the staging Worker only: `npx wrangler deploy --config wrangler.staging.toml` (needs Nik's approval at Gate A). Do not connect the staging Worker to `main`'s Git integration.
4. Confirm in the dashboard that Worker `voithai-bot` (production) shows NO new deployment.

## C. Client configuration
1. On the staging branch: copy `bot/staging/staging-gym.client.json.template` to `bot/clients/staging-gym.json`; replace `<STAGING-PHONE-NUMBER-ID>`, `<TESTER-OWNER-PHONE-DIGITS-ONLY>` (digits, with country code, a tester's own number), `<STAGING-CALENDAR-ID>`.
2. Edit `bot/clients/index.js` ON THE STAGING BRANCH ONLY so it exports `[stagingGym]` and nothing else (no production client in the staging build).
3. `wa_phone_id` MUST equal the Phone number ID in the Meta test app, and the secret `WA_PHONE_ID` must be set to the same value. **If it is missing or different, the bot answers nobody** (unknown ids are rejected on purpose).

## D. Secrets (set in the staging Worker only; never in files or chat)
Cloudflare → Workers & Pages → `voithai-bot-staging` → Settings → Variables and Secrets → Add (type Secret):
`WA_PHONE_ID`, `WA_TOKEN`, `WA_APP_SECRET`, `WA_VERIFY_TOKEN` (new random string), `ADMIN_KEY` (new), `SESSION_SECRET` (new), `GOOGLE_SA_JSON` (new service account key).
Do NOT set `SIM_KEY` unless the simulator is explicitly approved.

## E. Meta test app (separate from production)
1. developers.facebook.com → Create app (Business type) named e.g. "VoithAI staging test". Do not reuse the production app.
2. Add the WhatsApp product → API Setup: copy the test **Phone number ID** (→ `WA_PHONE_ID`), generate a temporary token (→ `WA_TOKEN`), add the testers' own numbers as recipients.
3. App settings → Basic → App secret (→ `WA_APP_SECRET`).
4. WhatsApp → Configuration → Webhook: callback URL = staging Worker `/webhook`, verify token = `WA_VERIFY_TOKEN`; subscribe to `messages`.
5. Never point this app's webhook at the production Worker, and never point the production app's webhook at staging.

## F. Google Calendar (staging)
1. Google Calendar → create a new calendar "VoithAI staging gym" (timezone Asia/Nicosia). Copy its Calendar ID (→ `gcal_id`).
2. Google Cloud → new project/service account for staging only → create a JSON key (→ `GOOGLE_SA_JSON`).
3. Share the staging calendar with the service account email with "Make changes to events". Share nothing else.

## G. Data rules
Only synthetic names and testers' own phones. Do not paste real customer messages. After tests, wipe the staging D1 or let `RETENTION_DAYS=1` remove it.

## H. Smoke test before the acceptance matrix
1. `GET <staging-url>/` → "VoithAI bot is running."
2. Meta test app "Verify and save" the webhook → success (proves `WA_VERIFY_TOKEN`).
3. A tester sends "Hello" from an allowed number → one AI reply (proves `WA_PHONE_ID`, `WA_TOKEN`, signature).
4. A message from a number NOT configured in this app cannot reach production, because production has a different Meta app.
5. Then run the matrix in `../STAGING-PLAN.md` §3 and §7.

## I. Rollback / teardown
Code: Deployments → previous version (see `../STAGING-PLAN.md` §9). Full teardown: delete the staging Worker, the staging D1 database, the test calendar, the test service account key, and the Meta test app's webhook. None of these touch production.
