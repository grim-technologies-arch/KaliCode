#!/usr/bin/env node
// language: JavaScript (ESM), file: engine/kalicode.mjs — KaliCode CLI entry
// runtime: Node >= 20, zero dependencies.  usage: node engine/kalicode.mjs <command> [args]
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  APP,
  DATA_DIR,
  ENGINE_PORT,
  GATEWAY,
  LANE_PORT,
  ROOT,
  SIDECAR_PORT,
  VERSION,
  ensureDirs,
  findOpencode,
  findWireproxy,
  nowSec,
} from "./config.mjs";
import { ledgerSummary, loadState, saveState } from "./state.mjs";
import { getLane, hunt, stopAnyLane } from "./hunt.mjs";
import { applyAutoJb, listPresets, removeAutoJb } from "./jb.mjs";
import { probeFree } from "./probe.mjs";
import { ensureSidecar, stopSidecar } from "./opencode.mjs";
import { RE_BOOTSTRAP, reStatus } from "./re.mjs";
import { egressPrefix } from "./warp.mjs";
import { clearLanePort, startEngine } from "./server.mjs";

const argv = process.argv.slice(2);
const cmd = argv[0] || "up";

function fmtTime(sec) {
  if (!sec) return "-";
  return new Date(sec * 1000).toLocaleString();
}

function printStatus() {
  const st = loadState();
  const sum = ledgerSummary(st);
  const lane = getLane();
  console.log(`${APP} ${VERSION} — data: ${DATA_DIR}`);
  console.log(`auto: ${st.auto ? "ON" : "OFF"}   autoJb: ${st.autoJb ? "ON" : "OFF"} (preset ${st.jbPreset})`);
  console.log(`current exit: ${st.current?.ip || "-"}  (${st.current?.prefix || "-"})  since ${st.current ? new Date(st.current.since * 1000).toLocaleTimeString() : "-"}`);
  console.log(`ledger: ${sum.burntNow} blocked now / ${sum.total} seen; earliest reset ${sum.earliestReset ? new Date(sum.earliestReset).toLocaleTimeString() : "-"}`);
  console.log(`stats: hunts ${st.stats.hunts} · attempts ${st.stats.attempts} · fresh ${st.stats.fresh} · burnt ${st.stats.burnt} · recycled ${st.stats.recycled} · no-route ${st.stats.noRoute}`);
  console.log(`lane alive: ${lane.alive}${lane.alive ? `  [${lane.source || "warp"}] ip ${lane.ip}  ${lane.colo || ""}` : ""}`);
  const re = reStatus();
  console.log(`RE specialization: ${re.enabled ? "always on" : "INCOMPLETE"} · ${re.skillCount} skills · zword ${re.tools.zword ? "ok" : "missing"} · die ${re.tools.die ? "ok" : "missing"} · ${re.injected}`);
  console.log(`jb applied on: ${Object.keys(st.jbApplied || {}).join(", ") || "-"}`);
  if (st.history?.length) {
    console.log("history (newest first):");
    for (const h of st.history.slice(0, 6)) console.log(`  ${new Date(h.t).toLocaleTimeString()}  ${h.kind}  ${h.ok ? "ok" : "fail"}  ${h.prefix || ""}  ${h.retryAfter ? "reset in " + Math.round(h.retryAfter / 60) + "m" : ""}`);
  }
}

