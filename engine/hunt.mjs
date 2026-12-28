// language: JavaScript (ESM), file: engine/hunt.mjs — the exit hunter: WARP identity -> egress /64 -> ledger -> probe
// runtime: Node >= 20, zero dependencies.
//
// This is the "brute force Cloudflare until it hands over an exit that was never hit" loop:
//   1. mint a new anonymous WARP identity (Cloudflare registration API)
//   2. bring it up with wireproxy on the lane port and read the real egress from the trace
//   3. if the /64 is in the burnt ledger, throw the identity away before spending a probe on it
//   4. otherwise probe THROUGH THE SIDECAR (probe.mjs): the free gateway only answers the real
//      OpenCode client; a raw HTTPS request reads every exit as burnt. One probe session prompt:
//      succeeded => winner (lane stays up); provider.free-limit + retryAfterMs => burn the /64 with
//      its reset time; anything else => inconclusive, keep going
//   5. repeat up to maxAttempts; if the whole WARP pool is dry, sweep Tor exits (fresh circuit per
//      round, each one pinned behind the lane bridge and probed through the sidecar)
//   6. if nothing is fresh anywhere, report the earliest reset moment from the ledger
//
// Registration API rate-limits the real IP (429 + retry-after after ~6 quick calls). To brute-force
// without waiting, each next identity is minted THROUGH the previous tunnel (a different source IP
// every time), so the 429 is never hit after the first identity. A copy of the last working tunnel
// config (regger.conf) is kept so even a cold start can bootstrap through a saved exit.
import fs from "node:fs";
import path from "node:path";
import { LANE_DIR, WARP, nowSec } from "./config.mjs";
import { probeFree } from "./probe.mjs";
import { burn, isBurnt, ledgerSummary, noteSeen, pushHistory, saveState } from "./state.mjs";
import { startTor, stopTor, sweepTor, torInfo } from "./torlane.mjs";
import {
  egressPrefix,
  killChild,
  laneTrace,
  registerIdentity,
  spawnWireproxy,
  waitPort,
  writeLaneConf,
} from "./warp.mjs";

const lane = { child: null, identity: null, ip: "", prefix: "", colo: "", loc: "", at: 0, httpPort: 0 };

export function getLane() {
  const t = torInfo();
  if (t.bridgeAlive) {
    return { alive: true, source: "tor", ip: t.exitIp, prefix: t.exitIp, colo: t.colo, loc: "", httpPort: t.httpPort, at: t.since };
  }
  return { ...lane, source: "warp", alive: !!(lane.child && lane.child.exitCode === null) };
}

export async function stopLane() {
  const c = lane.child;
  lane.child = null;
  lane.httpPort = 0;
  if (c) await killChild(c);
}

