// language: JavaScript (ESM), file: engine/state.mjs — persistent state + burnt-exit ledger
// runtime: Node >= 20, zero dependencies.
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, STATE_FILE, ensureDirs, nowSec } from "./config.mjs";

const DEFAULTS = {
  version: 1,
  auto: true,
  autoJb: false,
  jbPreset: "kalicode-core",
  jbApplied: {}, // directory -> { presetId, backup, at }
  current: null, // { ip, prefix, since, accountId }
  ledger: {}, // prefix -> { first, last, hits, burntAt, resetsAt, retryAfter, ip }
  stats: { hunts: 0, attempts: 0, fresh: 0, burnt: 0, recycled: 0, noRoute: 0, lastHuntAt: 0, lastOkAt: 0 },
  history: [], // newest first, capped
  seededOpenhop: false,
};

export function loadState() {
  ensureDirs();
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    return { ...structuredClone(DEFAULTS), ...raw, stats: { ...DEFAULTS.stats, ...(raw.stats || {}) } };
  } catch {
    return structuredClone(DEFAULTS);
  }
}

export function saveState(state) {
  ensureDirs();
  const tmp = path.join(DATA_DIR, `state.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
  fs.renameSync(tmp, STATE_FILE);
}

/** True when the ledger says this exit is still inside its quota wall. */
export function isBurnt(state, prefix, now = nowSec()) {
  const e = state.ledger[prefix];
  return !!(e && e.resetsAt && e.resetsAt > now);
}

export function noteSeen(state, prefix, ip, now = nowSec()) {
  const e = state.ledger[prefix] || (state.ledger[prefix] = { first: now, hits: 0 });
  e.first ||= now;
  e.last = now;
  e.hits = (e.hits || 0) + 1;
  if (ip) e.ip = ip;
  return e;
}

export function burn(state, prefix, { resetsAt, retryAfter, ip } = {}, now = nowSec()) {
  const e = noteSeen(state, prefix, ip, now);
  e.burntAt = now;
  e.resetsAt = resetsAt || 0;
  e.retryAfter = retryAfter || 0;
  state.stats.burnt = (state.stats.burnt || 0) + 1;
  return e;
}

export function pushHistory(state, entry) {
  state.history.unshift({ t: Date.now(), ...entry });
  if (state.history.length > 80) state.history.length = 80;
}

export function ledgerSummary(state, now = nowSec()) {
  const nowMs = now * 1000;
  let burntNow = 0;
  let earliest = 0;
  for (const [prefix, e] of Object.entries(state.ledger)) {
    if (e.resetsAt && e.resetsAt > now) {
      burntNow++;
      if (!earliest || e.resetsAt < earliest) earliest = e.resetsAt;
    }
  }
  return {
    total: Object.keys(state.ledger).length,
    burntNow,
    earliestReset: earliest ? earliest * 1000 : 0,
    currentBurnt: state.current ? isBurnt(state, state.current.prefix, now) : false,
  };
}

/**
 * One-time import of the burnt /64 blocks openhop (the previous tool on this bench) already collected.
 * Only entries whose reset moment is still in the future are carried over — earlier burns have expired.
 */
export function seedFromOpenhop(state) {
  if (state.seededOpenhop) return 0;
  state.seededOpenhop = true;
  try {
    const p = path.join(process.env.LOCALAPPDATA || "", "openhop", "guard", "state.json");
    const old = JSON.parse(fs.readFileSync(p, "utf8"));
    const now = nowSec();
    let n = 0;
    for (const [prefix, until] of Object.entries(old.burnt_until || {})) {
      if (typeof until === "number" && until > now + 60) {
        burn(state, prefix, { resetsAt: until, retryAfter: Math.round(until - now) }, now);
        n++;
      }
    }
    return n;
  } catch {
    return 0;
  }
}
