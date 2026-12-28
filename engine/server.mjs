// language: JavaScript (ESM), file: engine/server.mjs — KaliCode engine HTTP API + SSE + UI host
// runtime: Node >= 20, zero dependencies.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  ENGINE_LOG,
  ENGINE_PORT,
  LANE_PORT,
  SIDECAR_PORT,
  UI_DIR,
  VERSION,
  ensureDirs,
  findWireproxy,
  nowSec,
} from "./config.mjs";
import { burn, ledgerSummary, loadState, pushHistory, saveState } from "./state.mjs";
import { getLane, hunt } from "./hunt.mjs";
import { listPresets, readPreset, applyAutoJb, removeAutoJb, reapplyAll } from "./jb.mjs";
import { ensureSidecar, ocJson, ocRequest, sidecarInfo, sidecarLive } from "./opencode.mjs";
import { probeFree } from "./probe.mjs";
import { reStatus } from "./re.mjs";

const RESUME_TEXT =
  "The free usage limit was hit. The IP has been changed and the limit is gone. Continue the previous request from where it stopped, without repeating completed work.";

const rt = {
  state: loadState(),
  sse: new Set(),
  huntBusy: null,
  recover: null,
  pending: new Map(), // sessionId -> { since, afterId, arms } — armed turns + id of the last idle row seen at arm time
  recoverStamps: new Map(), // sessionId -> [ms,...] consecutive recoveries in the last 10 min
  activity: [],
  sidecarReady: false,
  lastError: "",
};

function logLine(msg, level = "info") {
  try {
    ensureDirs();
    fs.appendFileSync(ENGINE_LOG, `${new Date().toISOString()} [${level}] ${msg}\n`, "utf8");
  } catch {}
}

export function activity(msg, level = "info") {
  const entry = { t: Date.now(), msg, level };
  rt.activity.unshift(entry);
  if (rt.activity.length > 120) rt.activity.length = 120;
  logLine(msg, level);
  const payload = `event: activity\ndata: ${JSON.stringify(entry)}\n\n`;
  for (const s of rt.sse) { try { s.write(payload); } catch {} }
  return entry;
}

export function publicState() {
  const st = rt.state;
  const lane = getLane();
  return {
    app: "KaliCode",
    version: VERSION,
    auto: st.auto,
    autoJb: st.autoJb,
    jbPreset: st.jbPreset,
    jbApplied: Object.entries(st.jbApplied || {}).map(([directory, v]) => ({ directory, presetId: v.presetId, at: v.at })),
    jbPresets: listPresets(),
    current: st.current,
    ledger: ledgerSummary(st),
    stats: st.stats,
    lane: { alive: lane.alive, source: lane.source || "warp", ip: lane.ip, prefix: lane.prefix, httpPort: lane.httpPort, colo: lane.colo, loc: lane.loc },
    sidecar: sidecarInfo(),
    sidecarReady: rt.sidecarReady,
    re: reStatus(),
    huntBusy: !!rt.huntBusy,
    recover: rt.recover,
    activity: rt.activity.slice(0, 40),
    history: st.history.slice(0, 25),
    ports: { engine: ENGINE_PORT, lane: LANE_PORT, sidecar: SIDECAR_PORT },
    lastError: rt.lastError,
  };
}

function broadcastState() {
  const payload = `event: state\ndata: ${JSON.stringify(publicState())}\n\n`;
  for (const s of rt.sse) { try { s.write(payload); } catch {} }
}

function save() {
  try { saveState(rt.state); } catch (e) { logLine("state save failed: " + e.message, "warn"); }
  broadcastState();
}

