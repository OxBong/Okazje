// Home server archive search (server/archive.mjs /search): tab filters recorded from AutoQuery.apply -> SQLite. No network.
//   node tools/auto-test/archive-search.mjs
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import vm from "node:vm"; import { fileURLToPath } from "node:url";
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), "arc-"));
const { openArchive } = await import(path.join(root, "server/archive.mjs") + "?t=" + Date.now());
const ctx = { window: {}, Date, Math, String, Array, Object, JSON, isNaN }; vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(root, "web/auto/query.js"), "utf8"), ctx);
const Q = ctx.window.AutoQuery;
const rec = (f) => { const calls = [], R = new Proxy({}, { get: (o, m) => (...a) => { calls.push([m, ...a]); return R; } }); Q.apply(R, f); return JSON.parse(JSON.stringify(calls)); };
const A = await openArchive(() => {});
const now = Date.now(), iso = (d) => new Date(now - d * 864e5).toISOString();
const car = (key, o) => Object.assign({ key, src: "OLX", title: "Car", price: 20000, year: 2015, mileage: 150000, fuel: "petrol", first_seen: iso(1), last_seen: iso(0) }, o);
A.write("seen", [
  car("a", { title: "Mazda 3 2.0", price: 30000, cond: "used" }),
  car("b", { title: "Mazda CX-5", price: 50000, cond: "damaged" }),
  car("c", { title: "Mazda 6 kombi", price: 25000 }),
  car("d", { title: "Toyota Yaris", price: 15000, cond: "new", flags: ["x"] }),
  car("e", { title: "Mazda 2", price: 12000, src: "AutoScout24 DE" }),
  car("f", { title: "Mazda MX-5", price: 40000, last_seen: iso(9) }),
  car("g", { title: "Citroën C3 1.2", price: 18000 }),
  car("h", { title: "Škoda Rapid 1.0 TSI", price: 31000 }),
]);
A.write("gone", { key: "c", why: "test" }); A.write("alive", { key: "c" });
A.write("gone", { key: "a", why: "test" });
await A.buildSearch();
A.db.prepare("update search set last_seen = ? where key = 'f'").run(iso(9));   // not seen on its site for 9 days
let fails = 0; const ok = (name, got, want) => { const g = JSON.stringify(got), w = JSON.stringify(want); if (g === w) console.log("ok   " + name); else { fails++; console.log("FAIL " + name + ": got " + g + ", want " + w); } };
const keys = (f, sort) => A.search({ calls: rec(f), sort }).rows.map((r) => r.key);
ok("search table ready", A.searchReady(), true);
ok("text + still listed + not gone + PL only, newest first", keys({ q: "mazda" }).sort(), ["b", "c"]);
ok("new+used hides damaged (no condition = used)", keys({ q: "mazda", conds: ["new", "used"] }), ["c"]);
ok("red flags hidden unless asked", keys({ q: "yaris" }), []);
ok("red flags shown when asked", keys({ q: "yaris", showFlagged: true }), ["d"]);
ok("abroad", keys({ market: "abroad" }), ["e"]);
ok("price range + sort", keys({ min: 14000, max: 60000, showFlagged: true }, "price"), ["d", "g", "c", "h", "b"]);
ok("blocked chip", keys({ q: "mazda", not: { cond: ["damaged"] } }), ["c"]);
ok("avoid word", keys({ q: "mazda", avoid: "cx-5" }), ["c"]);
ok("count", A.search({ calls: rec({ q: "mazda" }) }).count, 2);
ok("accents: citroën = citroen", [keys({ q: "citroen" }), keys({ q: "Citroën c3" })], [["g"], ["g"]]);
ok("accents: skoda finds Škoda", keys({ q: "skoda rapid" }), ["h"]);
ok("card fields", Object.keys(A.search({ calls: rec({ q: "cx-5" }) }).rows[0]).includes("title"), true);
let bad = null; try { A.search({ calls: [["eq", "user_id; drop table cars", 1]] }); } catch (e) { bad = e.message; }
ok("unknown column refused", /unknown column/.test(bad || ""), true);
console.log(fails ? fails + " FAILED" : "all ok"); process.exit(fails ? 1 : 0);
