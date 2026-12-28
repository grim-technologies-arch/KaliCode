// language: JavaScript (CommonJS), file: app/preload.cjs — sandboxed bridge for the KaliCode renderer
// runtime: Electron 45. The renderer talks to the local engine through a local protocol; this bridge exposes
// just the platform facts the UI needs (shell = electron) without any Node surface.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("kalicode", {
  agentFiles: (open=false) => ipcRenderer.invoke("agents:folder",open===true),
  chooseFolder: () => ipcRenderer.invoke("project:choose"),
  shell: "electron",
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
  },
});
