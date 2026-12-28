// language: JavaScript (ESM), file: engine/config.mjs — KaliCode constants & path resolution
// runtime: Node >= 20, zero dependencies.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const APP = "KaliCode";
export const VERSION = "1.0.0";

// C:\Users\27KM\KaliCode\engine -> C:\Users\27KM\KaliCode
export const ROOT = path.resolve(import.meta.dirname, "..");

const dataRoot = process.env.KALICODE_DATA || path.join(process.env.LOCALAPPDATA || os.homedir(), "KaliCode");
export const DATA_DIR = dataRoot;
export const LANE_DIR = path.join(DATA_DIR, "lane");
export const LOG_DIR = path.join(DATA_DIR, "logs");
export const JB_DIR = path.join(DATA_DIR, "jb");
export const STATE_FILE = path.join(DATA_DIR, "state.json");
export const SIDECAR_FILE = path.join(DATA_DIR, "sidecar.json");
export const ENGINE_LOG = path.join(LOG_DIR, "engine.log");
export const UI_DIR = path.join(ROOT, "app", "ui");

// Local ports — all bound to 127.0.0.1 only.
export const ENGINE_PORT = Number(process.env.KALICODE_PORT || 47800);
export const LANE_PORT = Number(process.env.KALICODE_LANE_PORT || 47801); // wireproxy HTTP proxy = the exit lane
export const SIDECAR_PORT = Number(process.env.KALICODE_SIDECAR_PORT || 47810); // private `opencode serve`
export const TOR_SOCKS_PORT = Number(process.env.KALICODE_TOR_SOCKS || 47805);
export const TOR_DIR = path.join(DATA_DIR, "tor");

// The OpenCode free-tier gateway (reverse-engineered; see docs/OPENCODE-FREE-TIER-RE.md)
export const GATEWAY = {
  chatUrl: "https://opencode.ai/inference/openai/v1/chat/completions",
  traceUrl: "https://www.cloudflare.com/cdn-cgi/trace",
  probeModel: process.env.KALICODE_PROBE_MODEL || "deepseek-v4.1-flash-free",
  authHeader: "Bearer public", // the provider catalog ships apiKey "public"
  userAgent: "opencode/2.6.7",
};

// Cloudflare WARP mobile/client registration API used for direct identity registration (warp-direct path).
// Endpoint hosts verified working from this bench on UDP :2408 with the shared WARP peer key:
// 162.159.192.1, 188.114.96-99.1 and 162.159.195.10 all answer (~200 ms via SIN). .193.1/.195.1/.204.1 and
// UDP :1701 time out from here, so the hunter rotates only the hosts in this list and ignores the
// endpoint the registration API suggests.
export const WARP = {
  regUrl: "https://api.cloudflareclient.com/v0a2158/reg",
  clientVersion: "a-6.11-2223",
  userAgent: "okhttp/3.12.1",
  lanePort: 2408,
  hosts: ["162.159.192.1", "188.114.96.1", "188.114.97.1", "188.114.98.1", "188.114.99.1", "162.159.195.10"],
};

export function firstExisting(paths) {
  for (const p of paths) {
    try {
      if (p && fs.existsSync(p)) return p;
    } catch {}
  }
  return null;
}

/** Locate the OpenCode CLI that KaliCode drives as its sidecar. */
export function findOpencode() {
  const home = os.homedir();
  return firstExisting([
    process.env.KALICODE_OPENCODE,
    path.join(process.env.APPDATA || path.join(home, "AppData", "Roaming"), "npm", "node_modules", "@opencode", "cli", "bin", "opencode.exe"),
    path.join(process.env.LOCALAPPDATA || "", "Programs", "OpenCode Infinite Rune", "opencode-cli.exe"),
    path.join(home, ".opencode", "bin", "opencode.exe"),
  ]);
}

export function findWireproxy() {
  return firstExisting([
    process.env.KALICODE_WIREPROXY,
    path.join(ROOT, "bin", "wireproxy.exe"),
    path.join(process.env.LOCALAPPDATA || "", "Programs", "OpenCode Infinite Rune", "resources", "bin", "wireproxy.exe"),
  ]);
}

/** Locate tor.exe (the Rune desktop bundles one; a system tor on PATH also works). */
export function findTor() {
  const local = process.env.LOCALAPPDATA || "";
  const candidates = [
    process.env.KALICODE_TOR,
    path.join(local, "Programs", "OpenCode Infinite Rune", "resources", "tor", "Tor", "tor.exe"),
    path.join(ROOT, "bin", "tor.exe"),
  ].filter(Boolean);
  for (const p of candidates) { try { if (fs.existsSync(p)) return p; } catch {} }
  for (const dir of String(process.env.PATH || "").split(path.delimiter)) {
    try { const p = path.join(dir, "tor.exe"); if (fs.existsSync(p)) return p; } catch {}
  }
  return null;
}

export function ensureDirs() {
  for (const d of [DATA_DIR, LANE_DIR, LOG_DIR, JB_DIR]) fs.mkdirSync(d, { recursive: true });
}

export function nowSec() {
  return Date.now() / 1000;
}
