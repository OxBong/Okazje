// Small bridge for the Settings page's "App" card (version, updates).
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("checkerauto", {
  platform: process.platform,
  appInfo: () => ipcRenderer.invoke("appInfo"),
  setAutoUpdate: (on) => ipcRenderer.invoke("setAutoUpdate", on),
  checkUpdate: () => ipcRenderer.invoke("checkUpdate"),
  openLog: () => ipcRenderer.invoke("openLog"),
  fetchText: (url) => ipcRenderer.invoke("fetchText", url),
  fetchImage: (url) => ipcRenderer.invoke("fetchImage", url),
  openHistory: (v) => ipcRenderer.invoke("openHistory", v),
  aiInfo: () => ipcRenderer.invoke("aiInfo"),
  aiSet: (v) => ipcRenderer.invoke("aiSet", v),
  aiVerdict: (v) => ipcRenderer.invoke("aiVerdict", v),
  aiLogin: () => ipcRenderer.invoke("aiLogin")
});
