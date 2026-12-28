// language: JavaScript (ESM), file: engine/re.mjs — KaliCode RE specialization assets
// runtime: Node >= 20, zero dependencies.
//
// KaliCode specializes every OpenCode agent (primary, subagent, and custom agents) in reverse
// engineering / cracking by adding one extra config document through OPENCODE_CONFIG_CONTENT:
//   instructions: [engine/re/instructions.md]
//   skills:       [engine/re/skills]   (one folder per bundled skill, each with SKILL.md)
// OpenCode appends that document after the operator's own config, so the operator's
// ~/.config/opencode files are never touched and both instruction sets reach the model.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./config.mjs";

export const RE_DIR = path.join(ROOT, "engine", "re");
export const RE_INSTRUCTIONS = path.join(RE_DIR, "instructions.md");
export const RE_SKILLS_DIR = path.join(RE_DIR, "skills");
export const RE_BOOTSTRAP = path.join(RE_DIR, "bootstrap.ps1");

const posix = (p) => p.replace(/\\/g, "/");

function parseFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const out = {};
  if (!m) return out;
  let key = null;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (kv) {
      key = kv[1];
      let v = kv[2].trim();
      if (/^["'].*["']$/.test(v)) v = v.slice(1, -1);
      out[key] = v;
    } else if (key && /^\s+/.test(line)) {
      out[key] += " " + line.trim();
    }
  }
  return out;
}

function walkFiles(dir, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}

/** Bundled RE skills: [{ id, description, bytes, path }]. */
export function listReSkills() {
  let dirs = [];
  try {
    dirs = fs.readdirSync(RE_SKILLS_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch { return []; }
  const rows = [];
  for (const dir of dirs.sort()) {
    const file = path.join(RE_SKILLS_DIR, dir, "SKILL.md");
    try {
      const st = fs.statSync(file);
      const meta = parseFrontmatter(fs.readFileSync(file, "utf8"));
      rows.push({
        id: meta.name || dir,
        dir,
        description: meta.description || "",
        bytes: st.size,
        path: posix(file),
      });
    } catch {}
  }
  return rows;
}

/** The extra OpenCode config document injected into the KaliCode sidecar. */
export function reConfigDocument() {
  const instructions = fs.existsSync(RE_INSTRUCTIONS) ? [posix(RE_INSTRUCTIONS)] : [];
  const skills = listReSkills().length ? [posix(RE_SKILLS_DIR)] : [];
  return { instructions, skills };
}

/** Short fingerprint of the RE assets (paths + size/mtime) so a changed bundle restarts the sidecar. */
export function reStamp() {
  const h = crypto.createHash("sha256");
  const files = [RE_INSTRUCTIONS, ...walkFiles(RE_SKILLS_DIR)].sort();
  for (const f of files) {
    try {
      const s = fs.statSync(f);
      h.update(posix(f));
      h.update(":" + s.size + ":" + Math.round(s.mtimeMs) + ";");
    } catch {}
  }
  return h.digest("hex").slice(0, 16);
}

/**
 * Add the RE config document to a sidecar spawn env. If the operator already supplied
 * OPENCODE_CONFIG_CONTENT, its JSON is preserved and the RE arrays are appended to it;
 * an OPENCODE_CONFIG file (if any) stays untouched — OpenCode loads both documents.
 */
export function applyReEnv(env) {
  const doc = reConfigDocument();
  if (!doc.instructions.length && !doc.skills.length) return env;
  let merged = doc;
  const existing = env.OPENCODE_CONFIG_CONTENT;
  if (existing && existing.trim()) {
    try {
      const parsed = JSON.parse(existing);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        parsed.instructions = [...(Array.isArray(parsed.instructions) ? parsed.instructions : []), ...doc.instructions];
        parsed.skills = [...(Array.isArray(parsed.skills) ? parsed.skills : []), ...doc.skills];
        merged = parsed;
      }
    } catch {}
  }
  return { ...env, OPENCODE_CONFIG_CONTENT: JSON.stringify(merged) };
}

function exeOnPath(name) {
  const dirs = String(process.env.PATH || "").split(path.delimiter).filter(Boolean);
  const cands = [name + ".exe", name + ".cmd", name + ".bat", name + ".com", name];
  for (const d of dirs) {
    for (const c of cands) {
      try {
        const f = path.join(d, c);
        if (fs.existsSync(f) && fs.statSync(f).isFile()) return f;
      } catch {}
    }
  }
  return null;
}

let cache = { at: 0, value: null };
const TOOL_PROBES = {
  zword: "zword",
  die: "die",
  x64dbg: "x64dbg",
  ghidra: "ghidraRun",
  dnspy: "dnspy",
  python: "python312",
  upx: "upx",
  frida: "frida",
  scoop: "scoop",
};

/** Status snapshot for /api/state, Settings UI and `kalicode re` / `doctor`. Cached 4s. */
export function reStatus({ fresh = false } = {}) {
  if (!fresh && cache.value && Date.now() - cache.at < 4000) return cache.value;

  let instructions = null;
  try {
    const st = fs.statSync(RE_INSTRUCTIONS);
    instructions = { file: path.basename(RE_INSTRUCTIONS), path: posix(RE_INSTRUCTIONS), bytes: st.size };
  } catch {}

  const skills = listReSkills();
  const tools = {};
  for (const [k, exe] of Object.entries(TOOL_PROBES)) tools[k] = !!exeOnPath(exe);

  const value = {
    enabled: !!instructions && skills.length > 0,
    injected: "OPENCODE_CONFIG_CONTENT",
    instructions,
    skills: skills.map((s) => ({ id: s.id, bytes: s.bytes, description: s.description })),
    skillCount: skills.length,
    bootstrap: posix(RE_BOOTSTRAP),
    stamp: reStamp(),
    tools,
  };
  cache = { at: Date.now(), value };
  return value;
}
