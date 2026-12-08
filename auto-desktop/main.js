// CheckerAuto desktop app (Mac + Windows): a window for the CheckerAuto page. The car search itself runs on the home server.
const { app, BrowserWindow, Menu, shell, net } = require("electron");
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
    webPreferences: { contextIsolation: true, nodeIntegration: false }
  });
  // The page comes from the website (fixes arrive without reinstalling); offline: the copy built into the app
  win.webContents.on("did-fail-load", (_e, code, _d, url, isMain) => {
    if (isMain && code !== -3 && url.startsWith("https:")) win.loadFile(path.join(__dirname, "web", "auto", "index.html"));
  });
  win.loadURL(WEB_URL).catch(() => {});
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => {
    if (url.startsWith("file:") || url.startsWith(WEB_URL)) return;
    e.preventDefault(); shell.openExternal(url);
  });
  win.once("ready-to-show", () => win.show());
  win.on("close", (e) => { if (process.platform === "darwin" && !quitting) { e.preventDefault(); win.hide(); } });
}

// ---- Auto-update from GitHub releases tagged auto-build-N (on start and every 6 h) ----
const BUILD = (() => { try { return require("./build-info.json").build; } catch { return 0; } })();
async function checkUpdate() {
  if (!BUILD) return;
  try {
    const r = await net.fetch("https://api.github.com/repos/OxBong/Okazje/releases?per_page=30", { headers: { "User-Agent": "CheckerAuto" } });
    if (!r.ok) return;
    const ext = process.platform === "darwin" ? ".dmg" : ".exe";
    const rel = (await r.json()).filter((x) => /^auto-build-\d+$/.test(x.tag_name) && (x.assets || []).some((a) => a.name.endsWith(ext)))
      .sort((a, b) => parseInt(b.tag_name.slice(11)) - parseInt(a.tag_name.slice(11)))[0];
    const n = rel ? parseInt(rel.tag_name.slice(11), 10) : 0;
    if (!(n > BUILD)) return;
    const asset = rel.assets.find((a) => a.name.endsWith(ext));
    log(`update: build ${BUILD} -> ${n}`);
    const f = path.join(os.tmpdir(), "checkerauto-update" + ext);
    const d = await net.fetch(asset.browser_download_url);
    if (!d.ok) return;
    fs.writeFileSync(f, Buffer.from(await d.arrayBuffer()));
    if (process.platform === "darwin") {
      const bundle = path.resolve(process.execPath, "../../.."), mnt = path.join(os.tmpdir(), "checkerauto-mnt");
      const sh = `sleep 2; hdiutil attach -nobrowse -quiet -mountpoint "${mnt}" "${f}" && rm -rf "${bundle}.old" && mv "${bundle}" "${bundle}.old" && ` +
        `ditto "${mnt}/CheckerAuto.app" "${bundle}" && rm -rf "${bundle}.old"; [ -d "${bundle}" ] || mv "${bundle}.old" "${bundle}"; ` +
        `hdiutil detach -quiet "${mnt}"; xattr -cr "${bundle}"; open "${bundle}"`;
      spawn("/bin/bash", ["-c", sh], { detached: true, stdio: "ignore" }).unref();
    } else spawn(f, ["/S", "--force-run"], { detached: true, stdio: "ignore" }).unref();
    setTimeout(() => { quitting = true; app.quit(); }, 1500);
  } catch (e) { log("update failed: " + e); }
}

app.whenReady().then(() => {
  if (process.platform === "darwin") {
    app.dock.setIcon(path.join(__dirname, "build", "icon.png"));
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" }]));
  } else Menu.setApplicationMenu(null);
  createWindow();
  setTimeout(checkUpdate, 20e3); setInterval(checkUpdate, 6 * 3600e3);
});
app.on("activate", () => { if (win) win.show(); });
app.on("before-quit", () => { quitting = true; });
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
