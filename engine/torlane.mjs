// language: JavaScript (ESM), file: engine/torlane.mjs — secondary exit lane: Tor exit sweep + local HTTP proxy bridge
// runtime: Node >= 20, zero dependencies (uses the Rune-bundled tor.exe when present).
//
// When the Cloudflare WARP pool comes back all-burnt, the hunter sweeps Tor exits as a second source.
// Every probe uses its own SOCKS username (IsolateSOCKSAuth) so Tor builds a fresh circuit and exit
// for it; a winning exit is then pinned behind a local HTTP CONNECT proxy on the lane port, so the
// OpenCode sidecar (HTTPS_PROXY) talks through Tor without knowing the difference.
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import tls from "node:tls";
import { spawn } from "node:child_process";
import { LOG_DIR, TOR_DIR, TOR_SOCKS_PORT } from "./config.mjs";
import { burn, isBurnt, noteSeen } from "./state.mjs";
import { killChild } from "./warp.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const st = {
  proc: null,
  booted: false,
  log: "",
  bridge: null,
  bridgePort: 0,
  bridgeSockets: new Set(), // live CONNECT pairs; destroyed on close so the sidecar must re-dial
  creds: null,
  exitIp: "",
  colo: "",
  since: 0,
};

export function torInfo() {
  return {
    torAlive: !!(st.proc && st.proc.exitCode === null),
    booted: st.booted,
    bridgeAlive: !!(st.bridge && st.bridge.listening),
    httpPort: st.bridgePort,
    exitIp: st.exitIp,
    colo: st.colo,
    since: st.since,
  };
}

export async function startTor(log = () => {}) {
  if (st.proc && st.proc.exitCode === null && st.booted) return;
  fs.mkdirSync(TOR_DIR, { recursive: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
  const torExe = (await import("./config.mjs")).findTor();
  if (!torExe) throw new Error("tor.exe not found (set KALICODE_TOR)");
  stopTor();
  st.log = "";
  st.booted = false;
  const args = [
    "--SocksPort", `127.0.0.1:${TOR_SOCKS_PORT} IsolateSOCKSAuth`,
    "--DataDirectory", TOR_DIR,
    "--MaxCircuitDirtiness", "1800",
    "--Log", "notice stderr",
  ];
  const proc = spawn(torExe, args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  st.proc = proc;
  proc.stderr.on("data", (c) => {
    st.log += c.toString();
    if (st.log.length > 40000) st.log = st.log.slice(-20000);
  });
  proc.once("exit", () => { if (st.proc === proc) { st.proc = null; st.booted = false; } });
  log("tor: bootstrapping…");
  const t0 = Date.now();
  while (Date.now() - t0 < 90000) {
    if (/Bootstrapped 100%/.test(st.log)) { st.booted = true; log(`tor: bootstrapped in ${((Date.now() - t0) / 1000).toFixed(1)}s`); return; }
    if (proc.exitCode !== null) throw new Error("tor exited early: " + st.log.slice(-300).replace(/\s+/g, " "));
    await sleep(250);
  }
  throw new Error("tor did not bootstrap in 90s: " + st.log.slice(-300).replace(/\s+/g, " "));
}

/** Close the HTTP bridge (and every tunnel it carries) so the sidecar has to re-connect. */
export function closeBridge() {
  for (const s of st.bridgeSockets) { try { s.destroy(); } catch {} }
  st.bridgeSockets.clear();
  const srv = st.bridge;
  st.bridge = null;
  st.bridgePort = 0;
  if (!srv) return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    const fin = () => { if (!done) { done = true; resolve(); } };
    try { srv.close(fin); } catch { fin(); }
    setTimeout(fin, 600).unref?.();
  });
}

/** Close the HTTP bridge and kill tor. */
export function stopTor() {
  closeBridge();
  if (st.proc) { try { killChild(st.proc); } catch {} st.proc = null; }
  st.booted = false;
  st.creds = null;
  st.exitIp = "";
  st.colo = "";
  st.since = 0;
}

// ------------------------------------------------------------------ SOCKS5 client (with user/pass isolation)

export function socksConnect(host, port, creds, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(TOR_SOCKS_PORT, "127.0.0.1");
    let done = false;
    const fail = (e) => { if (!done) { done = true; clearTimeout(timer); try { sock.destroy(); } catch {} reject(e); } };
    const timer = setTimeout(() => fail(new Error("socks timeout")), timeoutMs);
    let stage = 0;
    let buf = Buffer.alloc(0);
    sock.on("error", (e) => fail(new Error("socks: " + e.message)));
    sock.on("connect", () => sock.write(creds ? Buffer.from([5, 2, 0, 2]) : Buffer.from([5, 1, 0])));
    sock.on("data", function ondata(chunk) {
      buf = Buffer.concat([buf, chunk]);
      if (stage === 0) {
        if (buf.length < 2) return;
        const method = buf[1];
        buf = buf.subarray(2);
        if (method === 2 && creds) {
          const u = Buffer.from(creds, "utf8").subarray(0, 255);
          const p = Buffer.from("ch", "utf8");
          sock.write(Buffer.concat([Buffer.from([1, u.length]), u, Buffer.from([p.length]), p]));
          stage = 1;
        } else if (method === 0) {
          stage = 2;
        } else return fail(new Error("socks: no acceptable auth method (" + method + ")"));
      }
      if (stage === 1) {
        if (buf.length < 2) return;
        if (buf[1] !== 0) return fail(new Error("socks: auth rejected"));
        buf = buf.subarray(2);
        stage = 2;
      }
      if (stage === 2) {
        const hb = Buffer.from(host, "utf8");
        sock.write(Buffer.concat([Buffer.from([5, 1, 0, 3, hb.length]), hb, Buffer.from([port >> 8, port & 255])]));
        stage = 3;
      }
      if (stage === 3) {
        if (buf.length < 5) return;
        if (buf[1] !== 0) return fail(new Error("socks: connect failed (rep " + buf[1] + ")"));
        const atyp = buf[3];
        let need = 4 + 1;
        if (atyp === 1) need = 4 + 4 + 2;
        else if (atyp === 4) need = 4 + 16 + 2;
        else if (atyp === 3) need = 4 + 1 + buf[4] + 2;
        if (buf.length < need) return;
        done = true;
        clearTimeout(timer);
        sock.removeListener("data", ondata);
        resolve(sock);
      }
    });
  });
}

