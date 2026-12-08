# Okazje

A personal price checker: wishlist shop links and OLX searches, checked every 15 minutes, with phone alerts (ntfy) and a short Claude BUY/MAYBE/SKIP opinion.

- **desktop/**: the Mac and Windows app (Electron). It shows the wishlist, sits in the menu bar or tray, starts at login, and runs the checks.
- **web/**: the page itself. The app uses it, and it's also published as the iPhone website on GitHub Pages.
- **supabase/schema.sql**: the cloud database. Paste it into the Supabase SQL Editor once.

Only one computer checks at a time. All data, including the listings already seen, lives in Supabase, so a deal is never flagged twice.

## Build
Every push to main that changes the app runs "Build apps", which makes `Okazje-x.y.z-universal.dmg` and `Okazje Setup x.y.z.exe` and attaches them to a new release (Releases > latest).

## CheckerAuto (cars)
A spinoff for used cars, blue theme: **web/auto/** (page), **web/auto/query.js** (filters), **web/auto/auto-checker.js** (runs on the home server).
- The home server reads every car listing on Otomoto, OLX, Autoplac, Gratka, Sprzedajemy and AutoScout24 (euro prices converted at 4.25) nonstop (one page every few seconds, price bands up to your highest tab price or 100k zł) into the `cars` table. Listings not seen for 5 days are hidden, after 30 days deleted.
- The page works like a browser: open as many tabs as you want, each tab is a filter (models, price, year, mileage, fuel, gearbox, region, site, words to skip) and shows matching cars from the database instantly.
- Photos load when you tap a car. "Ask Claude" gives a verdict for that tab (price vs market, weak points, photo check, a Polish message to the seller). A tab can also let Claude check new matches by itself and push BUY cars to the phone.
- Setup: run **supabase/auto.sql** once in the Supabase SQL Editor, then open `https://oxbong.github.io/Okazje/auto/` and log in with the Okazje account.
- Desktop app: **auto-desktop/** (Electron, Mac + Windows). Every push that changes it or web/auto builds `CheckerAuto-x.y.z-universal.dmg` and `CheckerAuto Setup x.y.z.exe` into a release tagged `auto-build-N`; the app updates itself from those.
