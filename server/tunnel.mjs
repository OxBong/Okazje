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

export function startTunnel(port, onUrl, log) {
  let wait = 10e3;
  const run = async () => {
    try {
      const bin = await ensureBin(log);
      const p = spawn(bin, ["tunnel", "--no-autoupdate", "--url", "http://127.0.0.1:" + port], { stdio: ["ignore", "pipe", "pipe"] });
      let got = false, miss = 0, url = null;
      const read = (b) => {
        const m = String(b).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
        if (m) url = m[0];
        if (m && !got) { got = true; wait = 10e3; log("tunnel: " + m[0]); Promise.resolve(onUrl(m[0])).catch((e) => log("tunnel save: " + e.message)); }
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
      p.on("exit", (c) => { clearInterval(chk); log("tunnel stopped (" + c + "), restarting"); setTimeout(run, wait); wait = Math.min(wait * 2, 30 * 60e3); });
    } catch (e) { log("tunnel: " + e.message); setTimeout(run, wait); wait = Math.min(wait * 2, 30 * 60e3); }
  };
  run();
}
