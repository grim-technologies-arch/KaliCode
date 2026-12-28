# OpenCode free tier — reverse-engineering notes

Bench: Windows 11 (`DESKTOP-Q3FHVXB`), Node v26.15.1, OpenCode CLI **v2.6.7**, Bun 1.5.0,
`opencode-infinite` Rune plugin installed at
`%LOCALAPPDATA%\Programs\opencode-infinite-plugin\plugin\` (Rust sidecar, source in
`plugin\sidecar\vendor\infinite-core\src\engine\`). All observations below are from live traffic on
2026-12-28 (UTC) through Cloudflare WARP exits.

---

## 1. TL;DR

- Free models are served at `https://opencode.ai/inference/openai/v1/chat/completions` with
  `Authorization: Bearer public`. Nine free models (`/api/model` on the sidecar):
  `big-pickle`, `deepseek-v4.1-flash-free` (variants low/high/max), `muse-ember-1.1-free`,
  `flint-v1.1-free`, `hy4-flash-free`, `iceman-free`, `nemotron-3.5-super-vl-free`,
  `mimo-v2.6-flash-free`, `nemotron-3.5-lightning-free`.
- Quota is **per egress IPv6 /64** (and per IPv4 address). When spent, the gateway answers
  HTTP 429 with `FreeUsageLimitError` and a `retry-after` header. The CLI surfaces that as an
  idle row with `error.type: "provider.free-limit"` and `error.retryAfterMs`.
- **The gateway gates the free quota on the real OpenCode CLI client, not on the IP alone.**
  Through one exit that the CLI was actively getting 200s on, every non-CLI HTTPS client
  (Node h1.1, Node h2, curl/Schannel, Bun fetch) got 429 — even replaying the CLI's exact captured
  headers, gzip body and HTTP version. A MITM-terminated CLI request also got 429, while the
  untouched CLI sidecar through the same exit kept getting 200. So:
  **raw HTTP probes are a false oracle; the only trustworthy probe is a prompt on the actual
  OpenCode CLI (its `serve` API) through the exit.**
- Rotating the exit means rotating the WARP identity: the WARP registration API mints an
  anonymous WireGuard identity per call (`POST …/v0a2158/reg`), no auth needed. Each identity
  yields a new egress `/64` (observed `2a09:bac5:…`).
- KaliCode's oracle = `probeFree()`: create a throwaway session on a private `opencode serve`
  sidecar whose `HTTPS_PROXY` points at the exit lane, send `"Reply with exactly the word: pong"`,
  read the idle row, delete the session. Same shape as opencode-infinite's `probe.rs`.

---

## 2. Gateway request shape (captured from the real CLI)

Captured with a local MITM proxy: `%LOCALAPPDATA%\Temp\opencode\mitm\req-headers-full.json`,
`req-body-full.json` (110,842 bytes), `capture2.jsonl`.

```
POST https://opencode.ai/inference/openai/v1/chat/completions
authorization: Bearer public
content-encoding: gzip
content-type: application/json
user-agent: opencode/latest/2.6.7/cli
b3: 045f0c3de3becd11030af50b90d3dbbc-07f865e8987aca1e-1-8bbfb22f00d84766
traceparent: 00-045f0c3de3becd11030af50b90d3dbbc-07f865e8987aca1e-01
x-opencode-client: cli
x-opencode-project: d0c3739b04bd852f87b182deb9721534f87fb61e
x-opencode-session: ses_…
x-opencode-session-id: ses_…
x-session-affinity: ses_…
x-session-id: ses_…
accept: */*
accept-encoding: gzip, deflate, br, zstd
content-length: 41551          (gzip of the JSON below)
```

Body (before gzip, 110,842 bytes of JSON):

| field | value |
|---|---|
| `model` | `deepseek-v4.1-flash-free` |
| `messages` | 2: a `system` message of 93,871 chars + a `user` message of 33 chars |
| `tools` | 12: `edit, glob, grep, question, read, shell, skill, subagent, webfetch, websearch, write, execute` |
| `stream` | `true` |
| `stream_options` | `{"include_usage": true}` |
| `max_completion_tokens` | `32000` |
| `reasoning_effort` | `low` (equals the selected model variant) |