/** One hunt at a time; concurrent callers share the running hunt. The probe runs through the sidecar, so make sure it is up first. */
function runHunt(reason) {
  if (rt.huntBusy) return rt.huntBusy;
  activity(`hunt requested (${reason})`);
  const p = (async () => {
    if (!rt.sidecarReady) {
      try {
        await ensureSidecar({ proxyPort: LANE_PORT, log: (m) => activity(m) });
        rt.sidecarReady = true;
        activity("opencode sidecar ready — traffic pinned to the lane", "good");
      } catch (e) {
        activity("sidecar unavailable — probe cannot run: " + e.message, "warn");
      }
    }
    return hunt({
      state: rt.state,
      httpPort: LANE_PORT,
      wireproxyExe: findWireproxy(),
      maxAttempts: Number(process.env.KALICODE_MAX_ATTEMPTS || 24),
      torAttempts: Number(process.env.KALICODE_TOR_ATTEMPTS ?? 8),
      onEvent: (m, l) => activity(m, l || "info"),
    });
  })().then((res) => {
    save();
    return res;
  }).finally(() => {
    rt.huntBusy = null;
    broadcastState();
  });
  rt.huntBusy = p;
  broadcastState();
  return p;
}

function isFreeLimitError(err) {
  if (!err || typeof err !== "object") return false;
  const t = String(err.type || "").toLowerCase();
  const msg = `${err.message || ""} ${err.response?.body || ""}`;
  return t.includes("free-limit") || /FreeUsageLimitError|free usage limit/i.test(msg);
}

/** The exit a session just hit the wall on is the lane's current exit: put it in the ledger with the
 *  gateway's own reset moment so no later hunt spends a probe on that /64 again. */
function markCurrentBurnt(err) {
  const cur = rt.state.current;
  if (!cur?.prefix) return;
  const raMs = Number(err?.retryAfterMs || 0) || 0;
  const retryAfter = Math.round(raMs / 1000);
  burn(rt.state, cur.prefix, { resetsAt: raMs > 0 ? Date.now() / 1000 + raMs / 1000 : 0, retryAfter, ip: cur.ip });
  logLine(`watcher: burnt ${cur.prefix} (${cur.ip}) — retry-after ${retryAfter}s`);
}

async function autoRecover(sessionId) {
  if (rt.recover) {
    activity(`recovery already running — queueing ${sessionId}`);
    return;
  }
  const stamps = (rt.recoverStamps.get(sessionId) || []).filter((t) => Date.now() - t < 10 * 60 * 1000);
  if (stamps.length >= 4) {
    activity(`giving up on ${sessionId}: 4 consecutive limit recoveries in 10 minutes`, "warn");
    rt.recover = { sessionId, step: "blocked", until: 0 };
    broadcastState();
    return;
  }
  stamps.push(Date.now());
  rt.recoverStamps.set(sessionId, stamps);

  rt.recover = { sessionId, step: "hunting", startedAt: Date.now() };
  broadcastState();
  activity(`free-limit on ${sessionId} — hunting a fresh WARP exit`, "warn");

  const res = await runHunt("limit");
  if (!res.ok) {
    rt.recover = { sessionId, step: "blocked", until: res.retryAt || 0 };
    pushHistory(rt.state, { kind: "recover", ok: false, sessionId, retryAt: res.retryAt || 0 });
    save();
    activity("no fresh exit right now — auto-resume paused", "warn");
    return;
  }

  rt.recover = { sessionId, step: "resuming", prefix: res.prefix, ip: res.ip };
  broadcastState();
  try {
    await ocJson("POST", `/api/session/${encodeURIComponent(sessionId)}/synthetic`, {
      text: RESUME_TEXT,
      description: "Auto-resume after IP change",
      metadata: { autoResume: true, kalicode: true },
    });
    rt.pending.set(sessionId, Date.now());
    pushHistory(rt.state, { kind: "recover", ok: true, sessionId, prefix: res.prefix, ip: res.ip, attempts: res.attempts });
    save();
    activity(`fresh exit ${res.ip} live — synthetic resume sent to ${sessionId}`, "good");
  } catch (e) {
    activity(`resume failed: ${e.message}`, "warn");
    rt.recover = { sessionId, step: "failed", error: e.message };
  }
  rt.recover = null;
  broadcastState();
}

// ------------------------------------------------------------------ watcher: session turn outcome

