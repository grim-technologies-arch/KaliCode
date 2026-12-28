// language: JavaScript (ESM), file: engine/proxyfetch.mjs — minimal HTTPS-over-CONNECT client for the lane proxy
// runtime: Node >= 20, zero dependencies. We cannot use global fetch here because it ignores HTTP(S)_PROXY.
import net from "node:net";
import tls from "node:tls";

function decodeChunked(buf) {
  const out = [];
  let i = 0;
  while (i < buf.length) {
    const lineEnd = buf.indexOf("\r\n", i);
    if (lineEnd < 0) break;
    const sizeLine = buf.subarray(i, lineEnd).toString("latin1").split(";")[0].trim();
    const size = parseInt(sizeLine, 16);
    if (!Number.isFinite(size) || size === 0) break;
    const start = lineEnd + 2;
    out.push(buf.subarray(start, start + size));
    i = start + size + 2;
  }
  return Buffer.concat(out);
}

function parseResponse(raw) {
  const sep = raw.indexOf("\r\n\r\n");
  if (sep < 0) throw new Error("incomplete HTTP response");
  const head = raw.subarray(0, sep).toString("latin1").split("\r\n");
  const statusLine = head.shift() || "";
  const m = statusLine.match(/^HTTP\/\d(?:\.\d)?\s+(\d{3})\s?(.*)$/);
  if (!m) throw new Error("bad status line: " + statusLine.slice(0, 80));
  const headers = {};
  for (const line of head) {
    const idx = line.indexOf(":");
    if (idx > 0) headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
  }
  let body = raw.subarray(sep + 4);
  if ((headers["transfer-encoding"] || "").toLowerCase().includes("chunked")) body = decodeChunked(body);
  return { status: Number(m[1]), statusText: m[2] || "", headers, body };
}

/**
 * Send one HTTP(S) request through an HTTP proxy (CONNECT tunnel for https).
 * @returns {Promise<{status:number, headers:Record<string,string>, body:Buffer}>}
 */
export function requestViaProxy(proxyPort, url, { method = "GET", headers = {}, body = null, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const host = u.hostname;
    const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
    const isTls = u.protocol === "https:";
    let settled = false;
    const sockets = [];
    const done = (fn, arg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const s of sockets) { try { s.destroy(); } catch {} }
      fn(arg);
    };
    const timer = setTimeout(() => done(reject, new Error(`timeout after ${timeoutMs}ms`)), timeoutMs);

    const sock = net.connect(proxyPort, "127.0.0.1");
    sockets.push(sock);
    sock.on("error", (e) => done(reject, new Error("proxy connect: " + e.message)));

    let stage = "connect"; // connect -> tls -> response
    let buf = Buffer.alloc(0);

    const sendRequest = (stream) => {
      const payload = body == null ? null : Buffer.isBuffer(body) ? body : Buffer.from(String(body), "utf8");
      const h = { host: u.host, connection: "close", ...headers };
      if (payload) h["content-length"] = String(payload.length);
      let head = `${method} ${u.pathname}${u.search} HTTP/1.1\r\n`;
      for (const [k, v] of Object.entries(h)) head += `${k}: ${v}\r\n`;
      head += "\r\n";
      stream.write(head);
      if (payload) stream.write(payload);
    };

    sock.on("connect", () => {
      if (!isTls) { stage = "response"; sendRequest(sock); return; }
      sock.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n\r\n`);
    });

    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (stage === "connect") {
        const sep = buf.indexOf("\r\n\r\n");
        if (sep < 0) return;
        const first = buf.subarray(0, sep).toString("latin1").split("\r\n")[0];
        buf = buf.subarray(sep + 4);
        if (!/^HTTP\/\d(?:\.\d)?\s+200/.test(first)) return done(reject, new Error("CONNECT rejected: " + first));
        stage = "tls";
        const t = tls.connect({ socket: sock, servername: host, ALPNProtocols: ["http/1.1"], rejectUnauthorized: true });
        sockets.push(t);
        t.on("error", (e) => done(reject, new Error("tls: " + e.message)));
        t.on("secureConnect", () => { stage = "response"; sendRequest(t); });
        t.on("data", (c) => {
          buf = Buffer.concat([buf, c]);
        });
        t.on("end", () => {
          try { done(resolve, parseResponse(buf)); } catch (e) { done(reject, e); }
        });
      } else if (stage === "response") {
        // handled by end event
      }
    });

    sock.on("end", () => {
      if (stage === "response") {
        try { done(resolve, parseResponse(buf)); } catch (e) { done(reject, e); }
      } else if (!settled) done(reject, new Error("proxy closed before response"));
    });
  });
}