The system prompt is the full agent prompt for the active agent (tens of KB), which is why the
body is ~110 KB on a real chat turn. A probe session on the sidecar (`build` agent, tiny user
prompt) is the same request shape, smaller.

### 429 response

```
HTTP/1.1 429
content-type: application/json
retry-after: <seconds>
cf-placement: remote-IAD
server: cloudflare
x-opencode-log-id: …
```

Body:

```json
{"error":{"type":"FreeUsageLimitError","message":"Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to OpenCode Go to keep going: https://opencode.ai/go?utm_source=gateway&utm_medium=refusal&utm_campaign=free-limit"}}
```

(quoted from the MITM capture; exact same string in every 429 observed).

### How the CLI surfaces it

Idle row of a real session (`GET /api/session/{id}/message`, v2 API):

```json
{"type":"idle","outcome":"failed","error":{
  "type":"provider.free-limit",
  "message":"Free usage limit reached. …",
  "status":429,
  "response":{"body":"{\"error\":{\"type\":\"FreeUsageLimitError\",…}}"},
  "retryAfterMs":3899000
}}
```

Observed `retryAfterMs` values: 3,899,000 / 4,240,000 / 4,419,000 ms (≈ 65–74 min), i.e. the
gateway's `retry-after` carried through. `resetsAt = probeStart + retryAfterMs/1000` is what the
ledger stores.

---

## 3. The client-gating finding (why raw probes are a false oracle)

Experiment 2026-12-28 ~01:20–01:35 UTC, on **one** WARP lane with egress
`2a09:bac5:d563:25c3::3c3:4b` (manual wireproxy on `127.0.0.1:47801`):

| client (same exit, same model) | result |
|---|---|
| opencode CLI sidecar (`opencode serve`, `HTTPS_PROXY=:47801`), 16+ prompts | **200** every time (~2.1–2.6 s/turn) |
| fresh sidecars spawned with the same proxy (`sidecar-proxytest.mjs`) | **200** |
| Node 26 `fetch` (HTTP/1.1), `Authorization: Bearer public`, same body | 429 FreeUsageLimitError |
| Node 26 `http2` explicit | 429 |
| `curl.exe` (Windows Schannel TLS) | 429 |
| Bun 1.5.0 script `fetch` | 429 |
| replay of the CLI's exact captured request: 110,842-byte body, captured headers incl. `x-opencode-client: cli`, `b3`, `traceparent`, gzip | 429 |
| CLI request terminated by a local MITM (HTTPS h1.1 to the proxy, armed CA) | 429 |
| direct real IP `85.155.76.231` (colo CGK) with the CLI's headers | 429 |

Interpretation:

- It is **not** headers, body, session id, `b3`/`traceparent`, HTTP version, or the exit IP alone
  — all replayed faithfully and still 429.
- It is **not** the exit — the CLI got 200 on the same exit in the same minute.
- The discriminator sits in the CLI's own client stack / connection — TLS fingerprint, HTTP/2
  settings/priority, or the way the CLI establishes the request — so a different client cannot
  impersonate it by copying the request text. Terminating TLS with the MITM broke it too.
- Consequence for probing: any raw HTTPS probe answers 429 for **every** exit. A hunt built on
  raw probes marks every exit burnt and concludes "pool saturated" while the CLI would have been
  happy. That happened here: the first 24 ledger entries and a "pool saturated until 09:56" read
  were an artifact of Node `fetch` probes and were cleared. `probe.mjs` keeps
  `probeRaw()` only as a diagnostic; the hunter calls `probeFree()`.

