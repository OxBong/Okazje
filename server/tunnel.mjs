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
      let got = false;
      const read = (b) => {
        const m = String(b).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
        if (m && !got) { got = true; wait = 10e3; log("tunnel: " + m[0]); Promise.resolve(onUrl(m[0])).catch((e) => log("tunnel save: " + e.message)); }
      };
      p.stdout.on("data", read); p.stderr.on("data", read);
      p.on("exit", (c) => { log("tunnel stopped (" + c + "), restarting"); setTimeout(run, wait); wait = Math.min(wait * 2, 30 * 60e3); });
    } catch (e) { log("tunnel: " + e.message); setTimeout(run, wait); wait = Math.min(wait * 2, 30 * 60e3); }
  };
  run();
}