/** HTTPS request through a Tor SOCKS circuit identified by creds. */
export async function requestViaSocks(host, pathq, creds, { method = "GET", headers = {}, body = null, timeoutMs = 45000 } = {}) {
  const raw = await socksConnect(host, 443, creds, timeoutMs);
  return await new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, arg) => { if (settled) return; settled = true; clearTimeout(timer); try { raw.destroy(); } catch {} fn(arg); };
    const timer = setTimeout(() => done(reject, new Error("tor https timeout")), timeoutMs);
    const t = tls.connect({ socket: raw, servername: host, ALPNProtocols: ["http/1.1"], rejectUnauthorized: true });
    let buf = Buffer.alloc(0);
    t.on("error", (e) => done(reject, new Error("tor tls: " + e.message)));
    t.on("secureConnect", () => {
      const payload = body == null ? null : Buffer.from(typeof body === "string" ? body : JSON.stringify(body), "utf8");
      const h = { host, connection: "close", ...headers };
      if (payload) h["content-length"] = String(payload.length);
      let head = `${method} ${pathq} HTTP/1.1\r\n`;
      for (const [k, v] of Object.entries(h)) head += `${k}: ${v}\r\n`;
      head += "\r\n";
      t.write(head);
      if (payload) t.write(payload);
    });
    t.on("data", (c) => { buf = Buffer.concat([buf, c]); });
    t.on("end", () => {
      try {
        const sep = buf.indexOf("\r\n\r\n");
        if (sep < 0) throw new Error("incomplete response");
        const head = buf.subarray(0, sep).toString("latin1").split("\r\n");
        const status = Number((head[0].match(/^HTTP\/\d(?:\.\d)?\s+(\d+)/) || [])[1]);
        const hdrs = {};
        for (const l of head.slice(1)) { const i = l.indexOf(":"); if (i > 0) hdrs[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim(); }
        let b = buf.subarray(sep + 4);
        if ((hdrs["transfer-encoding"] || "").toLowerCase().includes("chunked")) {
          const out = [];
          let i = 0;
          while (i < b.length) {
            const e = b.indexOf("\r\n", i);
            if (e < 0) break;
            const sz = parseInt(b.subarray(i, e).toString("latin1").split(";")[0], 16);
            if (!Number.isFinite(sz) || !sz) break;
            out.push(b.subarray(e + 2, e + 2 + sz));
            i = e + 2 + sz + 2;
          }
          b = Buffer.concat(out);
        }
        done(resolve, { status, headers: hdrs, body: b });
      } catch (e) { done(reject, e); }
    });
  });
}

// ------------------------------------------------------------------ lane bridge: HTTP CONNECT -> pinned Tor circuit

