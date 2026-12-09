// AI verdicts made on this computer, with the user's own account: Claude (Claude Code app or API key), ChatGPT (OpenAI key)
// or Gemini (Google key). Keys are encrypted with the system keychain (safeStorage) and never leave this computer
// except to the AI company itself.
const { net, safeStorage, shell } = require("electron");
const path = require("path"), fs = require("fs"), os = require("os"), { spawn } = require("child_process");

const DEFAULT_MODEL = { claude: "haiku", anthropic: "claude-haiku-5-5", openai: "gpt-5-mini", gemini: "gemini-flash-latest" };
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

function findClaude() {
  const h = os.homedir(), c = process.platform === "win32"
    ? [path.join(h, ".local", "bin", "claude.exe"), path.join(process.env.APPDATA || "", "npm", "claude.cmd")]
    : [path.join(h, ".local", "bin", "claude"), path.join(h, ".claude", "local", "claude"), "/opt/homebrew/bin/claude", "/usr/local/bin/claude", "/usr/bin/claude"];
  return c.find((p) => p && fs.existsSync(p)) || null;
}
function runClaude(args, prompt, ms) {
  const exe = findClaude(); if (!exe) return Promise.resolve({ error: "Claude Code isn't installed on this computer." });
  return new Promise((resolve) => {
    let out = "", err = "";
    const p = spawn(exe, args, { shell: /\.cmd$/.test(exe), env: Object.assign({}, process.env, { PATH: [path.dirname(exe), "/opt/homebrew/bin", "/usr/local/bin", process.env.PATH].join(path.delimiter) }) });
    const t = setTimeout(() => { p.kill(); resolve({ error: "Claude took too long." }); }, ms);
    p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => { clearTimeout(t); resolve({ error: String(e.message || e) }); });
    p.on("close", () => { clearTimeout(t); resolve(out.trim() ? { text: out.trim() } : { error: (err.trim() || "No answer (are you logged in to Claude?)").slice(0, 300) }); });
    p.stdin.end(prompt);
  });
}
function loginClaude() {
  const exe = findClaude();
  if (!exe) { shell.openExternal("https://code.claude.com/docs/en/setup"); return "Install Claude Code first (the page just opened), then press this again."; }
  if (process.platform === "darwin") spawn("osascript", ["-e", `tell application "Terminal" to do script "'${exe}' /login"`, "-e", 'tell application "Terminal" to activate']);
  else spawn("cmd.exe", ["/c", "start", "cmd", "/k", `"${exe}" /login`], { detached: true, shell: false });
  return "A terminal opened: log in there, then come back.";
}

async function photos(urls) {
  const out = [];
  for (const u of (urls || []).slice(0, 8)) {
    if (!/^https:\/\//.test(String(u))) continue;
    try {
      const r = await net.fetch(u, { headers: { "User-Agent": UA } });
      if (!r.ok) continue;
      let type = (r.headers.get("content-type") || "image/jpeg").split(";")[0];
      if (!/^image\/(jpeg|png|webp|gif)$/.test(type)) type = "image/jpeg";
      out.push({ type, b64: Buffer.from(await r.arrayBuffer()).toString("base64") });
    } catch {}
  }
  return out;
}
async function postJson(url, headers, body) {
  const r = await net.fetch(url, { method: "POST", headers: Object.assign({ "Content-Type": "application/json" }, headers), body: JSON.stringify(body) });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {}
  if (!r.ok) throw new Error((j && j.error && (j.error.message || j.error.type)) || ("HTTP " + r.status));
  return j;
}

function create(prefs, savePrefs) {
  const cfg = () => Object.assign({ provider: "", model: "", keys: {} }, prefs().ai || {});
  const key = (p) => { const k = cfg().keys[p]; if (!k) return ""; try { return safeStorage.decryptString(Buffer.from(k, "base64")); } catch { return ""; } };
  function info() {
    const c = cfg();
    return { provider: c.provider, model: c.model, defaults: DEFAULT_MODEL, claudeFound: !!findClaude(),   // no keychain call here: on a Mac that asks for the keychain password at every start
      hasKey: { anthropic: !!c.keys.anthropic, openai: !!c.keys.openai, gemini: !!c.keys.gemini } };
  }
  function set(v) {
    const p = prefs(), c = Object.assign({ keys: {} }, p.ai || {});
    if ("provider" in v) c.provider = String(v.provider || "");
    if ("model" in v) c.model = String(v.model || "").trim();
    if (v.key && v.for) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error("This computer can't store the key safely.");
      c.keys[v.for] = safeStorage.encryptString(String(v.key).trim()).toString("base64");
    }
    if (v.forget) delete c.keys[v.forget];
    p.ai = c; savePrefs(p); return info();
  }
  // { prompt, photos: [urls] } -> { text } or { error }
  async function verdict(v) {
    const c = cfg(), pr = c.provider, model = c.model || DEFAULT_MODEL[pr];
    try {
      if (pr === "claude") {
        const dir = path.join(os.tmpdir(), "checkerauto-ai"); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
        const ph = await photos(v.photos), files = ph.map((p, i) => { const f = path.join(dir, (i + 1) + ".jpg"); fs.writeFileSync(f, Buffer.from(p.b64, "base64")); return f; });
        let prompt = v.prompt; const args = ["-p", "--model", model];
        if (files.length) { prompt += "Photos of the car (read every one with the Read tool before answering): " + files.join(", "); args.push("--allowedTools", "Read", "--add-dir", dir, "--max-turns", "12"); }
        return await runClaude(args, prompt, 300000);
      }
      const k = key(pr);
      if (!pr) return { error: "Choose an AI in Settings first." };
      if (!k) return { error: "Add your API key in Settings first." };
      const ph = await photos(v.photos), note = ph.length ? "\nPhotos of the car are attached, numbered in order (photo 1 = first)." : "";
      if (pr === "anthropic") {
        const j = await postJson("https://api.anthropic.com/v1/messages", { "x-api-key": k, "anthropic-version": "2023-06-01" },
          { model, max_tokens: 1600, messages: [{ role: "user", content: ph.map((p) => ({ type: "image", source: { type: "base64", media_type: p.type, data: p.b64 } })).concat([{ type: "text", text: v.prompt + note }]) }] });
        return { text: (j.content || []).filter((b) => b.type === "text").map((b) => b.text).join("").trim() };
      }
      if (pr === "openai") {
        const j = await postJson("https://api.openai.com/v1/chat/completions", { Authorization: "Bearer " + k },
          { model, messages: [{ role: "user", content: [{ type: "text", text: v.prompt + note }].concat(ph.map((p) => ({ type: "image_url", image_url: { url: "data:" + p.type + ";base64," + p.b64 } }))) }] });
        return { text: String((j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || "").trim() };
      }
      if (pr === "gemini") {
        const j = await postJson("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", { "x-goog-api-key": k },
          { contents: [{ role: "user", parts: [{ text: v.prompt + note }].concat(ph.map((p) => ({ inline_data: { mime_type: p.type, data: p.b64 } }))) }] });
        const parts = (j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [];
        return { text: parts.map((p) => p.text || "").join("").trim() };
      }
      return { error: "Choose an AI in Settings first." };
    } catch (e) { return { error: String(e.message || e).slice(0, 300) }; }
  }
  return { info, set, verdict, login: loginClaude };
}
module.exports = { create };
