// One-off CheckerAuto crawl (GitHub Actions, "Run workflow"): fills the car database without the home server.
// Same engine as the server (web/auto/auto-checker.js), plain fetches, no Claude. Runs ROUNDS rounds, then prints what each site gave.
import fs from "node:fs"; import path from "node:path"; import vm from "node:vm"; import { fileURLToPath } from "node:url";
import * as supabase from "@supabase/supabase-js";
const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36";
const log = (m) => console.log(new Date().toISOString().slice(11, 19), m);
const window = {
  supabase,
  okazje: {
    platform: "server", noLanes: true, device: async () => "Cloud test", log: async (m) => log(m),
    fetchText: async (url, opts = {}) => {
      const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 30000);
      try {
        const r = await fetch(url, { method: opts.method || "GET", body: opts.body, signal: ctrl.signal, headers: Object.assign({ "User-Agent": UA, "Accept-Language": "pl-PL,pl;q=0.9" }, opts.headers || {}) });
        return { status: r.status, text: await r.text() };
      } finally { clearTimeout(t); }
    }
  }
};
const ctx = vm.createContext(Object.assign(window, { window, console, Promise, Date, Math, JSON, URL, fetch, setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {} }));
for (const f of ["config.js", "db.js", "auto/query.js", "auto/auto-checker.js"]) vm.runInContext(fs.readFileSync(path.join(web, f), "utf8"), ctx, { filename: f });
await window.DB.login(process.env.OKAZJE_EMAIL, process.env.OKAZJE_PASSWORD);
const rounds = Number(process.env.ROUNDS || 3);
for (let i = 1; i <= rounds; i++) { log(`round ${i}/${rounds}`); await window.AutoChecker.crawl(); }
const st = await window.DB.getSetting("autoCrawl");
console.log("\nCars in database (seen in the last 5 days):", st && st.total);
for (const [k, v] of Object.entries((st && st.src) || {})) console.log(`${k.padEnd(12)} read ${v.read}, added ${v.added}${v.error ? ", last error: " + v.error : ""}`);
process.exit(0);