/** Listen on 127.0.0.1:port as an HTTP proxy that forwards every CONNECT through the pinned Tor exit. */
export function startBridge(port, creds, log = () => {}) {
  return new Promise((resolve, reject) => {
    if (st.bridge) { try { st.bridge.close(); } catch {} st.bridge = null; }
    const srv = http.createServer((req, res) => {
      res.writeHead(405, { "content-type": "text/plain" });
      res.end("CONNECT only");
    });
    srv.on("connect", async (req, clientSock, head) => {
      const m = String(req.url || "").match(/^([^:]+):(\d+)$/);
      if (!m) { clientSock.end("HTTP/1.1 400 Bad Request\r\n\r\n"); return; }
      try {
        const upstream = await socksConnect(m[1], Number(m[2]), st.creds, 30000);
        st.bridgeSockets.add(clientSock);
        st.bridgeSockets.add(upstream);
        const drop = () => {
          st.bridgeSockets.delete(clientSock);
          st.bridgeSockets.delete(upstream);
          try { clientSock.destroy(); } catch {}
          try { upstream.destroy(); } catch {}
        };
        clientSock.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head && head.length) upstream.write(head);
        upstream.pipe(clientSock);
        clientSock.pipe(upstream);
        upstream.on("error", drop);
        clientSock.on("error", drop);
        upstream.on("close", drop);
        clientSock.on("close", drop);
      } catch {
        try { clientSock.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"); } catch {}
      }
    });
    srv.on("error", (e) => reject(e));
    srv.listen(port, "127.0.0.1", () => {
      st.bridge = srv;
      st.bridgePort = port;
      st.creds = creds;
      log(`tor: lane bridge listening on 127.0.0.1:${port} (exit ${st.exitIp})`);
      resolve(srv);
    });
  });
}

// ------------------------------------------------------------------ Tor exit sweep

/**
 * Sweep Tor exits for one the OpenCode free tier still answers. Each round uses a fresh SOCKS
 * credential, so Tor builds a brand-new circuit with a brand-new exit IP:
 *   1. read the round's exit IP from the Cloudflare trace through that circuit
 *   2. skip it when the ledger already knows it as burnt
 *   3. pin the circuit behind the lane bridge (127.0.0.1:lanePort) and call `probe()` — the caller
 *      injects the sidecar-session probe, the only trustworthy verdict (raw HTTPS is always 429)
 *   4. fresh => leave the bridge up and return; burnt => ledger + closeBridge, next round
 * A winning round leaves its bridge listening on lanePort so the sidecar can talk through it.
 * @returns {Promise<{ok:boolean, ip?:string, prefix?:string, colo?:string, creds?:string, attempts:number, retryAt?:number}>}
 */
export async function sweepTor({ state, maxExits = 8, lanePort = 0, probe = null, onEvent = () => {} }) {
  const emit = (m, l = "info") => { try { onEvent(m, l); } catch {} };
  if (!lanePort || typeof probe !== "function") throw new Error("sweepTor needs lanePort and a probe() callback");
  let attempts = 0;
  let earliest = 0;
  const tag = Date.now().toString(36);
  for (let round = 1; round <= maxExits; round++) {
    attempts++;
    const creds = `ch-${tag}-${round}`;
    let ip = "";
    let colo = "";
    try {
      const tr = await requestViaSocks("www.cloudflare.com", "/cdn-cgi/trace", creds, { headers: { "user-agent": "kalicode/1.0" }, timeoutMs: 25000 });
      const txt = tr.body.toString("utf8");
      ip = (txt.match(/^ip=(.+)$/m) || [])[1] || "";
      colo = (txt.match(/^colo=(.+)$/m) || [])[1] || "";
      ip = ip.trim();
      if (!ip) throw new Error("trace returned no ip");
    } catch (e) {
      emit(`tor #${round}: circuit failed (${e.message})`);
      await closeBridge();
      continue;
    }

    if (isBurnt(state, ip)) {
      state.stats.recycled = (state.stats.recycled || 0) + 1;
      noteSeen(state, ip);
      emit(`tor #${round}: recycled ${ip} (burnt, skipped)`);
      continue;
    }

    // pin this round's circuit behind the lane bridge; the sidecar probe goes through it
    try {
      st.exitIp = ip;
      st.colo = colo;
      await closeBridge();
      await startBridge(lanePort, creds, () => {});
    } catch (e) {
      emit(`tor #${round}: lane bridge failed on ${ip} (${e.message})`, "warn");
      noteSeen(state, ip);
      await closeBridge();
      continue;
    }

    const t0 = Date.now() / 1000;
    const pr = await probe();
    if (pr.verdict === "fresh") {
      noteSeen(state, ip);
      st.exitIp = ip;
      st.colo = colo;
      st.since = Date.now() / 1000;
      emit(`tor #${round}: FRESH ${ip} (${colo}) — sidecar probe answered`, "good");
      return { ok: true, ip, prefix: ip, colo, creds, attempts };
    }
    if (pr.verdict === "burnt") {
      const retryAfter = pr.retryAfter || 0;
      const resetsAt = pr.resetsAt || (retryAfter > 0 ? t0 + retryAfter : 0);
      burn(state, ip, { resetsAt, retryAfter });
      if (resetsAt && (!earliest || resetsAt < earliest)) earliest = resetsAt;
      emit(`tor #${round}: burnt ${ip} — provider.free-limit, reset in ${Math.round(retryAfter / 60)} min`);
      await closeBridge();
      continue;
    }
    noteSeen(state, ip);
    emit(`tor #${round}: inconclusive on ${ip} (${pr.error || pr.status || "probe unknown"})`, "warn");
    await closeBridge();
  }
  await closeBridge();
  return { ok: false, attempts, retryAt: earliest ? earliest * 1000 : 0 };
}
