// CheckerAuto smoke test: the page with a fake database (4 Skoda cars), no network.
// Run from anywhere:  node tools/auto-test/smoke.js   (Playwright is preinstalled in Claude's cloud container)
// Prints what it checks; screenshots go to /tmp/auto-*.png. Add a check here when you add a feature.
const { chromium } = require("playwright"), fs = require("fs"), path = require("path");
const WEB = path.join(__dirname, "..", "..", "web"), FAKE = path.join(__dirname, "fakedb.js");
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
  await ctx.route(/^https?:\/\/(?!x\/)/, (r) => r.abort());
  const pg = await ctx.newPage(), errs = []; pg.on("pageerror", (e) => errs.push(e.message));
  await pg.goto("http://x/auto/index.html"); await pg.waitForTimeout(1500);
  ok("4 cars shown", (await pg.locator(".car").count()) === 4);
  await pg.screenshot({ path: "/tmp/auto-list.png" });
  await pg.locator(".car h3").first().click(); await pg.waitForTimeout(600);
  ok("car page opens", await pg.locator("#det").isVisible());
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
  await pg.screenshot({ path: "/tmp/auto-pl.png" });
  ok("no page errors" + (errs.length ? ": " + errs.join(" | ") : ""), !errs.length);
  await b.close(); process.exit(bad ? 1 : 0);
})();