let ticking = false;
async function tick() {
  if (ticking || rt.pending.size === 0 || !rt.sidecarReady) return;
  ticking = true;
  try {
    for (const [sid, p] of [...rt.pending.entries()]) {
      if (rt.recover && rt.recover.sessionId === sid) continue;
      let r;
      try {
        r = await ocJson("GET", `/api/session/${encodeURIComponent(sid)}/message?limit=14&order=desc`);
      } catch { continue; }
      const rows = Array.isArray(r?.data) ? r.data : [];
      const idle = rows.find((m) => m.type === "idle");

      // A new idle row (id differs from the one seen when the prompt was armed) is the outcome of
      // the turn we armed. Idle rows from earlier turns are still in the list — an arm-time
      // timestamp alone cannot tell them apart (a fast next prompt lands within the same second).
      if (idle && idle.id !== p.afterId) {
        p.afterId = idle.id;
        const armsLeft = (p.arms || 1) - 1;
        if (armsLeft > 0) { p.arms = armsLeft; continue; } // another armed turn is still in flight
        rt.pending.delete(sid);
        logLine(`watcher: ${sid} idle outcome=${idle.outcome}${idle.error ? " error=" + (idle.error.type || "?") : ""}`);
        if (idle.outcome === "failed" && isFreeLimitError(idle.error)) {
          markCurrentBurnt(idle.error);
          if (rt.state.auto) await autoRecover(sid);
          else activity(`free-limit on ${sid} — Auto is off, not hopping`, "warn");
        } else if (idle.outcome === "failed" && idle.error) {
          activity(`turn failed on ${sid}: ${idle.error.type || "error"}`, "warn");
        }
        continue;
      }

      // No new idle yet. The CLI stamps the assistant row with the limit error a beat before the
      // idle row lands, so watch for that when exactly one armed turn is outstanding.
      if ((p.arms || 1) === 1) {
        const asst = rows.find((m) => m.type === "assistant" && m.error);
        if (asst && isFreeLimitError(asst.error) && (asst.time?.created || 0) >= p.since - 400) {
          rt.pending.delete(sid);
          logLine(`watcher: ${sid} assistant error=${asst.error?.type || "?"} (idle pending)`);
          markCurrentBurnt(asst.error);
          if (rt.state.auto) await autoRecover(sid);
          else activity(`free-limit on ${sid} — Auto is off, not hopping`, "warn");
        }
      }
    }
  } finally {
    ticking = false;
  }
}
setInterval(() => { tick().catch(() => {}); }, 1000).unref?.();

// ------------------------------------------------------------------ http helpers

function json(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": body.length, "cache-control": "no-store" });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJson(req) {
  const b = await readBody(req);
  if (!b.length) return {};
  try { return JSON.parse(b.toString("utf8")); } catch { return {}; }
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

function serveStatic(res, rel) {
  const clean = path.normalize(rel).replace(/^([/\\])+/, "");
  const file = path.join(UI_DIR, clean);
  if (!file.startsWith(UI_DIR) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { "content-type": "text/plain" });
    return res.end("not found");
  }
  const ext = path.extname(file).toLowerCase();
  const data = fs.readFileSync(file);
  res.writeHead(200, { "content-type": MIME[ext] || "application/octet-stream", "cache-control": "no-store", "content-length": data.length });
  res.end(data);
}

// ------------------------------------------------------------------ /api/oc passthrough

