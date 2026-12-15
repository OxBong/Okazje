// CheckerAuto desktop app (Mac + Windows): a window for the CheckerAuto page. The car search itself runs on the home server.
const { app, BrowserWindow, Menu, shell, net, ipcMain } = require("electron");
const path = require("path"), fs = require("fs"), os = require("os"), { spawn } = require("child_process");

const WEB_URL = "https://oxbong.github.io/Okazje/auto/";
let win = null, quitting = false;
if (!app.requestSingleInstanceLock()) app.quit();
app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
const log = (m) => { try { fs.appendFileSync(path.join(app.getPath("userData"), "log.txt"), `${new Date().toISOString().slice(0, 16)} ${m}\n`); } catch {} };

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 380, minHeight: 500, backgroundColor: "#05080d", title: "CheckerAuto",
    icon: path.join(__dirname, "build", "icon.png"), autoHideMenuBar: true, show: false,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false }
  });
  // The page comes from the website (fixes arrive without reinstalling); offline: the copy built into the app
  win.webContents.on("did-fail-load", (_e, code, _d, url, isMain) => {
    if (isMain && code !== -3 && url.startsWith("https:")) win.loadFile(path.join(__dirname, "web", "auto", "index.html"));
  });
  // always the newest page: drop the cached copy, ask the site for a fresh one
  win.webContents.session.clearCache().catch(() => {}).then(() => win.loadURL(WEB_URL, { extraHeaders: "pragma: no-cache\ncache-control: no-cache\n" })).catch(() => {});
  // the "Selected cars" page and a car opened "in new window" open as their own app windows (same login); everything else goes to the browser
  const openHandler = ({ url }) => {
    if ((/#(selected|car=.+)$/.test(url) || /\/garage\.html#.+$/.test(url)) && (url.startsWith(WEB_URL) || url.startsWith("file:"))) return { action: "allow", overrideBrowserWindowOptions: {
      width: 1240, height: 820, backgroundColor: "#05080d", title: /#selected$/.test(url) ? "CheckerAuto · Selected" : /garage\.html/.test(url) ? "CheckerAuto · Garage" : "CheckerAuto", autoHideMenuBar: true, icon: path.join(__dirname, "build", "icon.png"),
      webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false } } };
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  };
  const watchChild = (child) => {
    child.webContents.setWindowOpenHandler(openHandler);
    child.webContents.on("did-create-window", watchChild);
    child.webContents.on("will-navigate", (e, url) => { if (!url.startsWith("file:") && !url.startsWith(WEB_URL)) { e.preventDefault(); shell.openExternal(url); } });
  };
  win.webContents.setWindowOpenHandler(openHandler);
  win.webContents.on("did-create-window", watchChild);
  win.webContents.on("will-navigate", (e, url) => {
    if (url.startsWith("file:") || url.startsWith(WEB_URL)) return;
    e.preventDefault(); shell.openExternal(url);
  });
  win.once("ready-to-show", () => {
    let quiet = false;
    try { quiet = Date.now() - +fs.readFileSync(HIDDEN_MARK, "utf8") < 15 * 60e3; fs.unlinkSync(HIDDEN_MARK); } catch (e) {}
    if (!quiet) return win.show();
    log("restarted after an update: staying in the background");
    if (process.platform !== "darwin") win.minimize();   // Windows: on the taskbar, not in your face; Mac: hidden, the Dock icon opens it
  });
  win.on("close", (e) => { if (process.platform === "darwin" && !quitting) { e.preventDefault(); win.hide(); } });
}

