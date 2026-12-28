// language: JavaScript (ESM), file: engine/probe.mjs — the free-quota oracle: a probe session on the sidecar
// runtime: Node >= 20, zero dependencies.
//
// Reverse-engineered fact (bench-verified 2026-12-28): the free gateway does NOT hand free quota to
// arbitrary HTTPS clients. A raw POST from Node / curl / a plain Bun script through an exit that the
// OpenCode CLI is actively chatting on returns 429 FreeUsageLimitError — even with the CLI's exact
// headers, gzip body, HTTP/2 and the same WARP/Tor exit — while the CLI's own request through the
// same exit returns 200. So raw HTTP cannot tell a fresh exit from a burnt one (it reads every exit
// as burnt). The working oracle is the CLI itself:
//   1. create a throwaway session on the sidecar (created with {title, model}, deleted afterwards)
//   2. POST one tiny prompt ("Reply with exactly the word: pong")
//   3. read the idle row:  outcome succeeded                       -> fresh
//                          error.type provider.free-limit (+retryAfterMs) -> burnt, resetsAt = probe start + retryAfterMs
//                          anything else / timeout               -> unknown
//   4. DELETE the session (up to 3 tries; a leftover titled "KaliCode probe" is harmless)
// One probe spends one real free message on the exit, exactly like a real chat turn.
import { GATEWAY } from "./config.mjs";
import { ocJson, ocRequest, sidecarInfo } from "./opencode.mjs";

const PROBE_PROMPT = "Reply with exactly the word: pong";
const PROBE_TITLE = "KaliCode probe";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isFreeLimit(err) {
  if (!err || typeof err !== "object") return false;
  const t = String(err.type || "").toLowerCase();
  const msg = `${err.message || ""} ${err.response?.body || ""}`;
  return t.includes("free-limit") || /FreeUsageLimitError|free usage limit/i.test(msg);
}

async function dropSession(id) {
  if (!id) return false;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await ocRequest("DELETE", `/api/session/${encodeURIComponent(id)}`, undefined, { timeoutMs: 8000 });
      if (r.status < 400 || r.status === 404) return true;
    } catch {}
    await sleep(250);
  }
  return false;
}

function burntFrom(err, startedSec, ms, model) {
  const retryAfterMs = Number(err?.retryAfterMs || 0) || 0;
  const retryAfter = Math.round(retryAfterMs / 1000);
  return {
    verdict: "burnt",
    status: Number(err?.status || 429),
    ms,
    model,
    retryAfter,
    retryAfterMs,
    resetsAt: retryAfterMs > 0 ? startedSec + retryAfterMs / 1000 : 0,
    error: "provider.free-limit",
  };
}

/**
 * Probe the free tier through the running OpenCode sidecar. `_httpPort` is kept for call-site
 * compatibility — the sidecar is already pinned to the lane port via HTTPS_PROXY.
 */
export async function probeFree(_httpPort, { timeoutMs = 40000, model = GATEWAY.probeModel, variant = "low" } = {}) {
  const startedAt = Date.now();
  const startedSec = startedAt / 1000;
  if (!sidecarInfo()) return { verdict: "unknown", error: "sidecar not ready", ms: 0, model };

  let id = "";
  let result;
  try {
    const created = await ocJson("POST", "/api/session", {
      title: PROBE_TITLE,
      model: { providerID: "opencode", id: model, variant },
    });
    id = created?.data?.id || created?.id || "";
    if (!id) throw new Error("session create returned no id");

    await ocJson("POST", `/api/session/${encodeURIComponent(id)}/prompt`, { text: PROBE_PROMPT });

    const deadline = startedAt + timeoutMs;
    let lastErr = null;
    while (Date.now() < deadline) {
      await sleep(450);
      let r;
      try {
        r = await ocJson("GET", `/api/session/${encodeURIComponent(id)}/message?limit=8&order=desc`);
      } catch {
        continue;
      }
      const rows = Array.isArray(r?.data) ? r.data : [];
      const idle = rows.find((m) => m.type === "idle");
      const asst = rows.find((m) => m.type === "assistant");

      if (idle) {
        const ms = Date.now() - startedAt;
        if (idle.outcome === "succeeded") {
          const text = asst
            ? (asst.content || []).filter((c) => c.type === "text").map((c) => c.text).join(" ")
            : "";
          result = { verdict: "fresh", status: 200, ms, model, snippet: text.slice(0, 120) };
        } else if (isFreeLimit(idle.error)) {
          result = burntFrom(idle.error, startedSec, ms, model);
        } else {
          const e = idle.error || asst?.error || null;
          result = {
            verdict: "unknown",
            status: Number(e?.status || 0),
            ms,
            model,
            error: e ? `${e.type || "error"}${e.message ? ": " + String(e.message).slice(0, 120) : ""}` : "idle failed without error",
          };
        }
        break;
      }

      // the CLI marks the assistant row with the error a beat before the idle row lands
      if (asst?.finish === "error" && asst.error) {
        if (isFreeLimit(asst.error)) {
          result = burntFrom(asst.error, startedSec, Date.now() - startedAt, model);
          break;
        }
        lastErr = asst.error;
      } else if (asst?.retry?.error) {
        lastErr = asst.retry.error;
      }
    }
    if (!result) {
      const hint = lastErr ? ` (${lastErr.type || lastErr.message || "retrying"})` : "";
      result = { verdict: "unknown", ms: Date.now() - startedAt, model, error: `probe timed out${hint}` };
    }
  } catch (e) {
    result = { verdict: "unknown", ms: Date.now() - startedAt, model, error: e.message || String(e) };
  }

  // let the run settle before deleting so the CLI does not answer with 404s mid-drain
  await sleep(350);
  await dropSession(id);
  return result;
}

/**
 * Raw HTTPS probe straight to the gateway (diagnostics only — NOT an oracle). Kept to document and
 * re-test the client-gating behaviour: from any client other than the real OpenCode binary this
 * always answers 429 FreeUsageLimitError regardless of the exit.
 */
export async function probeRaw(httpPort, { model = GATEWAY.probeModel, timeoutMs = 15000 } = {}) {
  const { requestViaProxy } = await import("./proxyfetch.mjs");
  const t0 = Date.now();
  const startedAt = Date.now() / 1000;
  try {
    const res = await requestViaProxy(httpPort, GATEWAY.chatUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: GATEWAY.authHeader,
        "user-agent": GATEWAY.userAgent,
        accept: "application/json",
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "Reply with the single word: ok" }],
        stream: false,
        max_tokens: 8,
      }),
      timeoutMs,
    });
    const text = res.body.toString("utf8");
    const retryAfter = Number(res.headers["retry-after"] || 0) || 0;
    const base = { status: res.status, ms: Date.now() - t0, model, retryAfter, logId: res.headers["x-opencode-log-id"] || "" };
    if (res.status === 200) return { ...base, verdict: "fresh", snippet: text.slice(0, 120) };
    if (text.includes("FreeUsageLimitError")) return { ...base, verdict: "burnt", resetsAt: retryAfter > 0 ? startedAt + retryAfter : 0 };
    return { ...base, verdict: "unknown", error: `HTTP ${res.status}`, snippet: text.slice(0, 160) };
  } catch (e) {
    return { verdict: "unknown", error: e.message, ms: Date.now() - t0, model };
  }
}