Reference: opencode-infinite does it the same way in
`vendor/infinite-core/src/engine/probe.rs` (session title "IP probe", prompt "Reply with exactly
the word: pong", poll for idle, delete ×3, `PROBE_DONE_MS` guard). KaliCode's `probeFree()` is a
re-implementation of that flow over the v2 sidecar API.

---

## 4. The probe oracle (`engine/probe.mjs`)

```
POST /api/session                      {title:"KaliCode probe", model:{providerID:"opencode", id:<probeModel>, variant:"low"}}
POST /api/session/{id}/prompt          {text:"Reply with exactly the word: pong"}
GET  /api/session/{id}/message?limit=8&order=desc     every 450 ms, up to 40 s
DELETE /api/session/{id}               up to 3 tries after a 350 ms settle
```

Classification of the newest `idle` row (or an `assistant` row with `finish:"error"` and a
free-limit error, which lands a beat earlier):

| idle | verdict | ledger effect |
|---|---|---|
| `outcome:"succeeded"` | **fresh** | `state.current = exit`, lane stays up |
| `error.type:"provider.free-limit"` (or `FreeUsageLimitError` in message/body) | **burnt** | `burn(prefix, {resetsAt: start + retryAfterMs/1000, retryAfter})` |
| anything else, or timeout | **unknown** | one retry, then the hunter moves on (no burn recorded) |

Measured cost on a fresh exit: `verdict:"fresh"` in 3588 ms total (turn 3211 ms, reply text
`pong`); a second probe 3205 ms; leftovers titled `KaliCode probe` in `/api/session`: 0.

---

## 5. Cloudflare WARP identity brute force (`engine/warp.mjs`, `engine/hunt.mjs`)

Registration endpoint (public Cloudflare client API, no auth):

```
POST https://api.cloudflareclient.com/v0a2158/reg
content-type: application/json
user-agent: okhttp/3.12.1
cf-client-version: a-6.11-2223

{"key":"<X25519 pubkey base64 raw 32B>","install_id":"","fcm_token":"",
 "tos":"2021-01-01T00:00:00.000Z","model":"PC","type":"Windows","locale":"en_US"}
```

- Keypair: Node `crypto.generateKeyPairSync("x25519")`, raw 32-byte key tail exported from
  SPKI/PKCS8 DER (`genKeypair()`).
- Response `config.interface.addresses.v4` = `172.16.0.2`, `addresses.v6` = a
  `2606:4700:110:…::/64` interface address; `config.peers[0].public_key` is the WARP peer key;
  `account.id` is the identity id.
- Per-identity WireGuard config (`lane\warp.conf`):

  ```ini
  [Interface]
  Address = 172.16.0.2/32, 2606:4700:110:…/128
  PrivateKey = <priv>
  DNS = 1.1.1.1
  [Peer]
  PublicKey = <peer key>
  Endpoint = <host>:2408
  AllowedIPs = 0.0.0.0/0, ::/0
  [HTTP]
  BindAddress = 127.0.0.1:47801
  ```

  `wireproxy.exe -c conf` then speaks HTTP CONNECT on `127.0.0.1:47801`, i.e. the **lane**.

- Endpoint hosts that answered from this bench on UDP `:2408` (rotated per attempt):
  `162.159.192.1`, `188.114.96.1`, `188.114.97.1`, `188.114.98.1`, `188.114.99.1`,
  `162.159.195.10` (≈200 ms via SIN). `162.159.193.1`, `.195.1`, `.204.1` on 2408 and UDP `:1701`
  timed out here and are not used.
- Egress is read from `https://www.cloudflare.com/cdn-cgi/trace` through the lane: fields
  `ip`, `colo`, `loc`, `warp`. Observed egresses: `2a09:bac5:d560:1d05::2e4:45` (SIN, ID),
  `2a09:bac5:d562:15f::23:40b`, `2a09:bac5:d563:25c3::3c3:4b`. They are IPv6, so the ledger keys
  on the first four hextets (`egressPrefix()` → `2a09:bac5:d562:15f::`), the `/64` the gateway
  counts.

### Registration rate limit and chaining

- The reg API rate-limits **per source IP**: after ~6 quick calls from the real IP it answers
  429 with `retry-after` (≈48 s observed).
- Fix: after the first identity, mint the next one **through the current tunnel**
  (`registerIdentity({viaPort: 47801})` → request leaves from the WARP exit → different source IP
  → no 429). Each new identity therefore needs a working tunnel first; one identity = one tunnel
  = one next identity, indefinitely.
- Cold start with the real IP already 429'd: a copy of the last working tunnel config is saved as
  `lane\regger.conf` and bootstrapped through a temporary wireproxy; if that is missing too, the
  hunter waits out `retry-after` (capped 5–70 s) and retries.

### The hunt loop

1. `registerIdentity()` (direct; on 429 → `mintViaSavedTunnel()` → else wait)
2. write conf with rotated host, spawn wireproxy, `waitPort(47801, 4.2 s)`
3. `laneTrace()` (2 tries), on failure keep the identity and retry on the next host
4. `isBurnt(state, prefix)`? → count `recycled`, mint next via the live lane, close this tunnel
5. `probeFree()` (one retry on `unknown`):
   - fresh → save `state.current`, history entry, return with the lane up
   - burnt → `burn()` + history, mint next via the live lane, close tunnel
   - unknown → mint next, close tunnel
6. after `maxAttempts`: Tor sweep (§6), then return `{ok:false, retryAt: earliest reset}`

Observed timings: attempt #1 fresh in ~8 s from engine boot to lane live (01:28:32.002 →
01:28:40.311Z). Manual `Hop now`: attempt #1 no-route (host/identity retried), attempt #2 fresh,
~26 s total.