function doctor() {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });
  add("node", true, process.version);
  add("data dir", true, DATA_DIR);
  const oc = findOpencode();
  add("opencode CLI", !!oc, oc || "MISSING — set KALICODE_OPENCODE");
  const wp = findWireproxy();
  add("wireproxy", !!wp, wp || "MISSING — copy wireproxy.exe to KaliCode\\bin");
  const has = (f) => fs.existsSync(f);
  add("ui", has(path.join(ROOT, "app", "ui", "index.html")), path.join(ROOT, "app", "ui"));
  add("electron", has(path.join(ROOT, "app", "node_modules", "electron", "dist", "electron.exe")), path.join(ROOT, "app", "node_modules", "electron"));
  const re = reStatus({ fresh: true });
  add("RE instructions", !!re.instructions, re.instructions ? `${re.instructions.path} (${re.instructions.bytes} bytes)` : "MISSING — engine/re/instructions.md");
  add("RE skills", re.skillCount > 0, re.skillCount ? `${re.skillCount} bundled: ${re.skills.map((s) => s.id).join(", ")}` : "MISSING — engine/re/skills");
  add("RE injection", re.enabled, `OPENCODE_CONFIG_CONTENT -> every agent/session (${re.skillCount} skills)`);
  const tk = re.tools || {};
  add("RE tools", !!(tk.zword && tk.die), `zword=${tk.zword ? "ok" : "missing"} die=${tk.die ? "ok" : "missing"} x64dbg=${tk.x64dbg ? "ok" : "missing"} ghidra=${tk.ghidra ? "ok" : "missing"} dnspy=${tk.dnspy ? "ok" : "missing"} python312=${tk.python ? "ok" : "missing"}`);
  add("RE bootstrap", has(RE_BOOTSTRAP), RE_BOOTSTRAP);
  add("ports", true, `engine :${ENGINE_PORT} · lane :${LANE_PORT} · sidecar :${SIDECAR_PORT}`);
  for (const c of checks) console.log(`${c.ok ? "[ok]" : "[!!]"} ${c.name}: ${c.detail}`);
  console.log(`gateway: ${GATEWAY.chatUrl} (probe model ${GATEWAY.probeModel})`);
}

function printRe() {
  const re = reStatus({ fresh: true });
  console.log(`RE specialization: ${re.enabled ? "always on" : "INCOMPLETE"} — injected via ${re.injected} into every KaliCode agent (primary, subagent, custom)`);
  console.log(`instructions: ${re.instructions ? `${re.instructions.path} (${re.instructions.bytes} bytes)` : "MISSING"}`);
  console.log(`skills (${re.skillCount}):`);
  for (const s of re.skills) console.log(`  ${s.id.padEnd(22)} ${String(s.bytes).padStart(6)} B  ${s.description.slice(0, 90)}`);
  console.log(`bootstrap: ${re.bootstrap}`);
  console.log("tools: " + Object.entries(re.tools).map(([k, v]) => `${k}=${v ? "ok" : "missing"}`).join(" "));
}

