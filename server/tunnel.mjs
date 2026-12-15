// Free Cloudflare "quick tunnel": gives the archive API a public https address without opening the router
// (the server dials out to Cloudflare, like it already does to the car sites). The address changes on restart,
// so onUrl() saves the new one in Supabase and the app picks it up. Binary goes to ~/.okazje/bin (no sudo).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const BIN = path.join(os.homedir(), ".okazje", "bin", "cloudflared");
const ARCH = { x64: "amd64", arm64: "arm64", arm: "arm" }[process.arch] || "amd64";

async function ensureBin(log) {
  if (fs.existsSync(BIN)) return BIN;
  fs.mkdirSync(path.dirname(BIN), { recursive: true });
  log("tunnel: downloading cloudflared");
  const r = await fetch("https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-" + ARCH);
  if (!r.ok) throw new Error("cloudflared download HTTP " + r.status);
  fs.writeFileSync(BIN + ".part", Buffer.from(await r.arrayBuffer()), { mode: 0o755 });
  fs.renameSync(BIN + ".part", BIN);
  return BIN;
}

// Cloudflare limits how often one address may ask for a quick tunnel (HTTP 429). Every server restart asks again, and a fast retry
// loop keeps the limit going, so a 429 waits 20 min, then 40, 80... (max 3 h); the wait is saved so restarts keep it.
const WAITF = path.join(os.homedir(), ".okazje", "tunnel-wait.json");
const readWait = () => { try { return JSON.parse(fs.readFileSync(WAITF, "utf8")); } catch (e) { return { until: 0, wait: 0 }; } };
const saveWait = (o) => { try { fs.writeFileSync(WAITF, JSON.stringify(o)); } catch (e) {} };

// Preferred: Tailscale Funnel (fixed https://<machine>.<tailnet>.ts.net address, no rate limits, survives restarts).
// One-time setup by the owner: sudo tailscale funnel --bg 8790. Found here from `tailscale funnel status --json`.
async function funnelUrl(port, log) {
  try {
    const { execFileSync } = await import("node:child_process");
    const st = JSON.parse(execFileSync("tailscale", ["funnel", "status", "--json"], { timeout: 10e3 }).toString() || "{}");
    const host = Object.keys(st.AllowFunnel || {}).find((h) => st.AllowFunnel[h]); if (!host) return null;
    const web = (st.Web || {})[host], h = web && web.Handlers && web.Handlers["/"];
    if (!h || !String(h.Proxy || "").includes(":" + port)) return null;
    const url = "https://" + host.replace(/:443$/, "");
    const r = await fetch(url + "/stats", { signal: AbortSignal.timeout(15e3) });   // 403 = reachable (no key)
    return r.status < 500 ? url : null;
  } catch (e) { return null; }
}

export async function startTunnel(port, onUrl, log) {
  const fu = await funnelUrl(port, log);
  if (fu) { log("tunnel: using Tailscale Funnel " + fu); return Promise.resolve(onUrl(fu)).catch((e) => log("tunnel save: " + e.message)); }
  // set up later (no restart needed): checked every 10 min, then cloudflared stops
  let wait = 60e3, funnel = false, cur = null;
  const fchk = setInterval(async () => {
    const u = await funnelUrl(port, log); if (!u) return;
    funnel = true; clearInterval(fchk); log("tunnel: switching to Tailscale Funnel " + u);
    Promise.resolve(onUrl(u)).catch((e) => log("tunnel save: " + e.message)); if (cur) cur.kill();
  }, 10 * 60e3);
  const later = (ms, why) => { log("tunnel: trying again in " + Math.round(ms / 60e3) + " min" + (why ? " (" + why + ")" : "")); setTimeout(run, ms); };
  const run = async () => {
    if (funnel) return;
    const w = readWait();
    if (w.until > Date.now() + 5e3) return later(w.until - Date.now(), "Cloudflare limit");
    try {
      const bin = await ensureBin(log);
      const p = spawn(bin, ["tunnel", "--no-autoupdate", "--url", "http://127.0.0.1:" + port], { stdio: ["ignore", "pipe", "pipe"] }); cur = p;
      let got = false, miss = 0, url = null, last = "", limited = false;
      const read = (b) => {
        String(b).split("\n").forEach((l) => { if (/ERR|error|fail/i.test(l)) last = l.replace(/https:\/\/[^\s]+/g, "<link>").slice(0, 160); if (/429|Too Many Requests/i.test(l)) limited = true; });
        const m = String(b).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
        if (m) url = m[0];
        if (m && !got) { got = true; wait = 60e3; saveWait({ until: 0, wait: 0 }); log("tunnel: " + m[0]); Promise.resolve(onUrl(m[0])).catch((e) => log("tunnel save: " + e.message)); }
      };
      p.stdout.on("data", read); p.stderr.on("data", read);
      // a quick tunnel can go dead while cloudflared keeps running (Cloudflare answers 530): check it from outside every 5 min, restart after 2 misses
      const chk = setInterval(async () => {
        if (!url) return;
        let bad = false;
        try { const r = await fetch(url + "/stats", { signal: AbortSignal.timeout(20e3) }); bad = r.status >= 500; } catch (e) { bad = true; }
        miss = bad ? miss + 1 : 0;
        if (miss >= 2) { log("tunnel: not reachable from outside, restarting it"); clearInterval(chk); p.kill(); }
      }, 5 * 60e3);
      p.on("exit", (c) => {
        clearInterval(chk); cur = null;
        if (funnel) return;
        log("tunnel stopped (" + c + ")" + (last ? ": " + last : ""));
        if (limited) { const nw = Math.min(Math.max(20 * 60e3, (w.wait || 0) * 2), 3 * 3600e3); saveWait({ until: Date.now() + nw, wait: nw }); return later(nw, "Cloudflare limit"); }
        later(wait); wait = Math.min(wait * 2, 30 * 60e3);
      });
    } catch (e) { log("tunnel: " + e.message); later(wait); wait = Math.min(wait * 2, 30 * 60e3); }
  };
  run();
}