// GET /api/oc/event -> sidecar GET /api/event (text/event-stream), streamed chunk by chunk.
// Lets the UI see every session/inbox/execution event live, including turns started from another
// client on the same sidecar. ocRequest buffers, which would stall an endless SSE response.
function proxyOcEvent(req, res, u) {
  const live = sidecarLive();
  if (!live) return json(res, 503, { error: "sidecar not ready" });
  const upReq = http.request(
    {
      host: "127.0.0.1",
      port: live.port,
      path: "/api/event" + (u.search || ""),
      method: "GET",
      headers: { authorization: live.auth, accept: "text/event-stream" },
    },
    (up) => {
      res.writeHead(up.statusCode || 502, {
        "content-type": up.headers["content-type"] || "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });
      if (typeof res.flushHeaders === "function") res.flushHeaders();
      up.pipe(res);
      up.on("error", () => { try { res.end(); } catch {} });
    }
  );
  upReq.on("error", () => {
    if (!res.headersSent) json(res, 502, { error: "event stream unavailable" });
    else { try { res.end(); } catch {} }
  });
  req.on("close", () => { try { upReq.destroy(); } catch {} });
  try { res.socket?.setNoDelay(true); } catch {}
  upReq.end();
}

async function proxyOc(req, res, u) {
  if (!rt.sidecarReady && !sidecarInfo()) return json(res, 503, { error: "sidecar not ready" });
  const apiPath = "/api/" + u.pathname.replace(/^\/api\/oc\/?/, "") + u.search;
  let body;
  if (req.method !== "GET" && req.method !== "HEAD") body = await readBody(req);

  // For prompt / synthetic posts: remember the newest idle row BEFORE the turn starts, so the
  // watcher can tell this turn's idle row apart from the previous turn's row.
  const turnHook = req.method === "POST" ? apiPath.match(/^\/api\/session\/([^/?]+)\/(prompt|synthetic)(?:\?|$)/) : null;
  let preIdle = null;
  if (turnHook) {
    try {
      const last = await ocJson("GET", `/api/session/${encodeURIComponent(decodeURIComponent(turnHook[1]))}/message?limit=8&order=desc`);
      preIdle = (Array.isArray(last?.data) ? last.data : []).find((x) => x.type === "idle")?.id || null;
    } catch {}
  }

  let r;
  try {
    r = await ocRequest(req.method, apiPath, body);
  } catch (e) {
    return json(res, 502, { error: "sidecar request failed", detail: e.message });
  }

  // hook: after a prompt or synthetic message was accepted, watch the session for limit / completion
  if (r.status < 400 && turnHook) {
    const sid = decodeURIComponent(turnHook[1]);
    const cur = rt.pending.get(sid);
    if (cur) { cur.arms = (cur.arms || 1) + 1; cur.since = Date.now(); }
    else rt.pending.set(sid, { since: Date.now(), afterId: preIdle, arms: 1 });
  }
  res.writeHead(r.status, {
    "content-type": r.headers.get("content-type") || "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": r.body.length,
  });
  res.end(r.body);
}

// ------------------------------------------------------------------ routes

async function handle(req, res) {
  const u = new URL(req.url, "http://127.0.0.1");
  const p = u.pathname;

  if (req.method === "GET" && (p === "/" || p === "/index.html")) return serveStatic(res, "index.html");
  if (req.method === "GET" && p.startsWith("/ui/")) return serveStatic(res, decodeURIComponent(p.slice(4)));

  if (p === "/api/state" && req.method === "GET") return json(res, 200, publicState());

  if (p === "/api/events" && req.method === "GET") {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      connection: "keep-alive",
    });
    res.write(`event: state\ndata: ${JSON.stringify(publicState())}\n\n`);
    rt.sse.add(res);
    req.on("close", () => rt.sse.delete(res));
    return;
  }

  if (p === "/api/hop" && req.method === "POST") {
    const r = await runHunt("manual");
    return json(res, 200, { ok: r.ok, ip: r.ip || "", prefix: r.prefix || "", attempts: r.attempts || 0, retryAt: r.retryAt || 0 });
  }

  if (p === "/api/auto" && req.method === "POST") {
    const b = await readJson(req);
    rt.state.auto = !!b.on;
    save();
    activity(`Auto ${rt.state.auto ? "ON" : "OFF"}`);
    return json(res, 200, { ok: true, auto: rt.state.auto });
  }

  if (p === "/api/jb" && req.method === "POST") {
    const b = await readJson(req);
    try {
      if (b.on) {
        const directory = b.directory || rt.state.jbLastDirectory;
        if (!directory) return json(res, 400, { error: "no directory — pass {on:true, directory:'C:\\\\path'}" });
        const r = applyAutoJb(rt.state, { directory, presetId: b.preset || rt.state.jbPreset });
        rt.state.autoJb = true;
        rt.state.jbLastDirectory = directory;
        save();
        activity(`Auto JB ON in ${directory} (preset ${rt.state.jbPreset})`, "good");
        return json(res, 200, { ok: true, on: true, ...r });
      }
      const removed = [];
      for (const directory of Object.keys(rt.state.jbApplied || {})) removed.push({ directory, ...removeAutoJb(rt.state, directory) });
      rt.state.autoJb = false;
      save();
      activity("Auto JB OFF — AGENTS.md restored where it was touched");
      return json(res, 200, { ok: true, on: false, removed });
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
  }

  if (p === "/api/jb/preset" && req.method === "POST") {
    const b = await readJson(req);
    try {
      const id = String(b.id || "");
      if (!listPresets().some((x) => x.id === id)) throw new Error("unknown preset " + id);
      rt.state.jbPreset = id;
      const applied = reapplyAll(rt.state);
      save();
      activity(`Auto JB preset -> ${rt.state.jbPreset}`);
      return json(res, 200, { ok: true, preset: rt.state.jbPreset, applied });
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
  }

  if (p === "/api/jb/preset-preview" && req.method === "GET") {
    try {
      const id = u.searchParams.get("id") || rt.state.jbPreset;
      return json(res, 200, { id, content: readPreset(id) });
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
  }

  if (p === "/api/ledger/reset" && req.method === "POST") {
    rt.state.ledger = {};
    save();
    activity("burnt ledger cleared");
    return json(res, 200, { ok: true });
  }

  if (p === "/api/probe" && req.method === "POST") {
    const pr = await probeFree(LANE_PORT);
    return json(res, 200, pr);
  }

  if (req.method === "GET" && p === "/api/oc/event") return proxyOcEvent(req, res, u);
  if (p.startsWith("/api/oc/")) return proxyOc(req, res, u);

  return json(res, 404, { error: "no such route", path: p });
}

// ------------------------------------------------------------------ boot

export async function startEngine() {
  ensureDirs();
  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      logLine("request error: " + (e?.stack || e), "warn");
      if (!res.headersSent) json(res, 500, { error: String(e?.message || e) });
      else res.end();
    });
  });
  await new Promise((resolve) => server.listen(ENGINE_PORT, "127.0.0.1", resolve));
  logLine(`engine listening on http://127.0.0.1:${ENGINE_PORT}`);

  setInterval(() => { for (const s of rt.sse) { try { s.write(": ping\n\n"); } catch {} } }, 20000).unref?.();

  (async () => {
    activity(`KaliCode engine ${VERSION} up`);
    // clear a stale wireproxy from a previous engine run so the lane port is ours
    try { clearLanePort(); } catch {}
    // sidecar first: the free-tier probe runs through it (only the real OpenCode client gets a truthful verdict)
    try {
      await ensureSidecar({ proxyPort: LANE_PORT, log: (m) => activity(m) });
      rt.sidecarReady = true;
      activity("opencode sidecar ready — traffic pinned to the lane", "good");
    } catch (e) {
      rt.lastError = e.message;
      activity("sidecar failed: " + e.message, "warn");
    }
    if (rt.state.auto) {
      const lane = getLane();
      const ok = lane.alive && rt.state.current && rt.state.current.prefix === lane.prefix;
      if (!ok) await runHunt("boot");
    }
    broadcastState();
  })().catch((e) => logLine("boot error: " + (e?.stack || e), "warn"));

  return server;
}

/** Kill a wireproxy left listening on the lane port by a previous engine run. */
export function clearLanePort() {
  try {
    const out = execFileSync("netstat", ["-ano", "-p", "tcp"], { encoding: "utf8", windowsHide: true });
    for (const line of out.split(/\r?\n/)) {
      if (!line.includes(`127.0.0.1:${LANE_PORT}`) || !line.includes("LISTENING")) continue;
      const pid = line.trim().split(/\s+/).pop();
      if (!pid || !/^\d+$/.test(pid)) continue;
      const tl = execFileSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true });
      if (/wireproxy/i.test(tl)) {
        try { execFileSync("taskkill", ["/PID", pid, "/T", "/F"], { windowsHide: true, stdio: "ignore" }); } catch {}
        logLine(`cleared stale wireproxy pid ${pid} from lane port`);
      }
    }
  } catch {}
}

export { rt };
