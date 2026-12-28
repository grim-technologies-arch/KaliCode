// language: JavaScript (ESM), file: engine/opencode.mjs — private OpenCode sidecar manager
// runtime: Node >= 20, zero dependencies.
//
// KaliCode drives its own `opencode serve` child (the v2 API + web server, v2.6.x). The child is
// started with HTTP(S)_PROXY pointed at the lane (127.0.0.1:LANE_PORT), so every model request the
// engine makes leaves through the WARP exit the hunter picked — never through the real IP.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { SIDECAR_FILE, SIDECAR_PORT, findOpencode } from "./config.mjs";
import { applyReEnv, reStamp, reStatus } from "./re.mjs";

let sidecar = null; // { proc, pid, port, password, auth, startedAt }

export function sidecarInfo() {
  if (!sidecar) return null;
  return { pid: sidecar.pid, port: sidecar.port, startedAt: sidecar.startedAt };
}

/** Live sidecar port + auth header for streaming proxies (GET /api/event). */
export function sidecarLive() {
  return sidecar ? { port: sidecar.port, auth: sidecar.auth } : null;
}

function isPidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function basicAuth(password) {
  return "Basic " + Buffer.from(`opencode:${password}`).toString("base64");
}

async function pingSidecar(port, auth) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/info`, { headers: { authorization: auth }, signal: AbortSignal.timeout(2500) });
    return r.ok;
  } catch { return false; }
}

/** Reuse a live sidecar recorded in sidecar.json (e.g. after an engine restart), else start a new one. */
export async function ensureSidecar({ port = SIDECAR_PORT, proxyPort, log = () => {} } = {}) {
  if (sidecar && isPidAlive(sidecar.pid) && (await pingSidecar(sidecar.port, sidecar.auth))) return sidecar;

  const stamp = reStamp();
  try {
    const saved = JSON.parse(fs.readFileSync(SIDECAR_FILE, "utf8"));
    if (saved?.pid && saved?.password && isPidAlive(saved.pid)) {
      const auth = basicAuth(saved.password);
      if (saved.reStamp === stamp && (await pingSidecar(saved.port, auth))) {
        sidecar = { proc: null, pid: saved.pid, port: saved.port, password: saved.password, auth, startedAt: saved.startedAt || Date.now() };
        log(`reusing sidecar pid ${saved.pid} on :${saved.port}`);
        return sidecar;
      }
      // A live sidecar started without the current RE bundle (old build or edited assets) is
      // replaced so every new session gets the built-in instructions and skills.
      log(`sidecar pid ${saved.pid} is stale (RE stamp ${saved.reStamp || "none"} != ${stamp}) — restarting`);
      try { spawn("taskkill", ["/pid", String(saved.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); } catch {}
      try { fs.unlinkSync(SIDECAR_FILE); } catch {}
      await new Promise((r) => setTimeout(r, 600));
    }
  } catch {}

  const exe = findOpencode();
  if (!exe) throw new Error("opencode CLI not found (set KALICODE_OPENCODE)");
  const proxy = `http://127.0.0.1:${proxyPort}`;
  const baseEnv = {
    ...process.env,
    HTTP_PROXY: proxy,
    HTTPS_PROXY: proxy,
    http_proxy: proxy,
    https_proxy: proxy,
    NO_PROXY: "127.0.0.1,localhost,::1",
    no_proxy: "127.0.0.1,localhost,::1",
  };
  // RE specialization: one extra OpenCode config document appended after the operator's config.
  const env = applyReEnv(baseEnv);
  const re = reStatus({ fresh: true });

  log(`spawning opencode serve on :${port} with lane proxy :${proxyPort} (RE specialization: ${re.skillCount} skills via ${re.injected})`);
  const proc = spawn(exe, ["serve", "--hostname", "127.0.0.1", "--port", String(port)], {
    env,
    cwd: os.homedir(),
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  const password = await new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error("sidecar did not report a password in 45s")), 45000);
    const feed = (chunk) => {
      buf += chunk.toString();
      const m = buf.match(/server password\s+(\S+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    };
    proc.stdout.on("data", feed);
    proc.stderr.on("data", feed);
    proc.once("exit", (code) => { clearTimeout(timer); reject(new Error("sidecar exited early (code " + code + ")")); });
  }).catch((e) => { try { proc.kill(); } catch {} throw e; });

  proc.stdout.resume();
  proc.stderr.resume();
  sidecar = { proc, pid: proc.pid, port, password, auth: basicAuth(password), startedAt: Date.now() };
  fs.writeFileSync(SIDECAR_FILE, JSON.stringify({ pid: proc.pid, port, password, startedAt: sidecar.startedAt, reStamp: stamp }), "utf8");

  // wait until the API answers
  for (let i = 0; i < 40; i++) {
    if (await pingSidecar(port, sidecar.auth)) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  log(`sidecar ready pid ${proc.pid} on :${port}`);
  return sidecar;
}

export function stopSidecar() {
  if (!sidecar) return;
  const pid = sidecar.pid;
  try { spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); } catch {}
  sidecar = null;
  try { fs.unlinkSync(SIDECAR_FILE); } catch {}
}

/** Raw request against the sidecar API. body is a Buffer/string/Uint8Array or undefined. */
export async function ocRequest(method, apiPath, body, { timeoutMs = 90000, headers = {} } = {}) {
  if (!sidecar) throw new Error("sidecar not running");
  const h = { authorization: sidecar.auth, ...headers };
  let payload;
  if (body !== undefined && body !== null) {
    payload = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
    if (!h["content-type"]) h["content-type"] = "application/json";
  }
  const r = await fetch(`http://127.0.0.1:${sidecar.port}${apiPath}`, {
    method,
    headers: h,
    body: method === "GET" || method === "HEAD" ? undefined : payload,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const buf = Buffer.from(await r.arrayBuffer());
  return { status: r.status, headers: r.headers, body: buf };
}

export async function ocJson(method, apiPath, body) {
  const r = await ocRequest(method, apiPath, body);
  let j = null;
  try { j = JSON.parse(r.body.toString("utf8")); } catch {}
  if (r.status >= 400) throw new Error(`opencode ${method} ${apiPath} -> HTTP ${r.status}: ${r.body.toString("utf8").slice(0, 200)}`);
  return j;
}
