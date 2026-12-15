// CheckerAuto smoke test: the page with a fake database (4 Skoda cars), no network.
// Run from anywhere:  node tools/auto-test/smoke.js   (Playwright is preinstalled in Claude's cloud container)
// Prints what it checks; screenshots go to /tmp/auto-*.png. Add a check here when you add a feature.
const { chromium } = require("playwright"), fs = require("fs"), path = require("path");
const WEB = path.join(__dirname, "..", "..", "web"), FAKE = path.join(__dirname, "fakedb.js");
const GARAGE_PNG = "iVBORw0KGgoAAAANSUhEUgAAACgAAAAeCAIAAADRv8uKAAAAL0lEQVR4nO3NIQEAMAgAsPMMGPpXICAVcJitwKKz3oV/sorFYrFYLBaLxWKxeGUALasBHaST/esAAAAASUVORK5CYII=";   // a plain red "car photo" for the Garage repaint check
let bad = 0; const ok = (name, cond) => { console.log((cond ? "ok   " : "FAIL ") + name); if (!cond) bad++; };
(async () => {
  const b = await chromium.launch(), ctx = await b.newContext({ viewport: { width: 1300, height: 900 } });
  await ctx.addInitScript(() => { localStorage.autoLang = localStorage.autoLang || "en"; });
  await ctx.route("http://x/**", (r) => {
    const u = new URL(r.request().url()).pathname;
    if (u.endsWith("supabase.js")) return r.fulfill({ body: "window.supabase={}", contentType: "text/javascript" });
    const f = u.endsWith("/db.js") ? FAKE : path.join(WEB, u);
    if (!fs.existsSync(f)) return r.fulfill({ status: 404, body: "" });
    r.fulfill({ body: fs.readFileSync(f), contentType: f.endsWith(".html") ? "text/html" : "text/javascript" });
  });
  // home server archive (server/archive.mjs) through the tunnel: a longer description and an edit history
  let arcRows = null, arcCalls = null;   // set = the archive answers searches (/search) instead of Supabase
  await ctx.route("http://arch.test/**", (r) => /\/search/.test(r.request().url()) && arcRows ? (arcCalls = JSON.parse(new URL(r.request().url()).searchParams.get("q")).calls,
    r.fulfill({ contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ rows: arcRows, count: 777 }) })) : r.fulfill({ contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ car: { descr: "FULL ARCHIVE DESCRIPTION " + "x".repeat(50) },
    first_seen: Date.now() - 50 * 864e5, prices: [{ at: Date.now() - 50 * 864e5, price: 36000 }, { at: Date.now() - 20 * 864e5, price: 34000 }, { at: Date.now() - 9 * 864e5, price: 31000 }],
    changes: [{ at: Date.now() - 20 * 864e5, ch: { price: 34000, mileage: 149000 } }] }) }));
  await ctx.route(/^https?:\/\/(?!x\/|arch\.test)/, (r) => r.abort());
  const pg = await ctx.newPage(), errs = []; pg.on("pageerror", (e) => errs.push(e.message));
  await pg.goto("http://x/auto/index.html"); await pg.waitForTimeout(1500);
  ok("4 cars shown", (await pg.locator(".car").count()) === 4);
  ok("match count shown on its own", /4 cars match|Pasujących aut: 4/.test(await pg.locator("#count").textContent()));
  await pg.locator("#fFlagged").uncheck(); await pg.waitForTimeout(900);
  ok("red-flagged hidden by default switch", (await pg.locator(".car").count()) === 3 && await pg.evaluate(() => window.__saved.autoTabs[0].f.showFlagged === false));
  await pg.locator("#fFlagged").check(); await pg.waitForTimeout(900);
  // a filter you had a moment ago shows at once from memory, even while the database is slow (then refreshes quietly)
  await pg.evaluate(() => { window.__dbDelay = 4000; }); await pg.locator("#fFlagged").uncheck(); await pg.waitForTimeout(600);
  const fast1 = (await pg.locator(".car").count()) === 3; await pg.locator("#fFlagged").check(); await pg.waitForTimeout(600);
  ok("recent filters show instantly from memory", fast1 && (await pg.locator(".car").count()) === 4 && /4 cars match/.test(await pg.locator("#count").textContent()));
  await pg.evaluate(() => { window.__dbDelay = 0; }); await pg.waitForTimeout(4500);
  await pg.fill("#fKm", "200000"); await pg.waitForTimeout(700);
  ok("mileage shows 200.000", (await pg.evaluate(() => document.getElementById("fKm").getAttribute("value") || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").get.call(document.getElementById("fKm")))) === "200.000"
    && await pg.evaluate(() => window.__saved.autoTabs[0].f.kmMax === 200000));
  await pg.fill("#fKm", ""); await pg.fill("#fHpMin", "155"); await pg.locator("#fHpMin + .sp button").first().click(); await pg.waitForTimeout(700);
  await pg.fill("#fMin", "31500"); await pg.focus("#fMin"); await pg.keyboard.press("ArrowUp"); await pg.waitForTimeout(700);
  ok("arrows step by 10 HP / 1.000 zł", await pg.evaluate(() => { var f = window.__saved.autoTabs[0].f; return f.powerMin === 160 && f.min === 32000; }));
  await pg.fill("#fHpMin", ""); await pg.fill("#fMin", ""); await pg.waitForTimeout(700);
  await pg.selectOption("#fMake", "BMW"); await pg.click("#fBlock"); await pg.waitForTimeout(700);
  ok("block a make", await pg.evaluate(() => { var t = (window.__saved.autoTabs || [])[0]; return t && t.f.blocked && t.f.blocked[0] === "BMW" && !/BMW/.test(t.f.q); }) && (await pg.locator("#fPicked span.no").count()) === 1);
  await pg.locator("#fPicked span.no").click(); await pg.waitForTimeout(700);
  ok("blocked chip click -> wanted", await pg.evaluate(() => { var t = window.__saved.autoTabs[0]; return !t.f.blocked.length && /BMW/.test(t.f.q); }));
  await pg.locator("#fPicked span button").click(); await pg.waitForTimeout(900);
  await pg.screenshot({ path: "/tmp/auto-list.png" });
  ok("deal badge on cards", (await pg.locator(".tag.deal-good").count()) === 1 && /12% under market/.test(await pg.locator(".tag.deal-good").innerText()));
  ok("distance on cards", /\d+ km/.test(await pg.locator(".car").first().innerText()));
  ok("relisted tag", (await pg.locator(".tag.relist").count()) === 1);
  await pg.selectOption("#sort", "deal"); await pg.waitForTimeout(400);
  ok("best deals sort", (await pg.locator(".car").count()) === 4);
  await pg.fill("#fDist", "100"); await pg.waitForTimeout(900);
  ok("distance filter saved with home", await pg.evaluate(() => { var t = (window.__saved.autoTabs || [])[0]; return t && t.f.distKm === 100 && t.f.near && t.f.near.name === "Gdynia"; }));
  await pg.fill("#fDist", ""); await pg.waitForTimeout(600);
  await pg.locator(".car h3").first().click(); await pg.waitForTimeout(800);
  ok("car page opens", await pg.locator("#det").isVisible());
  const hist = await pg.locator("#mkHist").innerText();
  ok("market memory on car page", /fair price/.test(hist) && /What to offer/.test(hist) && /half within 21 days/.test(hist));
  ok("short copy hint only when server is off", !/Short version/.test(await pg.locator("#detDesc").innerText()));
  ok("archive: full description", /FULL ARCHIVE DESCRIPTION/.test(await pg.locator("#detDesc").innerText()));
  ok("archive: seller changes + longer history", /What the seller changed/.test(hist) && /mileage → 149/.test(hist) && /2 changes/.test(hist));
  ok("price chart", (await pg.locator("#mkHist svg path").count()) === 1);
  await pg.screenshot({ path: "/tmp/auto-car.png", fullPage: false });
  await pg.locator("#mkHist").screenshot({ path: "/tmp/auto-hist.png" });
  await pg.locator("#detBack").click(); await pg.waitForTimeout(300);
  await pg.locator(".car h3").first().click({ button: "right" });
  ok("right-click menu", (await pg.locator("#cm button").count()) >= 6);
  await pg.locator("#cm button[data-m=tab]").click(); await pg.waitForTimeout(300);
  ok("car tab added", (await pg.locator(".tab.cartab").count()) === 1);
  await pg.locator(".tab.cartab").click(); await pg.waitForTimeout(500);
  ok("car tab shows car", (await pg.locator("#det.intab").isVisible()));
  ok("car tabs not saved to DB", !(await pg.evaluate(() => (window.__saved && window.__saved.autoTabs || []).some((t) => t.car))));
  await pg.locator(".tab").first().click(); await pg.waitForTimeout(400);
  ok("back to search tab", (await pg.locator("#det").isHidden()) && (await pg.locator(".car").count()) === 4);
  await pg.evaluate(() => { localStorage.autoLang = "pl"; }); await pg.reload(); await pg.waitForTimeout(1500);
  ok("Polish loads", /Baza|Ustawienia|Filtry/.test(await pg.locator("body").innerText()));
  ok("Polish deal badge", /poniżej rynku/.test(await pg.locator(".tag.deal-good").innerText()));
  await pg.locator(".car h3").first().click(); await pg.waitForTimeout(900);
  const hpl = await pg.locator("#mkHist").innerText();
  ok("Polish seller changes", /Co zmienił sprzedający/.test(hpl) && /przebieg → 149/.test(hpl) && !/mileage/.test(hpl));
  ok("Polish market memory", /uczciwa cena/.test(hpl) && /Ile zaproponować/.test(hpl) && /Połowa w ciągu 21 dni/.test(hpl) && !/What to offer|fair price|similar cars/.test(hpl));
  if (!/Połowa w ciągu/.test(hpl) || /similar cars|fair price/.test(hpl)) console.log(hpl);
  await pg.locator("#mkHist").screenshot({ path: "/tmp/auto-hist-pl.png" });
  await pg.locator("#detBack").click(); await pg.locator("#setBtn").click(); await pg.waitForTimeout(500);
  ok("Polish memory stats", /Pamięć rynku: 1\s?234/.test(await pg.locator("#memInfo").innerText()));
  await pg.fill("#hTown", "Gdańsk"); await pg.locator("#hSave").click(); await pg.waitForTimeout(400);
  ok("home town saved", await pg.evaluate(() => window.__saved.autoHome && window.__saved.autoHome.name === "Gdańsk"));
  await pg.screenshot({ path: "/tmp/auto-pl.png" });
  // a slow search: cards the new condition filter rules out go at once (they used to stay until the database answered)
  await pg.reload(); await pg.waitForTimeout(1500);
  await pg.evaluate(() => { window.__dbDelay = 3000; }); await pg.locator("#fCond label:has(input[value=new])").click(); await pg.waitForTimeout(800);
  ok("condition filter hides old cards at once", (await pg.locator(".car").count()) === 0);
  await pg.waitForTimeout(3000); await pg.evaluate(() => { window.__dbDelay = 0; });
  await pg.locator("#fCond label:has(input[value=new])").click(); await pg.locator("#fCond label:has(input[value=new])").click(); await pg.waitForTimeout(1200);
  arcRows = [{ key: "arc1", src: "OLX", title: "ARCHIVE MAZDA 3", price: 21000, year: 2016, mileage: 120000, first_seen: new Date().toISOString() }];
  await pg.reload(); await pg.waitForTimeout(1500);
  ok("search answered by the home server archive", (await pg.locator(".car").count()) === 1 && /ARCHIVE MAZDA/.test(await pg.locator(".car").first().innerText())
    && /777/.test(await pg.locator("#count").textContent()) && arcCalls.some((c) => c[0] === "gte" && c[1] === "last_seen"));
  // car hunter: an order from the offer page becomes a search tab; Selected -> Polish client report
  await pg.locator("#setBtn").click(); await pg.waitForTimeout(600);
  ok("client orders listed", await pg.locator("#ordCard").isVisible() && /Ola/.test(await pg.locator("#ordList").innerText()));
  await pg.locator('#ordList [data-o="tab"]').click(); await pg.waitForTimeout(900);
  ok("order -> search tab", await pg.evaluate(() => { var t = (window.__saved.autoTabs || []).find((x) => /Klient: Ola/.test(x.name)); return !!t && t.f.max === 40000 && t.f.kmMax === 200000 && t.f.bodies[0] === "kombi" && t.f.fuels[0] === "diesel" && t.f.gearbox === "manual" && t.f.distKm === 100 && t.f.q === "skoda octavia"; }));
  await pg.locator(".car [data-act=pick]").first().click(); await pg.waitForTimeout(400);
  await pg.evaluate(() => { document.getElementById("setp").hidden = true; document.getElementById("selp").hidden = false; });
  const [rep] = await Promise.all([pg.context().waitForEvent("page"), pg.locator("#selRep").click()]);
  await rep.waitForTimeout(1500); const repTxt = await rep.locator("body").innerText();
  ok("client report in Polish", /Wybrane auta dla/.test(repTxt) && /Negocjacje/.test(repTxt) && /otwarcie/.test(repTxt) && /poniżej rynku|powyżej rynku|w cenie rynkowej|brak danych/.test(repTxt));
  await rep.close();
  // Garage (garage.html): 3D build on a car, fit check, saved build, repaint of the real photo
  await pg.evaluate(() => { localStorage.autoLang = "en"; }); await pg.reload(); await pg.waitForTimeout(1500);
  await pg.locator(".car h3").first().click({ button: "right" });
  ok("Garage in right-click menu (owner)", (await pg.locator("#cm button[data-m=garage]").count()) === 1); await pg.keyboard.press("Escape");
  await ctx.route("http://x/auto/test-car.png", (r) => r.fulfill({ body: Buffer.from(GARAGE_PNG, "base64"), contentType: "image/png" }));
  const gp = await ctx.newPage(); gp.on("pageerror", (e) => errs.push("garage: " + e.message));
  await gp.addInitScript(() => { localStorage["autoGarage:otomoto:1"] = JSON.stringify({ key: "otomoto:1", title: "Skoda Octavia Kombi", price: 31000, year: 2015, src: "Otomoto", photos: ["http://x/auto/test-car.png"], specs: { Kolor: "Czerwony" } }); });
  await gp.goto("http://x/auto/garage.html#otomoto%3A1"); await gp.waitForTimeout(2500);
  ok("garage opens: kombi body, red from the listing", await gp.evaluate(() => window.__garage && __garage.S().body === "kombi" && __garage.S().paint === "#b0161b"));
  ok("garage fit check", /Fits the arches/.test(await gp.evaluate(() => __garage.fit())));
  await gp.fill("#gRim", "20"); await gp.dispatchEvent("#gRim", "input"); await gp.fill("#gET", "10"); await gp.dispatchEvent("#gET", "input"); await gp.waitForTimeout(300);
  ok("garage warns on too big / sticking out", /bigger than stock/.test(await gp.evaluate(() => __garage.fit())) && /Sticks out/.test(await gp.evaluate(() => __garage.fit())));
  await gp.locator("#gPhoto").click({ position: { x: 20, y: 20 } }); await gp.locator('#gSw button[data-c="#1f5fd1"]').click(); await gp.waitForTimeout(300);
  ok("garage repaints the photo", /Repainted \d+% of the photo/.test(await gp.locator("#gPhMsg").textContent()) && await gp.evaluate(() => { var d = document.getElementById("gPhoto").getContext("2d").getImageData(5, 5, 1, 1).data; return d[2] > d[0]; }));
  await gp.locator("#gSave").click(); await gp.waitForTimeout(300);
  ok("garage build saved", await gp.evaluate(() => { var g = window.__saved && __saved.autoGarage; return g && g[0].key === "otomoto:1" && g[0].s.rim === 20; }));
  await gp.screenshot({ path: "/tmp/auto-garage.png" }); await gp.close();
  ok("no page errors" + (errs.length ? ": " + errs.join(" | ") : ""), !errs.length);
  await b.close(); process.exit(bad ? 1 : 0);
})();