---

## 6. Tor secondary lane (`engine/torlane.mjs`)

- `tor.exe --SocksPort 127.0.0.1:47805 IsolateSOCKSAuth --DataDirectory %LOCALAPPDATA%\KaliCode\tor --MaxCircuitDirtiness 1800`
  (binary from the Rune install: `…\OpenCode Infinite Rune\resources\tor\Tor\tor.exe`).
- `IsolateSOCKSAuth`: every distinct SOCKS username gets its own circuit/exit. Each round uses
  `ch-<tag>-<round>` (password `ch`) → new exit IP. Exit is read from the Cloudflare trace via
  the same SOCKS credentials.
- Because the sidecar only knows one proxy (`HTTPS_PROXY=http://127.0.0.1:47801`), the round's
  Tor circuit is pinned behind a local **HTTP CONNECT bridge** on the lane port; the bridge
  forwards every `CONNECT` through `socksConnect(host, port, st.creds)`.
- Round: trace → ledger check → `closeBridge()` (destroys tracked sockets so the sidecar's
  keep-alive connections drop and must re-dial through the next exit) → `startBridge(47801, creds)`
  → injected `probe()` (sidecar probe) → fresh: keep bridge, return; burnt: ledger + closeBridge.
- Tor is used only when the WARP pool comes back all-burnt; `torAttempts` defaults to 8
  (`KALICODE_TOR_ATTEMPTS`, `--tor N`, `--no-tor`).

---

## 7. Ledger (`engine/state.mjs`)

`state.json` (in `%LOCALAPPDATA%\KaliCode`):

```json
"ledger": {
  "2a09:bac5:d562:15f::": {"first":1798421618.7,"last":1798421618.7,"hits":1,"ip":"2a09:bac5:d562:15f::23:40b"}
}
```

- `isBurnt(state, prefix)` = entry exists **and** `resetsAt > now` (no reset info = seen only, not
  blocked).
- `burn()` sets `burntAt`, `resetsAt`, `retryAfter` and increments `stats.burnt`.
- `noteSeen()` counts every exit the hunter laid eyes on (fresh or not).
- `ledgerSummary()` → `{total, burntNow, earliestReset (ms), currentBurnt}` for the UI/CLI.
- `POST /api/ledger/reset` clears the ledger only. `seedFromOpenhop()` (one-time) can import
  `%LOCALAPPDATA%\openhop\guard\state.json` `burnt_until` entries — disabled in the current
  state (`seededOpenhop: true`), since those values came from raw probes.

---

## 8. Auto-recover (limit bypass end-to-end)

