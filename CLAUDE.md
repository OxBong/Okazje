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
| `web/auto/query.js` | Abroad = src "<site> <CC>" (`ABROAD_SITES`, SQL pattern `' (DE|AT|NL|BE)$'`). `AutoQuery`: `apply(qb, f)` turns a tab's filters into the Supabase query, `describe`, `landed` (import cost), `countryOf`, `REGIONS`. |
| `web/auto/i18n.js` | Polish. Dictionary `D` (exact English text -> Polish) and regex list `R`. **Every new UI string needs an entry**; text is matched trimmed, per text node (MutationObserver translates live). |
| `web/auto/privacy.js` | GDPR: `AutoPrivacy.text/specs/car` cut phone numbers, e-mails and seller/contact spec rows. Used by the crawler, the archive (`put`, one-time `privacyClean`), mirrored in SQL (`car_priv_text/specs` in `cars_before`, `car_privacy_batch`). Never store seller personal data. |
| `web/hunter/` | Public Polish car-hunter offer page (+ regulamin, prywatnosc). Orders via RPC `hunter_order()` -> table `hunter_orders` (owner only); server pushes ntfy (`watchOrders`); page Settings > Client orders -> search tab; Selected > Client report (Polish, printable). Ordering stays off until `operator.js` has name + email. |
| `web/auto/models.js` | Makes/models list for the picker. |
| `web/auto/garage.js` + `garage.html` | Garage (owner only while tested): `garage.html#<car key>`, opened by `garage(c)` in index.html (car page button, right-click). three.js low-poly body per type (`TYPES`: hatchback/kombi/sedan/suv sizes + side profile), paint/finish, tint, ride height, wheels from numbers (rim, J, ET, tyre) + `fitCheck`, repaint of the listing photo (flood fill, desktop `fetchImage` for CORS), builds in setting `autoGarage`. three.js bundle `web/vendor/three-garage.js` = `bash tools/three/build.sh` (names in `tools/three/entry.js`). Plan: phase 2 real wheels (affiliate feeds; OLX only link-outs), phase 3 spoilers/kits. |
| `web/db.js` | Supabase login + `getSetting/setSetting` (shared with Okazje). |
| `server/server.mjs` | Home server: runs auto-checker.js in a sandbox (fetch bridge, hidden Chromium fallback on 403), `carVerdict` via claude CLI, self-update every 10 min. |
| `auto-desktop/` | Electron app: `main.js` (loads the website, windows, auto-update), `preload.js` (`window.checkerauto` API), `ai.js` (user's own AI keys). |
| `supabase/auto.sql` | Database (idempotent; runs on merge via "Database update" workflow). Tables: cars, car_verdicts, car_jobs, car_feed, car_wanted; view cars_shared. |

| `server/archive.mjs` | Home server's own archive (SQLite `~/.okazje/archive.db`, Node built-in `node:sqlite`): latest full copy of every car, every changed version, every price, gone/why; cars deleted 90 days after they are gone (`purgeOld`, daily), prices kept. Fed by `arch()` in auto-checker.js (bridge `okazje.archive`), first copy from Supabase on start (resumable). Read-only API on 127.0.0.1:8790 (`/car`, `/cars`, `/stats`, `/search`, needs `?k=` key from `~/.okazje/archive-key`). **Searching**: table `search` (typed columns) answers the page's searches; the page records `AutoQuery.apply` calls (`arcSearch`) and the server replays them as SQL (`toSql`, columns whitelisted). Down/slow = Supabase for 2 min. Test: `node tools/auto-test/archive-search.mjs`. |
| (slim copy) | Supabase keeps a short copy: trigger `cars_before` cuts descr to 400 chars + "…", specs to 16 keys (VIN kept), photos to 8 (`car_slim_*`); the full ones live only in the archive. Server `details()` reads full from `okazje.archiveGet`. |
| `server/mac-backup.sh` | Weekly copy of the archive to the Mac (launchd, Sundays 12:00) from `~/.okazje/archive-backup.db`, which `archive.snapshot()` makes every 3 days (`vacuum into`). |
| `server/tunnel.mjs` | Public link for the archive API: Tailscale Funnel if set up (`sudo tailscale funnel --bg 8790`, fixed address, checked every 10 min), else Cloudflare quick tunnel (429 rate limit after many restarts: waits 20 min..3 h, `~/.okazje/tunnel-wait.json`) (cloudflared in `~/.okazje/bin`, no sudo) -> saves `{url,k}` to setting `autoArchive`; friends get it via RPC `car_archive()`. Page: `arcCar()` merges longer description/photos, full price history, "What the seller changed". |
| `supabase/places.csv` | Polish towns with coordinates (GeoNames), loaded by the Database update workflow; rebuild with `tools/places/make_places.py`. |
| `.github/workflows/market.yml` | Every 6 h `car_market_refresh()`: archives cars unseen 10+ days, recomputes market medians and every car's `fair`/`deal`. |

## Market memory (auto.sql bottom section)
- Triggers on `cars`: `seg` (make+model from title, `car_seg`), `lat/lon/geo_q` (town -> `car_places`, else region middle, abroad = country middle), price history -> `car_prices`, delete -> snapshot in `car_sold` (`removed` if checked/seen within a day, else `expired`), a returning key is restored from `car_sold`, relisted cars get `relist` (VIN or model+year+fuel+km±1%+town).
- `fresh` = found on a newest page (first_seen ≈ listing date); only fresh cars count for time-to-sell.
- Server (auto-checker.js "Is it still listed?" section): lanes re-open cars unseen 2+ days (Selected first, every 6 h), `car_gone()` archives; `watchSelected()` pushes price drops / gone for the owner's Selected.
- Page: `dealTag/distTag/relistTag` on cards, sort "deal", filters `distKm`+`near` / `dealMax` (query.js), car page `marketHist()` -> RPC `car_market_info` (fair, price chart, sold stats, offer helper), Settings "Where you are" (`autoHome`, RPC `car_place`), `car_memory_stats`.
- Test SQL locally: Postgres 16 is in the container (`/usr/lib/postgresql/16/bin`), stub `auth.uid()`/roles, run main's auto.sql, seed, then the new one twice.

Settings keys: autoGarage (saved Garage builds), autoServer (home server status: ver, started, search ready, last important log lines; read it with a tmp workflow instead of SSH), autoArchive (tunnel url + key, server sets it), autoTabs (search tabs, server reads them), autoCrawl (server status, owner only; .gone = still-listed check counts, .watch = Selected prices), autoCrawlCfg, autoClaude, autoSelected, autoHidden, autoImport, autoLang, autoHome, ntfy. Car tabs (🚗) are NOT in autoTabs, only in localStorage `autoCarTabs`.

## Rules
- Plain public fetches only. A site that blocks (403/captcha, e.g. mobile.de) is not added. No bot-protection evasion.
- No bulk/automatic historiapojazdu.gov.pl queries.
- Legal (see money plan): shared/paid users get facts, scores and links, not copied photos/full descriptions (`arcCar` is owner-only). No seller personal data anywhere.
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