// ---- Auto-update from GitHub releases tagged auto-build-N (on start and every 6 h) ----
const BUILD = (() => { try { return require("./build-info.json").build; } catch { return 0; } })();
const prefsFile = () => path.join(app.getPath("userData"), "prefs.json");
const prefs = () => { try { return Object.assign({ autoUpdate: true }, JSON.parse(fs.readFileSync(prefsFile(), "utf8"))); } catch { return { autoUpdate: true }; } };
ipcMain.handle("appInfo", () => ({ build: BUILD, autoUpdate: prefs().autoUpdate, platform: process.platform }));
ipcMain.handle("setAutoUpdate", (_e, on) => { const p = prefs(); p.autoUpdate = !!on; fs.writeFileSync(prefsFile(), JSON.stringify(p)); });
ipcMain.handle("checkUpdate", () => checkUpdate(true));
ipcMain.handle("fetchText", async (_e, url) => {
  if (!/^https:\/\//.test(String(url))) return { status: 0, text: "" };
  try {
    const r = await net.fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36", "Accept-Language": "pl-PL,pl;q=0.9,en;q=0.8" } });
    return { status: r.status, text: await r.text() };
  } catch (e) { return { status: 0, text: "", error: String(e && e.message || e) }; }
});
ipcMain.handle("fetchImage", async (_e, url) => {   // a car photo for the Excel export
  if (!/^https:\/\//.test(String(url))) return null;
  try {
    const r = await net.fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36" } });
    if (!r.ok) return null;
    return { type: r.headers.get("content-type") || "", b64: Buffer.from(await r.arrayBuffer()).toString("base64") };
  } catch { return null; }
});
// The free government car history (historiapojazdu.gov.pl) in its own window, with VIN, plate and date typed in; you press search
function fillHistory(v) {
  var n = 0, set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  document.querySelectorAll("input").forEach(function (i) {
    if (/hidden|checkbox|radio|submit|button/.test(i.type) || i.value) return;
    var lab = ((i.labels && i.labels[0] && i.labels[0].innerText) || "") + " " + (i.placeholder || "") + " " + (i.name || "") + " " + (i.id || "") + " " + (i.getAttribute("aria-label") || "");
    lab = lab.toLowerCase();
    var val = /vin|nadwozi/.test(lab) ? v.vin : /data|date/.test(lab) ? (i.type === "date" ? v.iso : v.date) : /rejestr|tablic|plate/.test(lab) ? v.plate : null;
    if (!val) return;
    set.call(i, val); i.dispatchEvent(new Event("input", { bubbles: true })); i.dispatchEvent(new Event("change", { bubbles: true })); n++;
  });
  return n;
}
ipcMain.handle("openHistory", async (_e, v) => {
  const w = new BrowserWindow({ width: 1100, height: 900, title: "Historia pojazdu", webPreferences: { partition: "persist:history" } });
  w.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: "deny" }; });
  const code = "(" + fillHistory.toString() + ")(" + JSON.stringify({ vin: String(v.vin || ""), plate: String(v.plate || ""), date: String(v.date || ""), iso: String(v.iso || "") }) + ")";
  w.webContents.on("did-finish-load", () => { [800, 2500, 6000].forEach((ms) => setTimeout(() => { if (!w.isDestroyed()) w.webContents.executeJavaScript(code).catch(() => 0); }, ms)); });
  await w.loadURL("https://historiapojazdu.gov.pl/");
});
const AI = require("./ai.js").create(prefs, (p) => fs.writeFileSync(prefsFile(), JSON.stringify(p)));
ipcMain.handle("aiInfo", () => AI.info());
ipcMain.handle("aiSet", (_e, v) => AI.set(v || {}));
ipcMain.handle("aiVerdict", (_e, v) => AI.verdict(v || {}));
ipcMain.handle("aiLogin", () => AI.login());
ipcMain.handle("openLog", () => shell.openPath(path.join(app.getPath("userData"), "log.txt")));
let updating = false;
// A new website version (web/auto/version.txt changes on every deploy): reload the page, right away if the window
// is in the background, otherwise the next time you switch to another app and back
let pageVer = null, reloadPending = false;
async function checkPage() {
  try {
    const r = await net.fetch(WEB_URL + "version.txt?t=" + Date.now(), { cache: "no-store" });
    if (!r.ok) return;
    const v = (await r.text()).trim();
    if (pageVer && v && v !== pageVer) reloadPending = true;
    pageVer = v || pageVer;
    if (reloadPending && win && !win.isFocused()) reloadPage();
  } catch {}
}
function reloadPage() {
  reloadPending = false; log("new website version, reloading");
  win.webContents.session.clearCache().catch(() => {}).then(() => win.webContents.reloadIgnoringCache());
}
app.on("browser-window-blur", () => { if (reloadPending && win && !win.isFocused()) setTimeout(() => { if (reloadPending && !win.isFocused()) reloadPage(); }, 1000); });
setTimeout(checkPage, 20e3);
const HIDDEN_MARK = path.join(app.getPath("userData"), "start-hidden");
async function checkUpdate(manual) {
  if (!BUILD) return "Development copy, no updates.";
  if (updating) return "Updating…";
  if (!manual && !prefs().autoUpdate) return "";
  try {
    const r = await net.fetch("https://api.github.com/repos/OxBong/Okazje/releases?per_page=30", { headers: { "User-Agent": "CheckerAuto" } });
    if (!r.ok) return "Couldn't check (GitHub " + r.status + ").";
    const ext = process.platform === "darwin" ? ".dmg" : ".exe";
    const rel = (await r.json()).filter((x) => /^auto-build-\d+$/.test(x.tag_name) && (x.assets || []).some((a) => a.name.endsWith(ext)))
      .sort((a, b) => parseInt(b.tag_name.slice(11)) - parseInt(a.tag_name.slice(11)))[0];
    const n = rel ? parseInt(rel.tag_name.slice(11), 10) : 0;
    if (!(n > BUILD)) return "You have the newest version (build " + BUILD + ").";
    updating = true;
    // restarting after an update must not pop the window up: if you weren't using it, the new version starts in the background
    try { if (win && !(win.isVisible() && !win.isMinimized() && win.isFocused())) fs.writeFileSync(HIDDEN_MARK, String(Date.now())); } catch (e) {}
    const asset = rel.assets.find((a) => a.name.endsWith(ext));
    log(`update: build ${BUILD} -> ${n}`);
    const f = path.join(os.tmpdir(), "checkerauto-update" + ext);
    const d = await net.fetch(asset.browser_download_url);
    if (!d.ok) { updating = false; return "Download failed (" + d.status + ")."; }
    fs.writeFileSync(f, Buffer.from(await d.arrayBuffer()));
    if (process.platform === "darwin") {
      const bundle = path.resolve(process.execPath, "../../.."), mnt = path.join(os.tmpdir(), "checkerauto-mnt");
      // copy the new app next to the old one first, then swap in one quick step, so a half-copied app is never in place
      const nw = bundle.replace(/\.app$/, "") + ".new.app";
      const sh = `sleep 2; rm -rf "${nw}" "${bundle}.old"; hdiutil attach -nobrowse -quiet -mountpoint "${mnt}" "${f}" && ditto "${mnt}/CheckerAuto.app" "${nw}" && ` +
        `[ -f "${nw}/Contents/Info.plist" ] && mv "${bundle}" "${bundle}.old" && mv "${nw}" "${bundle}" && rm -rf "${bundle}.old"; ` +
        `[ -d "${bundle}" ] || mv "${bundle}.old" "${bundle}"; rm -rf "${nw}"; hdiutil detach -quiet "${mnt}"; xattr -cr "${bundle}"; open ${fs.existsSync(HIDDEN_MARK) ? "-g " : ""}"${bundle}"`;
      spawn("/bin/bash", ["-c", sh], { detached: true, stdio: "ignore" }).unref();
    } else spawn(f, ["/S", "--force-run"], { detached: true, stdio: "ignore" }).unref();
    setTimeout(() => { quitting = true; app.quit(); }, 1500);
    return "Installing build " + n + "… the app will restart.";
  } catch (e) { updating = false; log("update failed: " + e); return "Update failed: " + e.message; }
}

app.whenReady().then(() => {
  if (process.platform === "darwin") {
    app.dock.setIcon(path.join(__dirname, "build", "icon.png"));
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" }]));
  } else Menu.setApplicationMenu(null);
  createWindow();
  setTimeout(() => checkUpdate(false), 1500); setInterval(() => checkUpdate(false), 30 * 60e3);
  setInterval(checkPage, 5 * 60e3);
});
app.on("activate", () => { if (win) win.show(); });
app.on("before-quit", () => { quitting = true; });
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