/** Stop whichever lane is live (wireproxy or the Tor bridge). */
export async function stopAnyLane() {
  await stopLane();
  try { stopTor(); } catch {}
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Hunt for a fresh exit. Keeps the winning lane alive on httpPort (wireproxy or Tor bridge).
 * @param {{state:object, httpPort:number, wireproxyExe:string, maxAttempts?:number, torAttempts?:number, onEvent?:(msg:string, level?:string)=>void}} opts
 */
export async function hunt({ state, httpPort, wireproxyExe, maxAttempts = 24, torAttempts = 8, onEvent = () => {} }) {
  const log = [];
  const emit = (msg, level = "info") => {
    log.push({ t: Date.now(), level, msg });
    try { onEvent(msg, level); } catch {}
  };
  const started = Date.now() / 1000;
  state.stats.hunts = (state.stats.hunts || 0) + 1;
  state.stats.lastHuntAt = started;

  const reggerConf = path.join(LANE_DIR, "regger.conf");

  /** Mint an identity through a saved working tunnel when the real IP is 429'd by the registration API. */
  async function mintViaSavedTunnel() {
    let conf = reggerConf;
    if (!fs.existsSync(conf)) conf = path.join(LANE_DIR, "warp.conf");
    if (!fs.existsSync(conf)) return null;
    const child = spawnWireproxy(wireproxyExe, conf);
    try {
      const up = await waitPort(httpPort, 3500);
      if (!up) throw new Error("saved tunnel did not open the lane port");
      return await registerIdentity({ viaPort: httpPort, timeoutMs: 20000 });
    } finally {
      await killChild(child);
    }
  }

  /** Mint the next identity through the live lane (source IP = current WARP exit, never rate-limited). */
  async function mintViaLane(port) {
    try {
      return await registerIdentity({ viaPort: port, timeoutMs: 20000 });
    } catch (e) {
      emit(`register-through-lane failed: ${e.message}`, "warn");
      return null;
    }
  }

  await stopAnyLane();
  emit(`hunt started — want a fresh exit, ledger has ${ledgerSummary(state).burntNow} blocked /64(s)`);

  let pendingIdentity = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    state.stats.attempts = (state.stats.attempts || 0) + 1;
    await stopLane();

    let identity = pendingIdentity;
    pendingIdentity = null;
    if (!identity) {
      try {
        identity = await registerIdentity();
      } catch (e) {
        if (e.status === 429) {
          emit(`#${attempt} direct registration rate-limited (retry-after ${e.retryAfter || "?"}s) — minting through a saved WARP tunnel`);
          try { identity = await mintViaSavedTunnel(); } catch (e2) { emit(`saved-tunnel registration failed: ${e2.message}`, "warn"); }
          if (!identity) {
            const wait = Math.max(5, Math.min(e.retryAfter || 45, 70));
            emit(`#${attempt} no saved tunnel — waiting ${wait}s for the registration limit`);
            await sleep(wait * 1000);
            try { identity = await registerIdentity(); }
            catch (e3) { emit(`#${attempt} registration failed: ${e3.message}`, "warn"); continue; }
          }
        } else {
          emit(`#${attempt} registration failed: ${e.message}`, "warn");
          await sleep(350);
          continue;
        }
      }
    }

    // Rotate over the endpoint hosts that actually answer from this bench (UDP :2408 only).
    const epHost = WARP.hosts[(attempt - 1) % WARP.hosts.length];
    let confPath;
    try {
      confPath = writeLaneConf({ ...identity, endpointHost: epHost }, WARP.lanePort, httpPort);
    } catch (e) {
      emit(`#${attempt} conf write failed: ${e.message}`, "warn");
      continue;
    }
    const child = spawnWireproxy(wireproxyExe, confPath);
    lane.child = child;
    lane.identity = identity;
    lane.httpPort = httpPort;

    const up = await waitPort(httpPort, 4200);
    if (!up) {
      emit(`#${attempt} wireproxy did not open the lane port — retrying the same identity on the next host`, "warn");
      pendingIdentity = identity;
      await stopLane();
      continue;
    }

    let tr = null;
    for (let t = 0; t < 2 && !tr; t++) {
      try {
        tr = await laneTrace(httpPort, t === 0 ? 8000 : 10000);
      } catch (e) {
        if (t === 1 && attempt % 6 === 0) emit(`#${attempt} tunnel gave no trace on ${epHost}`);
        else await sleep(300);
      }
    }
    if (!tr) {
      pendingIdentity = identity;
      await stopLane();
      state.stats.noRoute = (state.stats.noRoute || 0) + 1;
      if (state.stats.noRoute % 4 === 0) emit(`#${attempt} no route yet through ${epHost} — still hunting`);
      continue;
    }

    const prefix = egressPrefix(tr.ip);
    lane.ip = tr.ip;
    lane.prefix = prefix;
    lane.colo = tr.colo;
    lane.loc = tr.loc;
    lane.at = nowSec();
    try { fs.copyFileSync(confPath, reggerConf); } catch {}

    if (isBurnt(state, prefix)) {
      state.stats.recycled = (state.stats.recycled || 0) + 1;
      noteSeen(state, prefix, tr.ip);
      emit(`#${attempt} recycled ${prefix} (already burnt — skipped, not probed)`);
      pendingIdentity = await mintViaLane(httpPort);
      await stopLane();
      continue;
    }

    let pr = await probeFree(httpPort);
    if (pr.verdict === "unknown") {
      // one retry before giving up on this identity
      await sleep(250);
      pr = await probeFree(httpPort);
    }

    if (pr.verdict === "fresh") {
      noteSeen(state, prefix, tr.ip);
      state.stats.fresh = (state.stats.fresh || 0) + 1;
      state.stats.lastOkAt = nowSec();
      state.current = { ip: tr.ip, prefix, colo: tr.colo, loc: tr.loc, since: nowSec(), accountId: identity.accountId, source: "warp" };
      pushHistory(state, { kind: "hunt", ok: true, prefix, ip: tr.ip, attempts: attempt, ms: Math.round(Date.now() - started * 1000), source: "warp-direct" });
      saveState(state);
      emit(`#${attempt} FRESH ${tr.ip} — gateway answered, lane is live on :${httpPort}`, "good");
      return { ok: true, ip: tr.ip, prefix, colo: tr.colo, loc: tr.loc, attempts: attempt, source: "warp", log, laneHttpPort: httpPort };
    }

    if (pr.verdict === "burnt") {
      burn(state, prefix, { resetsAt: pr.resetsAt, retryAfter: pr.retryAfter, ip: tr.ip });
      pushHistory(state, { kind: "probe", ok: false, prefix, ip: tr.ip, retryAfter: pr.retryAfter, resetsAt: pr.resetsAt });
      emit(`#${attempt} burnt ${prefix} — probe session got provider.free-limit, reset in ${Math.round(pr.retryAfter / 60)} min`);
      saveState(state);
      pendingIdentity = await mintViaLane(httpPort);
      await stopLane();
      continue;
    }

    emit(`#${attempt} probe inconclusive on ${prefix}: ${pr.error || pr.status}`, "warn");
    pendingIdentity = await mintViaLane(httpPort);
    await stopLane();
  }

  await stopLane();

  // ---- second source: Tor exit sweep (fresh SOCKS credential per round => fresh circuit + exit).
  // Each round is pinned behind the lane bridge and probed through the sidecar; a winning round
  // leaves its bridge listening on the lane port, so no second confirmation probe is needed.
  let torRetry = 0;
  if (torAttempts > 0) {
    try {
      emit(`WARP pool dry after ${maxAttempts} attempts — sweeping Tor exits (up to ${torAttempts})`);
      await startTor(emit);
      const tr = await sweepTor({ state, maxExits: torAttempts, lanePort: httpPort, probe: () => probeFree(httpPort), onEvent: emit });
      if (tr.ok) {
        state.stats.attempts = (state.stats.attempts || 0) + tr.attempts;
        state.stats.fresh = (state.stats.fresh || 0) + 1;
        state.stats.lastOkAt = nowSec();
        state.current = { ip: tr.ip, prefix: tr.ip, colo: tr.colo, loc: "", since: nowSec(), source: "tor" };
        pushHistory(state, { kind: "hunt", ok: true, prefix: tr.ip, ip: tr.ip, attempts: tr.attempts, source: "tor", ms: Math.round(Date.now() - started * 1000) });
        saveState(state);
        emit(`tor lane FRESH ${tr.ip} — bridge live on :${httpPort}`, "good");
        return { ok: true, ip: tr.ip, prefix: tr.ip, colo: tr.colo, loc: "", attempts: maxAttempts + tr.attempts, source: "tor", log, laneHttpPort: httpPort };
      }
      torRetry = tr.retryAt || 0;
      stopTor();
    } catch (e) {
      emit("tor sweep aborted: " + e.message, "warn");
      stopTor();
    }
  }

  const sum = ledgerSummary(state);
  if (torRetry && (!sum.earliestReset || torRetry < sum.earliestReset)) sum.earliestReset = torRetry;
  pushHistory(state, { kind: "hunt", ok: false, attempts: maxAttempts, retryAt: sum.earliestReset || 0 });
  saveState(state);
  emit(`no fresh exit (${maxAttempts} WARP + ${torAttempts} Tor)${sum.earliestReset ? ` — earliest reset ${new Date(sum.earliestReset).toLocaleTimeString()}` : ""}`, "warn");
  return { ok: false, attempts: maxAttempts, retryAt: sum.earliestReset || 0, log };
}
