# Notes for Claude (read first)

Owner: OxBing (GitHub OxBong). Replies in English, short. Every command for the owner goes in its own fenced code block.
Two products share this repo: **Okazje** (price checker for shop links/OLX) and **CheckerAuto** (used-car finder). Most work now is CheckerAuto.

## Find things fast
Every big file is split into labelled sections. List them before reading anything:
```
grep -n "// ----" web/auto/index.html web/auto/auto-checker.js server/server.mjs
```
Then read only the section you need (`sed -n 'A,Bp'`). Don't read whole files.

## CheckerAuto map
| File | What it is |
|---|---|
| `web/auto/index.html` | The whole page: CSS (top), HTML panels (`#login`, header, `#setp` Settings, `#selp` Selected, `#cm` right-click menu, `#det` car page, `#lb` photo viewer), then one script. Script sections: state+helpers, tabs, car tabs/windows, filter form, make/model picker, results (search/draw), car card bits, AI verdicts, car page (openCar/drawDet), right-click menu, photo viewer, database status, Settings panel, Selected, Excel export, startup. |
| `web/auto/auto-checker.js` | `AutoParse` (listing parsers, `inspect` condition/red flags, `vinInfo`, `fuelUse`, `listingDetails`) + the crawler that runs only on the home server: sources (`SITES`, otoPage, olxPage, abroadPage), `plan()` steps/lanes, `runStep` (errors, pauses, laps), detail reading, Claude verdict jobs. |
| `web/auto/query.js` | `AutoQuery`: `apply(qb, f)` turns a tab's filters into the Supabase query, `describe`, `landed` (import cost), `countryOf`, `REGIONS`. |
| `web/auto/i18n.js` | Polish. Dictionary `D` (exact English text -> Polish) and regex list `R`. **Every new UI string needs an entry**; text is matched trimmed, per text node (MutationObserver translates live). |
| `web/auto/models.js` | Makes/models list for the picker. |
| `web/db.js` | Supabase login + `getSetting/setSetting` (shared with Okazje). |
| `server/server.mjs` | Home server: runs auto-checker.js in a sandbox (fetch bridge, hidden Chromium fallback on 403), `carVerdict` via claude CLI, self-update every 10 min. |
| `auto-desktop/` | Electron app: `main.js` (loads the website, windows, auto-update), `preload.js` (`window.checkerauto` API), `ai.js` (user's own AI keys). |
| `supabase/auto.sql` | Database (idempotent; runs on merge via "Database update" workflow). Tables: cars, car_verdicts, car_jobs, car_feed, car_wanted; view cars_shared. |

Settings keys: autoTabs (search tabs, server reads them), autoCrawl (server status, owner only), autoCrawlCfg, autoClaude, autoSelected, autoHidden, autoImport, autoLang, ntfy. Car tabs (🚗) are NOT in autoTabs, only in localStorage `autoCarTabs`.

## Rules
- Plain public fetches only. A site that blocks (403/captcha, e.g. mobile.de) is not added. No bot-protection evasion.
- No bulk/automatic historiapojazdu.gov.pl queries.
- The repo is public: never print secrets, car titles or user data in workflow logs (counts only).

## Test before shipping (about 10 s)
```
node tools/auto-test/smoke.js
```
Fake database, no network; prints ok/FAIL lines and saves /tmp/auto-*.png. Add a check when you add a feature. Syntax check other files with `node --check`.

## Ship
Commit on the claude/ branch -> PR via `gh api` -> assign OxBong -> squash-merge yourself (owner allows it after tests) -> reset the branch to origin/main.
After merge everything updates itself: website (Pages), database (auto.sql), app builds (release auto-build-N, apps self-update), home server (git pull every 10 min).
Real DB numbers: temporary workflow on the claude branch with `psql "$SUPABASE_DB_URL"`, counts only, delete it after.

## Backups
Tag-free backup of main before the 2026-12-09 cleanup: `/mnt/project-files/checkerauto/backup-2026-12-09.bundle` (`git clone backup-2026-12-09.bundle`). Git history is the main backup.
