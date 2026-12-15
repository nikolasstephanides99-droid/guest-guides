# CLAUDE.md

## Token-saving rules
1. No fluff: be direct and concise. Skip introductions and long explanations.
2. Targeted reading: search for specific symbols/files first, because files like `voithai/index.html` are ~67 KB and reading whole folders wastes context.
3. Minimal diffs: edit only what is necessary, because the live Pages site deploys from `main` and a broad rewrite can break it.
4. Ask before big loops: if a task needs changes in more than 3 files, show a 3-bullet plan first and wait for OK, because Nik is non-technical and must approve large changes.

## Context
- Reply to Nik in Greek, short and exact. He is non-technical: give click-by-click steps for account actions.
- Zero budget: free tools only, no purchases (no domain yet).
- Brand: VoithAI (AI assistants for businesses). WhatsApp: +357 96351119.
- Hosting: GitHub Pages from `main` `/`. Live site: `/voithai/` (hub, dentists/, physio/, aesthetics/; GR/EN/RU/HE via `?lang=`). Shared `voithai/style.css` + `voithai/common.js`; page texts in each page's `window.PAGE` JSON.
- Don't break the live Pages site: keep existing paths/redirects (`rantevou/` → `voithai/`).
- Second site: guest guides under `villa-thalassa/` and `limassol-apartment/`; new property = copy `villa-thalassa/` and change the `DATA` block in its `index.html`.
- Secrets live only in GitHub Actions secrets / Cloudflare secrets; ask before touching `.github/workflows/` or any `wrangler.toml`.

## Conflicts
When the instructions and the existing code disagree, the code wins. Tell Nik about the discrepancy so the instruction can be fixed.

## Definition of done
- GR, EN, RU and HE versions of a changed page all show the same content and layout (`?lang=el|en|ru|he`).
- No broken links or missing images; the WhatsApp number is unchanged.
- Check mobile width (~390 px) and desktop before reporting done.

## Applied learning
One short line per mistake: what went wrong and the rule that prevents it. Add a line whenever Nik corrects the same thing twice.
