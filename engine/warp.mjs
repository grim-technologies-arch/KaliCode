// language: JavaScript (ESM), file: engine/warp.mjs — Cloudflare WARP identity brute-forcer (warp-direct path)
// runtime: Node >= 20, zero dependencies.
//
// Each POST to the WARP registration API mints a fresh anonymous identity (X25519 keypair, 172.16.0.2,
// a 2606:4700:110:XXXX::/64 interface address). We bring that identity up with wireproxy on the lane
// port and read the real egress address from Cloudflare's own trace endpoint. Every identity the
// gateway has not burnt is a candidate exit; the hunter decides which one wins.
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { LANE_DIR, LOG_DIR, WARP } from "./config.mjs";
import { requestViaProxy } from "./proxyfetch.mjs";

export function genKeypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("x25519");
  const pubRaw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const privRaw = privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32);
  return { pubB64: Buffer.from(pubRaw).toString("base64"), privB64: Buffer.from(privRaw).toString("base64") };
}

/**
 * Mint a new anonymous WARP identity. Returns the fields needed to open a tunnel.
 * viaPort > 0 sends the registration through the lane proxy (a live WARP tunnel) instead of the
 * real IP — the registration API rate-limits per source IP (6 quick calls, then 429 retry-after ~48s),
 * so chaining registrations through the previous tunnel keeps the hunt going without waits.
 */
export async function registerIdentity({ timeoutMs = 15000, viaPort = 0 } = {}) {
  const { pubB64, privB64 } = genKeypair();
  const payload = JSON.stringify({
    key: pubB64,
    install_id: "",
    fcm_token: "",
    tos: "2021-01-01T00:00:00.000Z",
    model: "PC",
    type: "Windows",
    locale: "en_US",
  });
  const headers = {
    "content-type": "application/json",
    "user-agent": WARP.userAgent,
    "cf-client-version": WARP.clientVersion,
  };
  let status, text, hdrs;
  if (viaPort) {
    const res = await requestViaProxy(viaPort, WARP.regUrl, { method: "POST", headers, body: payload, timeoutMs });
    status = res.status;
    hdrs = res.headers;
    text = res.body.toString("utf8");
  } else {
    const res = await fetch(WARP.regUrl, { method: "POST", headers, body: payload, signal: AbortSignal.timeout(timeoutMs) });
    status = res.status;
    hdrs = { "retry-after": res.headers.get("retry-after") || "" };
    text = await res.text();
  }
  if (status !== 200) {
    const err = new Error(`warp reg HTTP ${status}: ${text.replace(/\s+/g, " ").slice(0, 120)}`);
    err.status = status;
    err.retryAfter = Number(hdrs["retry-after"] || 0) || 0;
    throw err;
  }
  let j;
  try { j = JSON.parse(text); } catch { throw new Error("warp reg: non-JSON response"); }
  const peer = j?.config?.peers?.[0];
  const iface = j?.config?.interface?.addresses || {};
  if (!peer?.public_key || !iface.v6 || !iface.v4) throw new Error("warp reg: incomplete config");
  const epV4 = String(peer.endpoint?.v4 || "").split(":")[0];
  const epHost = epV4 || "162.159.192.1";
  return {
    accountId: j.account?.id || j.id || "",
    license: j.account?.license || "",
    privateKey: privB64,
    publicKey: pubB64,
    peerKey: peer.public_key,
    address4: iface.v4,
    address6: iface.v6,
    endpointHost: epHost,
    ports: Array.isArray(peer.endpoint?.ports) && peer.endpoint.ports.length ? peer.endpoint.ports : WARP.preferPorts,
    registeredAt: Date.now(),
  };
}

export function writeLaneConf(identity, port, httpPort, fileName = "warp.conf") {
  fs.mkdirSync(LANE_DIR, { recursive: true });
  const conf = `# KaliCode lane — WARP identity ${identity.accountId || ""} — ${new Date(identity.registeredAt || Date.now()).toISOString()}
[Interface]
Address = ${identity.address4}/32, ${identity.address6}/128
PrivateKey = ${identity.privateKey}
DNS = 1.1.1.1

[Peer]
PublicKey = ${identity.peerKey}
Endpoint = ${identity.endpointHost}:${port}
AllowedIPs = 0.0.0.0/0, ::/0

[HTTP]
BindAddress = 127.0.0.1:${httpPort}
`;
  const confPath = path.join(LANE_DIR, fileName);
  fs.writeFileSync(confPath, conf, "utf8");
  return confPath;
}

export function spawnWireproxy(wireproxyExe, confPath) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  const logPath = path.join(LOG_DIR, "wireproxy.log");
  const fd = fs.openSync(logPath, "w");
  const child = spawn(wireproxyExe, ["-c", confPath], {
    stdio: ["ignore", fd, fd],
    windowsHide: true,
  });
  child._logPath = logPath;
  return child;
}

export function killChild(child) {
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    child.once("exit", finish);
    try { child.kill(); } catch { finish(); }
    setTimeout(() => {
      try { spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); } catch {}
      setTimeout(finish, 150);
    }, 400);
  });
}

export function waitPort(port, timeoutMs = 4000) {
  const started = Date.now();
  return new Promise((resolve) => {
    const tryOnce = () => {
      if (Date.now() - started > timeoutMs) return resolve(false);
      const s = net.connect(port, "127.0.0.1");
      s.setTimeout(300);
      s.once("connect", () => { s.destroy(); resolve(true); });
      s.once("error", () => { s.destroy(); setTimeout(tryOnce, 90); });
      s.once("timeout", () => { s.destroy(); setTimeout(tryOnce, 90); });
    };
    tryOnce();
  });
}

/** Read the Cloudflare trace through the lane proxy: { ip, colo, loc, warp }. */
export async function laneTrace(httpPort, timeoutMs = 9000) {
  const res = await requestViaProxy(httpPort, "https://www.cloudflare.com/cdn-cgi/trace", {
    headers: { "user-agent": "kalicode/1.0" },
    timeoutMs,
  });
  const text = res.body.toString("utf8");
  const pick = (k) => (text.match(new RegExp("^" + k + "=(.+)$", "m")) || [])[1] || "";
  const ip = pick("ip");
  if (!ip) throw new Error("trace: no ip field (HTTP " + res.status + ")");
  return { ip, colo: pick("colo"), loc: pick("loc"), warp: pick("warp") };
}

/** Expand an IPv6 address (any compression) into 8 lowercase hextets. */
export function expandV6(ip) {
  let s = String(ip).trim().toLowerCase();
  if (s.startsWith("[") && s.endsWith("]")) s = s.slice(1, -1);
  s = s.split("%")[0];
  const halves = s.split("::");
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length > 1 && halves[1] ? halves[1].split(":") : [];
  const fill = 8 - left.length - right.length;
  if (halves.length === 1 && left.length !== 8) throw new Error("not ipv6: " + ip);
  if (fill < 0) throw new Error("not ipv6: " + ip);
  return [...left, ...Array(fill).fill("0"), ...right].map((h) => h || "0");
}

/** The key the gateway buckets on: the /64 prefix for IPv6, the exact address for IPv4. */
export function egressPrefix(ip) {
  if (!ip) return "";
  if (!ip.includes(":")) return ip;
  const g = expandV6(ip);
  return g.slice(0, 4).map((h) => h.replace(/^0+(?=.)/, "")).join(":") + "::";
}
