// Direct desktop host. Starts the KaliCode engine if it is not already up, then loads the
// engine-hosted UI (http://127.0.0.1:47800/) so every /api route (state, SSE, auto, jb, hop,
// ledger, oc passthrough) is served by the same origin as the renderer.
const { app, BrowserWindow, Menu, shell, dialog, ipcMain, session } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.resolve(__dirname, "..");
// Installed/portable layouts carry node.exe beside app\; repo checkouts rely on PATH.
const NODE = process.env.KALICODE_NODE || (fs.existsSync(path.join(ROOT, "node.exe")) ? path.join(ROOT, "node.exe") : "node");
const ENGINE_URL = (process.env.KALICODE_URL || "http://127.0.0.1:47800").replace(/\/+$/, "");
let win, engineChild;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function killEngineTree() {
  const child = engineChild;
  engineChild = null;
  if (!child?.pid) return;
  try {
    if (process.platform === "win32") {
      spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    } else child.kill();
  } catch {}
}

async function engineUp() {
  try {
    const response = await fetch(ENGINE_URL + "/api/state", { signal: AbortSignal.timeout(1500) });
    await response.body?.cancel().catch(() => {});
    return response.ok;
  } catch {
    return false;
  }
}

async function ensureEngine() {
  if (await engineUp()) return;
  const entry = path.join(ROOT, "engine", "kalicode.mjs");
  if (!fs.existsSync(entry)) throw Error("KaliCode engine entry not found: " + entry);
  const child = engineChild = spawn(NODE, [entry, "up"], { cwd: ROOT, windowsHide: true, stdio: "ignore" });
  child.once("exit", () => { if (engineChild === child) engineChild = null; });
  for (let i = 0; i < 240; i++) {
    if (child.exitCode !== null) throw Error("KaliCode engine exited during startup (code " + child.exitCode + ")");
    if (await engineUp()) return;
    await delay(250);
  }
  throw Error("KaliCode engine did not answer at " + ENGINE_URL);
}

async function createWindow() {
  const acrylic = process.platform === "win32" && Number(require("node:os").release().split(".")[2]) >= 22621;
  const mac = process.platform === "darwin";
  win = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 1080,
    minHeight: 700,
    backgroundColor: acrylic || mac ? "#00000000" : "#151516",
    ...(acrylic ? { backgroundMaterial: "acrylic" } : {}),
    ...(mac ? { vibrancy: "sidebar", trafficLightPosition: { x: 13, y: 13 } } : {}),
    show: false,
    autoHideMenuBar: true,
    title: "KaliCode",
    icon: path.join(ROOT, "app", "ui", "icon.ico"),
    titleBarStyle: "hidden",
    titleBarOverlay: mac ? false : { color: "#151516", symbolColor: "#d4d4d8", height: 40 },
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  win.once("ready-to-show", () => win.show());

  // F12 devtools, Ctrl+R reload
  win.webContents.on("before-input-event", (e, input) => {
    if (input.type !== "keyDown") return;
    if (input.key === "F12") { win.webContents.toggleDevTools(); e.preventDefault(); }
    else if ((input.control || input.meta) && input.key.toLowerCase() === "r") { win.webContents.reloadIgnoringCache(); e.preventDefault(); }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });

  try {
    await ensureEngine();
    win.webContents.on("will-navigate", e => e.preventDefault());
  } catch (err) {
    dialog.showErrorBox("KaliCode engine failed to start", String(err?.message || err));
    app.quit();
    return;
  }

  await win.loadURL(`${ENGINE_URL}/`);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });

  // microphone for the voice-note pill — approve audio capture only, never video
  try {
    const ses = session.defaultSession;
    const micOk = (permission, details) => {
      if (permission === "speechRecognition" || permission === "audioCapture") return true;
      if (permission !== "media") return false;
      const types = details?.mediaTypes;
      return !types || types.every((t) => t === "audio");
    };
    ses.setPermissionRequestHandler((_wc, permission, callback, details) => callback(micOk(permission, details)));
    ses.setPermissionCheckHandler((_wc, permission, _origin, details) => micOk(permission, details));
  } catch {}

  const fromUi = event => event.sender === win?.webContents
    && (!event.senderFrame?.url || event.senderFrame.url.startsWith(ENGINE_URL));

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    ipcMain.handle("agents:folder", async (event, open) => {
      if (!fromUi(event)) return [];
      const base = process.env.OPENCODE_CONFIG_DIR || path.join(process.env.XDG_CONFIG_HOME || path.join(app.getPath("home"), ".config"), "opencode");
      const folder = path.join(base, "agents");
      if (open) {
        await fs.promises.mkdir(folder, { recursive: true });
        const error = await shell.openPath(folder);
        if (error) throw Error(error);
      }
      try {
        const entries = await fs.promises.readdir(folder, { recursive: true, withFileTypes: true });
        return entries.filter(f => f.isFile() && /.md$/i.test(f.name)).map(f =>
          path.relative(folder, path.join(f.parentPath, f.name)).split(path.sep).join("/").slice(0, -3));
      } catch (e) { if (e.code === "ENOENT") return []; throw e; }
    });
    ipcMain.handle("project:choose", async event => {
      if (!fromUi(event)) return null;
      const result = await dialog.showOpenDialog(win, { title: "Choose project folder", properties: ["openDirectory"] });
      return result.canceled ? null : result.filePaths[0];
    });
    await createWindow();
  });

  app.on("window-all-closed", () => {
    killEngineTree();
    app.quit();
  });

  app.on("before-quit", () => { killEngineTree(); });
}