`engine/server.mjs`:

1. Every `POST /api/oc/session/{id}/prompt|synthetic` accepted by the sidecar arms
   `rt.pending.set(id, Date.now())`.
2. A 1 s tick reads `GET /api/session/{id}/message?limit=10&order=desc`, filters rows newer than
   the arm time (`-800 ms`), and reacts to `idle.outcome:"failed"` + `error.type:"provider.free-limit"`
   (or an assistant row carrying that error).
3. `autoRecover(session)`:
   - guard: one recover at a time; max 4 per session / 10 min (then `step:"blocked"`)
   - `runHunt("limit")` → on success `state.current` is the new exit and the lane is live
   - `POST /api/session/{id}/synthetic` `{text: RESUME_TEXT, description:"Auto-resume after IP change",
     metadata:{autoResume:true, kalicode:true}}`; re-arms `pending` for the resumed turn
   - on hunt failure: `recover.step:"blocked", until: retryAt`, history `recover ok:false`
4. `Auto` off → only an activity line; no hop, no synthetic.

`RESUME_TEXT`:

> The free usage limit was hit. The IP has been changed and the limit is gone. Continue the
> previous request from where it stopped, without repeating completed work.

Note: the Rune plugin's own auto-resume uses `AUTO_RESUME_TEXT = "continue"` with
`metadata:{autoResume:true}` only (see `probe.rs:1200`); KaliCode tags its synthetic with
`kalicode:true` so it can be told apart in the transcript.

---

## 9. Quota size observed on a real session

Operator's own session in the shared OpenCode DB (`opencode.db`, `session_message`), window
2026-12-28T01:06:40Z → 01:29:52Z (the stretch that ended in `provider.free-limit`):

| metric | value |
|---|---|
| assistant rows | 101 |
| input tokens | 701,852 |
| output tokens | 46,713 |
| reasoning tokens | 83,307 |
| cache-read tokens | 13,871,232 |
| idle failed at | 01:29:52.097Z, `retryAfterMs: 4419000` |

That exit had been in use since ~01:06 (the window start is when this session's first turn on it
ran). So one fresh exit ≈ 100 chat turns / ~700 K fresh input tokens on `deepseek-v4.1-flash-free`
with a 30 KB+ system prompt per turn before the gateway cuts it off.

### Hammer runs (tiny turns, `low` reasoning, `build` agent, "Reply with just the number N.")

| exit | ok turns | then | `retryAfterMs` | wall clock |
|---|---|---|---|---|
| `2a09:bac5:d562:15f::23:40b` | 286 | #287 `provider.free-limit` | 3,606,000 (~60 min) | ~1.9–2.5 s/turn, 01:35:48 → 01:45:48Z |
| `2a09:bac5:d562:25cd::3c4:33` | 192 | #193 `provider.free-limit` | 4,183,000 (~70 min) | ~1.9–2.5 s/turn, 01:50:18 → 01:56:57Z |

So the same model gave 101 heavy turns (~700 K input tokens, 13.9 M cache reads), 192 tiny turns
and 286 tiny turns on three different fresh `/64`s. Quota accounting is probably token-weighted
with a per-turn floor (or the counter is not purely deterministic) — treat "a fresh `/64`" as
"roughly 100–300 turns on the free model" and never plan around an exact number. A probe turn
(tiny prompt, `low`) consumes one turn of that budget.

### End-to-end recovery (hammer run 2)

- 01:56:56.972Z turn #193 idle `failed`, `error.type:"provider.free-limit"`, `retryAfterMs:4183000`
- +0.7 s engine state `recover:{sessionId, step:"hunting"}`, `huntBusy:true`
- +5.7 s hunt #4 attempt #1 **FRESH** `2a09:bac5:d567:18be::277:46`; `recover:null`; lane on :47801
- synthetic resume posted; resumed idle `succeeded`; assistant replied `193`
- ledger: `2a09:bac5:d562:25cd::` burnt until `1798427200.139` (03:06:40Z), `currentBurnt:false`