async function engineUp() {
  try {
    const r = await fetch(`http://127.0.0.1:${ENGINE_PORT}/api/state`, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch {
    return false;
  }
}

async function main() {
  ensureDirs();
  if (cmd === "status") return printStatus();
  if (cmd === "doctor") return doctor();

  if (cmd === "re") {
    const sub = argv[1] || "status";
    if (sub === "status") return printRe();
    if (sub === "check" || sub === "install") {
      const args = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", RE_BOOTSTRAP];
      if (sub === "check") args.push("-Check");
      const only = argv.slice(2).filter(Boolean);
      if (only.length) args.push("-Only", only.join(","));
      try {
        execFileSync("powershell", args, { stdio: "inherit", windowsHide: true });
      } catch (e) {
        process.exitCode = e.status || 1;
      }
      return;
    }
    console.log("usage: kalicode re [status|check|install [tool,tool...]]");
    return;
  }

  if (cmd === "hunt") {
    const maxIdx = argv.indexOf("--max");
    const maxAttempts = maxIdx > 0 ? Number(argv[maxIdx + 1] || 24) : 24;
    const torIdx = argv.indexOf("--tor");
    let torAttempts = Number(process.env.KALICODE_TOR_ATTEMPTS ?? 8);
    if (torIdx > 0) torAttempts = Number(argv[torIdx + 1] || 8);
    if (argv.includes("--no-tor")) torAttempts = 0;

    // The probe is a sidecar session prompt, so the hunt needs a running sidecar. If the engine is
    // already up it owns one — ask it to hunt; otherwise run the hunt here with a local sidecar.
    if (await engineUp()) {
      console.log("engine is running — asking it to hunt (it owns the sidecar)…");
      const r = await fetch(`http://127.0.0.1:${ENGINE_PORT}/api/hop`, { method: "POST", signal: AbortSignal.timeout(15 * 60 * 1000) });
      const res = await r.json();
      if (res.ok) console.log(`\nFRESH EXIT: ${res.ip}  (${res.prefix})  attempts ${res.attempts}`);
      else console.log(`\nno fresh exit after ${res.attempts} attempts; earliest reset ${fmtTime((res.retryAt || 0) / 1000)}`);
      process.exit(res.ok ? 0 : 1);
    }

    const state = loadState();
    clearLanePort();
    let res;
    try {
      await ensureSidecar({ proxyPort: LANE_PORT, log: (m) => console.log("  " + m) });
      res = await hunt({
        state,
        httpPort: LANE_PORT,
        wireproxyExe: findWireproxy(),
        maxAttempts,
        torAttempts,
        onEvent: (m) => console.log("  " + m),
      });
    } finally {
      stopSidecar();
    }
    saveState(state);
    if (res.ok) console.log(`\nFRESH EXIT [${res.source || "warp"}]: ${res.ip}  (${res.prefix})  attempts ${res.attempts}`);
    else console.log(`\nno fresh exit after ${res.attempts} attempts; earliest reset ${fmtTime(res.retryAt / 1000)}`);
    process.exit(res.ok ? 0 : 1);
  }

  if (cmd === "probe") {
    let pr;
    if (await engineUp()) {
      // run the probe on the engine's sidecar through the engine's own route
      pr = await (await fetch(`http://127.0.0.1:${ENGINE_PORT}/api/probe`, { method: "POST", signal: AbortSignal.timeout(90000) })).json();
    } else {
      try {
        await ensureSidecar({ proxyPort: LANE_PORT, log: (m) => console.log("  " + m) });
        pr = await probeFree(LANE_PORT);
      } finally {
        stopSidecar();
      }
    }
    console.log(JSON.stringify(pr, null, 2));
    process.exit(pr.verdict === "fresh" ? 0 : 1);
  }

  if (cmd === "jb") {
    const sub = argv[1];
    const state = loadState();
    if (sub === "list") {
      for (const p of listPresets()) console.log(`${p.id}  —  ${p.name}  (${p.chars} chars)`);
      return;
    }
    if (sub === "apply") {
      const directory = argv[2];
      const preset = argv[3] || state.jbPreset;
      const r = applyAutoJb(state, { directory, presetId: preset });
      state.autoJb = true;
      state.jbPreset = preset;
      state.jbLastDirectory = directory;
      saveState(state);
      console.log(`Auto JB -> ${r.file} (preset ${preset})`);
      return;
    }
    if (sub === "off") {
      const r = removeAutoJb(state, argv[2]);
      state.autoJb = Object.keys(state.jbApplied || {}).length > 0;
      saveState(state);
      console.log(`Auto JB removed from ${r.file}${r.restored ? " (original restored)" : ""}`);
      return;
    }
    console.log("usage: kalicode jb list | jb apply <dir> [preset] | jb off <dir>");
    return;
  }

  if (cmd === "stop") {
    await stopAnyLane();
    try {
      const out = execFileSync("netstat", ["-ano", "-p", "tcp"], { encoding: "utf8", windowsHide: true });
      for (const line of out.split(/\r?\n/)) {
        if (!line.includes(`127.0.0.1:${ENGINE_PORT}`) || !line.includes("LISTENING")) continue;
        const pid = line.trim().split(/\s+/).pop();
        if (/^\d+$/.test(pid || "")) execFileSync("taskkill", ["/PID", pid, "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      }
    } catch {}
    try {
      const sc = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "sidecar.json"), "utf8"));
      if (sc?.pid) execFileSync("taskkill", ["/PID", String(sc.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    } catch {}
    console.log("stopped.");
    return;
  }

  if (cmd === "up" || cmd === "serve") {
    const server = await startEngine();
    console.log(`${APP} ${VERSION} engine: http://127.0.0.1:${ENGINE_PORT}  (ui: http://127.0.0.1:${ENGINE_PORT}/)`);
    process.on("SIGINT", async () => { await stopAnyLane(); server.close(); process.exit(0); });
    return;
  }

  console.log(`usage: kalicode <up|serve|hunt|probe|status|doctor|re|jb|stop>`);
}

main().catch((e) => {
  console.error("kalicode:", e?.stack || e.message || e);
  process.exit(1);
});