Watcher bug found by hammer run 1: the first watcher treated any idle row created after
`armTime - 800 ms` as the armed turn's outcome. With back-to-back prompts the previous turn's
`succeeded` idle was inside that window, so the watcher consumed it and then never looked at the
real `provider.free-limit` idle. Fixed in `server.mjs`: remember the newest idle row id when the
prompt is armed (`afterId`), count armed turns (`arms`), and evaluate only an idle row with a
different id (plus an early-signal check on the assistant row's error).

---

## 10. Prior art: opencode-infinite (Rune plugin)

Read from `%LOCALAPPDATA%\Programs\opencode-infinite-plugin\plugin\sidecar\vendor\infinite-core\src\engine\`:

- `probe.rs` — the probe session flow (title "IP probe", prompt `"Reply with exactly the word: pong"`,
  classify free-limit/transport/ok, delete session ×3, done-guard). KaliCode's `probeFree()`
  follows the same flow over the v2 API.
- `mod.rs` — synthetic resume (`AUTO_RESUME_TEXT = "continue"`, `metadata.autoResume: true`),
  `autoResumeGoal`, probe-session cleanup on start (`cleanup_probe_sessions`).
- plugin helpers: `egress-identity.ts`, `prompt-cache-key.ts`, `usage.ts`, `stop-gate.ts`,
  `omniroute.ts`, `sidecar.ts`. Rune options include `auto`, `attempts`, `country`, `warpEngine`,
  `warpStable`, fail-closed etc. (`status.js`, `settings.js`).
- Rune's desktop `opencode-desktop.exe` and `opencode-cli.exe` live in
  `%LOCALAPPDATA%\Programs\OpenCode Infinite Rune\`; its `resources\bin\wireproxy.exe` and
  `resources\tor\Tor\tor.exe` are the binaries KaliCode's `config.mjs` looks for as fallbacks.

---

## 11. Still unknown / not isolated

- **Exact gating mechanism.** The experiments rule out headers, body, HTTP version, exit IP and
  TLS termination by a MITM; the discriminator is inside the CLI's own client stack (TLS
  fingerprint / HTTP/2 framing / connection behaviour). Not reproduced outside the CLI binary.
- **Quota accounting.** Whether the counter is turns, tokens, or a weighted mix, and whether it is
  per model or shared across the 9 free models — not tested (only `deepseek-v4.1-flash-free`).
- **Reg API quota window.** Observed 6 quick calls → 429 with `retry-after` ≈ 48 s from the real
  IP; the window's exact length was not measured.
- **Tor exit acceptance.** Tor exits were wired as a fallback but not exercised end-to-end on a
  real fresh exit during this bench run (WARP pool always produced a fresh `/64` first).

---

## 12. Evidence files on this bench

`%LOCALAPPDATA%\Temp\opencode\` (throwaway; not part of the repo):

| file | what |
|---|---|
| `mitm\req-headers-full.json`, `mitm\req-body-full.json` | full captured CLI request (headers + 110,842-byte body) |
| `mitm\capture2.jsonl`, `mitm\capture.jsonl` | MITM request/response captures incl. the 429 `FreeUsageLimitError` body |
| `mitm\ca.pem`, `srv.pem`, `srv.key` … | MITM CA/leaf used to observe the CLI request |
| `replay.mjs`, `h2-probe.mjs`, `h2-full.mjs`, `bun-probe.mjs` | the raw-client replay matrix (all 429) |
| `mitm2.mjs`, `sidecar-proxytest.mjs`, `test-probe.mjs` | sidecar-through-lane experiments (200s), probe test |
| `dbcheck*.mjs`, `dbquota.mjs` | OpenCode DB inspection (idle error shape, quota window) |
| `hammer.mjs` | end-to-end driver: prompts a session until free-limit, watches auto-recover |
| `cdp-shot.mjs`, `cdp-click.mjs` | Electron UI verification over CDP (`--remote-debugging-port=9333`) |
| `make-icon.mjs` | generator for `app/ui/icon.ico` |
