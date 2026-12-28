// language: JavaScript (browser), file: app/ui/promptbar.js — ReactBits PromptBar, vanilla port (no build step, no deps)
// Source: reactbits.dev PromptBar (JS + CSS). Same mechanics: plus/sources menu, @ and / token menus,
// model picker, effort slider with max-effort WebGL fluted-glass light, morphing send glyph,
// sliding menu glow, keyboard nav. Shader accent ramp neutralized for the monochrome palette.
/* global IntersectionObserver */
(function () {
  "use strict";

  const ARROW_UP = [12, 4, 19, 11, 12.35, 4.35, 12.35, 20, 11.65, 20, 11.65, 4.35, 5, 11];
  const SQUARE = [12, 6, 18, 6, 18, 12, 18, 18, 6, 18, 6, 12, 6, 6];
  const EASE_IN_OUT = [0.77, 0, 0.175, 1];
  const LINE = 22;
  const LIGHT_DURATION = 340;

  const VERTEX = `#version 300 es
out vec2 uv;
void main(){
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  uv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

  // fluted glass at max effort (ReactBits shader; accent shade + bloom pulled to a neutral ramp)
  const FRAGMENT = `#version 300 es
precision highp float;
in vec2 uv;
uniform float time;
uniform float power;
uniform vec3 accent;
out vec4 fragColor;

float grain(vec2 p) {
  return fract(52.982 * fract(dot(p, vec2(0.06711,0.00584))));
}

void main(){
  float t = time * 0.75;
  float x = uv.x;
  float y = uv.y;
  float edge = pow(abs(x * 2.0 - 1.0), 3.0);
  float z = y / (0.27 + edge * 0.5 + power * 0.10);
  float flute = fract(uv.x * 64.0 + y * (2.9 * x - 1.45)) - 0.5;
  float lens = flute / sqrt(0.35 - flute * flute);
  float a = x * 7.0 + 1.25 * sin(x * 3.2 + t) + 0.15 * lens;
  float v = z * 2.3 - a - 0.95 * sin(1.7 * a - t - z) + sin(t) * 2.2;
  float f = 0.5 + 0.5 * cos(v * 2.0);
  float shine = pow(f, 7.0) * (0.4 + 0.3 * cos(a + 1.6 * t));
  float light = 0.23 + f * 0.72 + shine + 0.085 * lens;
  light *= exp(-z * 1.72) * (1.4 + power * 0.84);
  float bloom = smoothstep(0.64, 2.1, light);
  vec3 c = mix(accent * vec3(0.62, 0.62, 0.68), accent, smoothstep(0.0, 0.6, light));
  c = mix(c, vec3(0.97, 0.97, 1.0), bloom);
  float alpha = (1.0 - exp(-light * 1.35)) * (1.0 - smoothstep(0.18, 0.79, y));
  alpha *= 1.0 - 0.56 * smoothstep(0.055, 0.25, y);
  alpha += (grain(gl_FragCoord.xy)-0.5) * 0.12 * smoothstep(0.0,0.18,alpha);
  fragColor = vec4(c, clamp(alpha,0.0,1.0));
}`;

  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const mix = (a, b, t) => a + (b - a) * t;

  const pathAt = (a, b, t) => {
    let d = "";
    for (let i = 0; i < a.length; i += 2) {
      d += `${i ? "L" : "M"}${mix(a[i], b[i], t).toFixed(2)} ${mix(a[i + 1], b[i + 1], t).toFixed(2)}`;
    }
    return `${d}Z`;
  };

  const parseToken = (draft) => {
    const m = /(^|\s)([@/])([\w-]*)$/.exec(draft);
    if (!m) return null;
    return { kind: m[2] === "@" ? "at" : "slash", query: m[3].toLowerCase(), start: m.index + m[1].length };
  };

  // css cubic-bezier(x1,y1,x2,y2) evaluated at time t (Newton on x, then y)
  function cubicBezier(c, t) {
    const [x1, y1, x2, y2] = c;
    const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
    const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
    const sx = (u) => ((ax * u + bx) * u + cx) * u;
    const sy = (u) => ((ay * u + by) * u + cy) * u;
    const dx = (u) => (3 * ax * u + 2 * bx) * u + cx;
    let u = t;
    for (let i = 0; i < 8; i++) {
      const x = sx(u) - t;
      if (Math.abs(x) < 1e-5) break;
      const d = dx(u);
      if (Math.abs(d) < 1e-6) break;
      u -= x / d;
    }
    u = clamp01(u);
    return sy(u);
  }

  const renderIcon = (icon, size) =>
    typeof icon === "string" ? `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><use href="#${esc(icon)}"/></svg>` : "";

  // arrow ⇄ stop-square morph with the mid-morph pinch and lean (SendGlyph in the source)
  function createSendGlyph(svg, { morphDuration, squash, tilt, reduce }) {
    const path = svg.querySelector("path");
    let value = 0, target = 0, dir = -1, raf = 0, from = 0, startTime = 0;
    const paint = (v) => {
      path.setAttribute("d", pathAt(ARROW_UP, SQUARE, v));
      const goo = reduce || v <= 0 || v >= 1 ? 0 : Math.sin(v * Math.PI);
      const sx = 1 - squash * goo;
      svg.style.transform = goo ? `rotate(${dir * tilt * goo}deg) scale(${sx}, ${1 / sx})` : "";
    };
    paint(0);
    const step = (now) => {
      const k = Math.min(1, (now - startTime) / Math.max(1, morphDuration));
      value = from + (target - from) * cubicBezier(EASE_IN_OUT, k);
      paint(value);
      if (k < 1) { raf = requestAnimationFrame(step); }
      else { raf = 0; value = target; paint(value); }
    };
    return {
      set(busy) {
        const next = busy ? 1 : 0;
        if (next === target) return;
        dir = busy ? 1 : -1;
        if (reduce || morphDuration <= 0) {
          cancelAnimationFrame(raf);
          target = next; value = next; paint(value);
          return;
        }
        cancelAnimationFrame(raf);
        target = next;
        from = value;
        if (from === target) { paint(from); return; }
        startTime = performance.now();
        raf = requestAnimationFrame(step);
      },
    };
  }

  function createPromptBar(props) {
    const root = props.root;
    const field = props.field || root.querySelector(".prompt-bar__field");
    const input = props.input || root.querySelector(".prompt-bar__input");
    const lightCanvas = root.querySelector(".prompt-bar__light");
    const plusBtn = root.querySelector("#btn-plus");
    const agentBtn = root.querySelector("#btn-agent");
    const modelBtn = root.querySelector("#btn-model");
    const effortBtn = root.querySelector("#btn-effort");
    const sendBtn = root.querySelector("#btn-send");
    const sendSvg = sendBtn.querySelector(".prompt-bar__glyph");
    const agentLabel = root.querySelector("#agent-label");
    const modelLabel = root.querySelector("#model-label");
    const effortLabel = root.querySelector("#effort-label");

    const reduce = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    const color = props.color || "#fafafa";
    const sparkBoost = props.sparkBoost ?? 1;
    const maxRows = props.maxRows ?? 5;
    const morphDuration = props.morphDuration ?? 240;
    const squash = props.squash ?? 0.12;
    const tilt = props.tilt ?? 8;

    // reactive-ish state (same shape as the React component's useState cells)
    let sources = [], commands = [], models = [], agents = [], efforts = [];
    let modelKey = "", agentKey = "";
    let plusOpen = false, modelOpen = false, agentOpen = false, effortOpen = false;
    let dismissed = false;
    let active = 0, cursor = 0;
    let effortIndex = 0;
    let illuminated = false, illumTimer = 0, charge = 0;
    let current = { kind: null, query: "", list: [] };
    let menuEl = null, rowEls = [], menuSig = "", glowFresh = false;
    let unmountLight = null;

    const glyph = createSendGlyph(sendSvg, { morphDuration, squash, tilt, reduce });

    // ── style vars from props
    root.style.setProperty("--pb-bg", props.background || "#0f0f11");
    root.style.setProperty("--pb-ink", color);
    root.style.setProperty("--pb-menu", props.menuBackground || "#17171a");
    root.style.setProperty("--pb-spark", props.sparkColor || "#fafafa");
    root.style.setProperty("--pb-w", `${props.width ?? 900}px`);
    root.style.setProperty("--pb-radius", `${props.radius ?? 22}px`);
    root.style.setProperty("--pb-fade", `${LIGHT_DURATION}ms cubic-bezier(0.32, 0, 0.18, 1)`);
    root.style.setProperty("--pb-fill", "linear-gradient(110deg, color-mix(in srgb, var(--pb-spark) 72%, #1a1a1f), var(--pb-spark) 40%, color-mix(in srgb, var(--pb-spark) 60%, white) 60%, var(--pb-spark) 75%, color-mix(in srgb, var(--pb-spark) 68%, #1a1a1f))");
    root.style.setProperty("--pb-press", String(props.pressScale ?? 0.96));

    const currentModel = () => models.find((m) => m.key === modelKey) || models[0] || null;
    const currentAgent = () => agents.find((a) => a.key === agentKey) || agents[0] || null;
    const level = () => efforts[effortIndex] ?? "";
    const fraction = () => effortIndex / Math.max(1, efforts.length - 1);
    const isMaxed = () => efforts.length > 1 && effortIndex === efforts.length - 1;

    const focusInput = () => { try { input.focus({ preventScroll: true }); } catch {} };

    function autosize() {
      input.style.height = "0px";
      const max = LINE * maxRows;
      input.style.height = `${Math.min(input.scrollHeight, max)}px`;
      input.style.overflowY = input.scrollHeight > max ? "auto" : "hidden";
    }

    function updateAccent() {
      root.style.setProperty("--pb-accent", isMaxed() ? "color-mix(in srgb, var(--pb-spark) 62%, var(--pb-ink))" : color);
    }

    function updateEffortUI() {
      const label = level();
      const maxed = isMaxed();
      if (effortLabel && effortLabel.textContent !== label) effortLabel.textContent = label;
      effortBtn.toggleAttribute("data-max", maxed);
      effortBtn.setAttribute("aria-description", label);
      updateAccent();
      if (menuEl && current.kind === "effort") {
        const lvl = menuEl.querySelector(".prompt-bar__level");
        if (lvl && lvl.textContent !== label) lvl.innerHTML = `<span>${esc(label)}</span>`;
        const track = menuEl.querySelector(".prompt-bar__effort-track");
        if (track) {
          track.style.setProperty("--pb-position", `var(--pb-drag, ${fraction()})`);
          track.setAttribute("aria-valuenow", String(effortIndex));
          track.setAttribute("aria-valuetext", label);
          menuEl.querySelectorAll(".prompt-bar__tick").forEach((t, i) => t.toggleAttribute("data-on", i <= effortIndex));
          const tint = menuEl.querySelector(".prompt-bar__tint");
          if (tint) tint.toggleAttribute("data-max", maxed);
        }
      }
    }

    function refreshSend() {
      const busy = !!props.busy?.();
      const has = input.value.trim().length > 0 || !!props.hasAttachments?.();
      const armed = busy || has;
      root.toggleAttribute("data-busy", busy);
      sendBtn.disabled = !armed;
      sendBtn.toggleAttribute("data-armed", armed);
      sendBtn.setAttribute("aria-label", busy ? "Stop" : "Send");
      glyph.set(busy);
    }

    function sync() {
      sources = props.sources?.() || [];
      commands = props.commands?.() || [];
      models = props.models?.() || [];
      agents = props.agents?.() || [];
      efforts = props.efforts?.() || [];
      modelKey = props.modelKey?.() || "";
      agentKey = props.agentKey?.() || "";
      const ev = String(props.effortValue?.() ?? "").toLowerCase();
      if (efforts.length) {
        const found = efforts.findIndex((l) => String(l).toLowerCase() === ev);
        if (found >= 0) effortIndex = found;
        else {
          const mx = efforts.findIndex((l) => String(l).toLowerCase() === "max");
          effortIndex = mx >= 0 ? mx : efforts.length - 1;
        }
      } else effortIndex = 0;

      const m = currentModel();
      if (modelLabel) modelLabel.textContent = m ? m.name : "model";
      modelBtn.classList.toggle("hidden", models.length === 0);
      modelBtn.title = m ? m.name : "Model";
      modelBtn.setAttribute("aria-description", m ? m.name : "");
      const a = currentAgent();
      if (agentLabel) agentLabel.textContent = a ? a.name : "agent";
      agentBtn.classList.toggle("hidden", agents.length === 0);
      agentBtn.title = a ? a.name : "Agent";
      agentBtn.setAttribute("aria-description", a ? a.name : "");
      effortBtn.classList.toggle("hidden", efforts.length === 0);

      updateEffortUI();
      syncIlluminated();
      recompute();
    }

    // ── max-effort light: mount / unmount the WebGL fluted-glass canvas
    function mountLight() {
      if (unmountLight || !lightCanvas) return;
      const canvas = lightCanvas;
      const gl = canvas.getContext("webgl2", { premultipliedAlpha: false, antialias: false, depth: false });
      if (!gl) return;
      const still = reduce || sparkBoost <= 0;
      let frame = 0, last = 0, t = 0, energy = 0, visible = false, program = null, uTime = null, uPower = null;
      charge = still ? 0 : 1;

      const draw = (now) => {
        const dt = last ? Math.min((now - last) / 1000, 0.05) : 0;
        last = now;
        charge *= Math.exp(-3.2 * dt);
        energy += (charge - energy) * (1 - Math.exp(-12 * dt));
        t += dt * (0.52 + energy * 0.82);
        gl.uniform1f(uTime, t);
        gl.uniform1f(uPower, energy);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        if (!still) frame = requestAnimationFrame(draw);
      };
      const syncFrame = () => {
        cancelAnimationFrame(frame);
        last = 0;
        if (visible && program) draw(performance.now());
      };
      const init = () => {
        const next = gl.createProgram();
        if (!next) return;
        const attach = (type, source) => {
          const shader = gl.createShader(type);
          if (!shader) return;
          gl.shaderSource(shader, source);
          gl.compileShader(shader);
          gl.attachShader(next, shader);
          gl.deleteShader(shader);
        };
        attach(gl.VERTEX_SHADER, VERTEX);
        attach(gl.FRAGMENT_SHADER, FRAGMENT);
        gl.linkProgram(next);
        if (!gl.getProgramParameter(next, gl.LINK_STATUS)) { gl.deleteProgram(next); return; }
        program = next;
        gl.useProgram(program);
        uTime = gl.getUniformLocation(program, "time");
        uPower = gl.getUniformLocation(program, "power");
        const rgb = getComputedStyle(canvas).color.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/);
        const [r, g, b] = rgb ? rgb.slice(1).map(Number) : [250, 250, 250];
        gl.uniform3f(gl.getUniformLocation(program, "accent"), r / 255, g / 255, b / 255);
        syncFrame();
      };
      const lost = (event) => { event.preventDefault(); cancelAnimationFrame(frame); program = null; };
      const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; syncFrame(); });
      observer.observe(canvas);
      canvas.addEventListener("webglcontextlost", lost);
      canvas.addEventListener("webglcontextrestored", init);
      init();
      unmountLight = () => {
        observer.disconnect();
        canvas.removeEventListener("webglcontextlost", lost);
        canvas.removeEventListener("webglcontextrestored", init);
        cancelAnimationFrame(frame);
        gl.useProgram(null);
        if (program) gl.deleteProgram(program);
        program = null;
        unmountLight = null;
      };
    }

    function setIllum(on) {
      illuminated = on;
      if (lightCanvas) lightCanvas.toggleAttribute("data-on", on);
      if (on) mountLight();
      else if (unmountLight) unmountLight();
    }

    function syncIlluminated() {
      const maxed = isMaxed();
      if (illuminated === maxed) return;
      clearTimeout(illumTimer);
      if (maxed || reduce) { setIllum(maxed); return; }
      illumTimer = setTimeout(() => setIllum(false), LIGHT_DURATION);
    }

    // ── selection / send
    function setEffort(i) {
      const next = Math.max(0, Math.min(efforts.length - 1, i));
      if (next === effortIndex) return;
      effortIndex = next;
      updateEffortUI();
      syncIlluminated();
      props.onEffortChange?.(efforts[next], next);
    }

    function pick(row) {
      const kind = current.kind;
      if (kind === "model") {
        props.onModelPick?.(row.key);
        modelOpen = false;
        focusInput();
        sync();
        return;
      }
      if (kind === "agent") {
        props.onAgentPick?.(row.key);
        agentOpen = false;
        focusInput();
        sync();
        return;
      }
      const tok = parseToken(input.value);
      const head = tok ? input.value.slice(0, tok.start) : input.value;
      if (row.attach) {
        input.value = head;
        dismissed = false;
        plusOpen = false;
        try { props.onAttach?.(); } catch {}
        autosize();
        focusInput();
        recompute();
        return;
      }
      if (kind === "at") input.value = `${head}@${row.name} `;
      else if (kind === "slash") input.value = `${head}${row.name} `;
      dismissed = false;
      plusOpen = false;
      autosize();
      focusInput();
      recompute();
    }

    function send() {
      if (props.busy?.()) return;
      const draft = input.value.trim();
      if (!draft && !props.hasAttachments?.()) return;
      if (props.canSendNow && !props.canSendNow()) { props.onBlocked?.(); return; }
      const m = currentModel();
      const meta = {
        model: m ? m.key : null,
        agent: currentAgent() ? currentAgent().key : null,
        effort: level(),
        attachments: props.getAttachments?.() || [],
      };
      const res = props.onSend?.(draft, meta);
      if (res === false) return;
      // async host (KaliCode): it calls pb.clearDraft() itself once the request lands, so a
      // failed post keeps the draft in the field
      if (res && typeof res.then === "function") return;
      input.value = "";
      dismissed = false;
      closeMenus();
      autosize();
      focusInput();
    }

    function insertText(text) {
      const start = input.selectionStart ?? input.value.length;
      const end = input.selectionEnd ?? input.value.length;
      const add = (input.value && start > 0 && !/\s$/.test(input.value.slice(0, start)) ? " " : "") + text;
      input.value = input.value.slice(0, start) + add + input.value.slice(end);
      const pos = start + add.length;
      input.selectionStart = input.selectionEnd = pos;
      autosize();
      dismissed = false;
      focusInput();
      recompute();
    }

    function clearDraft() {
      input.value = "";
      dismissed = false;
      closeMenus();
      autosize();
      recompute();
    }

    function menuHtml() {
      const kind = current.kind, list = current.list, query = current.query;
      if (kind === "effort") {
        const n = efforts.length, idx = effortIndex, maxed = isMaxed();
        const ticks = efforts.map((label, i) => `<span class="prompt-bar__tick" ${i <= idx ? "data-on" : ""} style="left:${(100 * i) / Math.max(1, n - 1)}%"></span>`).join("");
        return `<div class="prompt-bar__level"><span>${esc(level())}</span></div>
          <div class="prompt-bar__effort-track" role="slider" tabindex="0" aria-label="Reasoning effort" aria-valuemin="0" aria-valuemax="${n - 1}" aria-valuenow="${idx}" aria-valuetext="${esc(level())}" style="--pb-position: var(--pb-drag, ${fraction()})">
            <span class="prompt-bar__rail">
              <span class="prompt-bar__fill"><span class="prompt-bar__tint" ${maxed ? "data-max" : ""}></span></span>
              ${ticks}
              <span class="prompt-bar__thumb"></span>
            </span>
          </div>`;
      }
      const check = (on) => `<span class="prompt-bar__row-check" ${on ? "data-on" : ""}><svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-check"/></svg></span>`;
      const rows = list.map((row, i) => {
        let inner = "";
        if (kind === "at") inner += `<span class="prompt-bar__row-icon">${renderIcon(row.icon, 15)}</span>`;
        inner += `<span class="prompt-bar__row-name">${esc(row.name)}</span>`;
        if (row.description) inner += `<span class="prompt-bar__row-desc">${esc(row.description)}</span>`;
        if (kind === "model") {
          inner += `${row.tag ? `<span class="prompt-bar__row-tag">${esc(row.tag)}</span>` : ""}${check(row.key === currentModel()?.key)}`;
        } else if (kind === "agent") {
          inner += check(row.key === currentAgent()?.key);
        }
        return `<button type="button" role="option" tabindex="-1" id="pb-menu-${i}" class="prompt-bar__row" aria-selected="${i === cursor ? "true" : "false"}" data-idx="${i}">${inner}</button>`;
      }).join("");
      const empty = list.length ? "" : `<div class="prompt-bar__empty">No matches for “${esc(query)}”</div>`;
      return `<span class="prompt-bar__glow" aria-hidden="true"></span>${rows}${empty}`;
    }

    function syncSelection() {
      if (!menuEl || current.kind === "effort") return;
      rowEls.forEach((r, i) => r.setAttribute("aria-selected", i === cursor ? "true" : "false"));
      if (rowEls[cursor]) input.setAttribute("aria-activedescendant", rowEls[cursor].id);
      else input.removeAttribute("aria-activedescendant");
    }

    function scrollGlow(fresh) {
      if (!menuEl) return;
      const glow = menuEl.querySelector(".prompt-bar__glow");
      if (!glow) return;
      const row = rowEls[cursor];
      if (!row) { glow.style.opacity = "0"; return; }
      const isFresh = !!fresh || glowFresh;
      if (isFresh) glow.style.transition = "none";
      const menu = row.parentElement;
      if (menu) {
        if (row.offsetTop < menu.scrollTop) menu.scrollTop = row.offsetTop;
        if (row.offsetTop + row.offsetHeight > menu.scrollTop + menu.clientHeight) menu.scrollTop = row.offsetTop + row.offsetHeight - menu.clientHeight;
      }
      glow.style.top = `${row.offsetTop}px`;
      glow.style.height = `${row.offsetHeight}px`;
      glow.style.opacity = "1";
      if (isFresh) { void glow.offsetHeight; glow.style.transition = ""; glowFresh = false; }
    }

    function bindMenu() {
      const kind = current.kind;
      menuEl.addEventListener("mousedown", (e) => { if (e.target.closest(".prompt-bar__row")) e.preventDefault(); });
      menuEl.addEventListener("click", (e) => {
        const row = e.target.closest(".prompt-bar__row");
        if (!row) return;
        const item = current.list[Number(row.dataset.idx)];
        if (item) pick(item);
      });
      menuEl.addEventListener("pointermove", (e) => {
        if (e.pointerType !== "mouse") return;
        const row = e.target.closest(".prompt-bar__row");
        if (!row) return;
        const idx = Number(row.dataset.idx);
        if (idx !== cursor) { active = idx; cursor = idx; syncSelection(); scrollGlow(false); }
      });
      if (kind !== "effort") return;
      const track = menuEl.querySelector(".prompt-bar__effort-track");
      if (!track) return;
      const fromPointer = (e) => {
        const rect = track.getBoundingClientRect();
        const k = (e.clientX - rect.left - 14) / Math.max(1, rect.width - 28);
        const position = efforts.length > 1 ? clamp01(k) : 0;
        track.style.setProperty("--pb-drag", String(position));
        setEffort(Math.round(position * (efforts.length - 1)));
      };
      track.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 || !e.isPrimary) return;
        try { track.setPointerCapture(e.pointerId); } catch {}
        try { track.focus({ preventScroll: true }); } catch {}
        fromPointer(e);
      });
      track.addEventListener("pointermove", (e) => { if (track.hasPointerCapture(e.pointerId)) fromPointer(e); });
      track.addEventListener("lostpointercapture", () => track.style.removeProperty("--pb-drag"));
      track.addEventListener("keydown", (e) => {
        let step = 0;
        if (e.key === "ArrowRight" || e.key === "ArrowUp") step = 1;
        else if (e.key === "ArrowLeft" || e.key === "ArrowDown") step = -1;
        if (step) { e.preventDefault(); setEffort(effortIndex + step); }
        else if (e.key === "Home") { e.preventDefault(); setEffort(0); }
        else if (e.key === "End") { e.preventDefault(); setEffort(efforts.length - 1); }
        else if (e.key === "Escape" || e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          dismissed = true;
          effortOpen = false;
          recompute();
          focusInput();
        }
      });
    }

    function renderMenu() {
      const kind = current.kind;
      if (!kind) {
        if (menuEl) { menuEl.remove(); menuEl = null; rowEls = []; menuSig = ""; }
        input.removeAttribute("aria-controls");
        input.removeAttribute("aria-activedescendant");
        return;
      }
      const curKey = kind === "model" ? (currentModel()?.key || "") : kind === "agent" ? (currentAgent()?.key || "") : "";
      const sig = `${kind}|${current.query}|${current.list.map((r) => r.key).join(",")}|${curKey}`;
      if (menuEl && sig === menuSig) {
        syncSelection();
        scrollGlow(false);
        return;
      }
      menuSig = sig;
      const wasOpen = !!menuEl;
      if (menuEl) menuEl.remove();
      rowEls = [];
      menuEl = document.createElement("div");
      menuEl.className = "prompt-bar__menu";
      menuEl.id = "pb-menu";
      menuEl.dataset.kind = kind;
      // the pop-in animation belongs to opening the menu, not to typing a query
      if (wasOpen) menuEl.style.animation = "none";
      if (kind === "effort") {
        menuEl.setAttribute("role", "dialog");
        menuEl.setAttribute("aria-label", "Effort");
      } else {
        menuEl.setAttribute("role", current.list.length ? "listbox" : "status");
        menuEl.setAttribute("aria-label", kind === "at" ? "Sources" : kind === "slash" ? "Commands" : kind === "model" ? "Models" : "Agents");
      }
      menuEl.innerHTML = menuHtml();
      root.insertBefore(menuEl, field);
      rowEls = Array.from(menuEl.querySelectorAll(".prompt-bar__row"));
      glowFresh = true;
      bindMenu();
      input.setAttribute("aria-controls", menuEl.id);
      syncSelection();
      if (kind === "effort") {
        input.removeAttribute("aria-activedescendant");
        const track = menuEl.querySelector(".prompt-bar__effort-track");
        if (track) { try { track.focus({ preventScroll: true }); } catch {} }
      } else {
        scrollGlow(true);
      }
    }

    function renderTriggers() {
      plusBtn.toggleAttribute("data-on", plusOpen);
      plusBtn.setAttribute("aria-expanded", plusOpen ? "true" : "false");
      modelBtn.toggleAttribute("data-on", modelOpen);
      modelBtn.setAttribute("aria-expanded", modelOpen ? "true" : "false");
      agentBtn.toggleAttribute("data-on", agentOpen);
      agentBtn.setAttribute("aria-expanded", agentOpen ? "true" : "false");
      effortBtn.toggleAttribute("data-on", effortOpen);
      effortBtn.setAttribute("aria-expanded", effortOpen ? "true" : "false");
    }

    function recompute() {
      const draft = input.value;
      const tok = dismissed || modelOpen || agentOpen || effortOpen ? null : parseToken(draft);
      const kind = plusOpen ? "at" : (tok ? tok.kind : (modelOpen ? "model" : (agentOpen ? "agent" : (effortOpen && efforts.length ? "effort" : null))));
      const query = plusOpen ? "" : (tok ? tok.query : "");
      let list = [];
      if (kind === "at") list = sources.filter((s) => String(s.name || "").toLowerCase().includes(query));
      else if (kind === "slash") list = commands.filter((c) => String(c.name || "").replace(/^\//, "").toLowerCase().startsWith(query));
      else if (kind === "model") list = models;
      else if (kind === "agent") list = agents;
      current = { kind, query, list };
      cursor = Math.min(active, Math.max(0, list.length - 1));
      renderMenu();
      renderTriggers();
      refreshSend();
      updateAccent();
      syncIlluminated();
    }

    function closeMenus() {
      plusOpen = false; modelOpen = false; agentOpen = false; effortOpen = false;
      recompute();
    }

    // ── events
    input.addEventListener("input", () => {
      if (isMaxed() && !reduce && sparkBoost > 0) charge = Math.min(1, charge + 0.38 * sparkBoost);
      dismissed = false;
      plusOpen = false; modelOpen = false; agentOpen = false; effortOpen = false;
      active = 0;
      autosize();
      recompute();
    });

    input.addEventListener("keydown", (e) => {
      if (e.isComposing) return;
      const kind = current.kind;
      if (kind && current.list.length) {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          active = (cursor + (e.key === "ArrowDown" ? 1 : current.list.length - 1)) % current.list.length;
          recompute();
          return;
        }
        if ((e.key === "Enter" && !e.shiftKey) || (e.key === "Tab" && !e.shiftKey)) {
          e.preventDefault();
          const row = current.list[cursor];
          if (row) pick(row);
          return;
        }
      }
      if (e.key === "Escape") {
        if (kind) { e.preventDefault(); dismissed = true; closeMenus(); }
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        send();
      }
    });

    field.addEventListener("pointerdown", (e) => {
      if (e.target === field || e.target === input) closeMenus();
    });
    field.addEventListener("click", (e) => {
      if (!e.target.closest("button")) focusInput();
    });

    root.addEventListener("focusout", (e) => {
      if (e.relatedTarget && !root.contains(e.relatedTarget)) {
        dismissed = true;
        closeMenus();
      }
    });

    document.addEventListener("pointerdown", (e) => {
      if (current.kind && !root.contains(e.target)) {
        dismissed = true;
        closeMenus();
      }
    });

    plusBtn.addEventListener("click", () => {
      dismissed = true;
      modelOpen = false; agentOpen = false; effortOpen = false;
      active = 0;
      plusOpen = !plusOpen;
      focusInput();
      recompute();
    });
    modelBtn.addEventListener("click", () => {
      dismissed = true;
      plusOpen = false; agentOpen = false; effortOpen = false;
      active = Math.max(0, models.indexOf(currentModel()));
      modelOpen = !modelOpen;
      focusInput();
      recompute();
    });
    agentBtn.addEventListener("click", () => {
      dismissed = true;
      plusOpen = false; modelOpen = false; effortOpen = false;
      active = Math.max(0, agents.indexOf(currentAgent()));
      agentOpen = !agentOpen;
      focusInput();
      recompute();
    });
    effortBtn.addEventListener("click", () => {
      dismissed = true;
      plusOpen = false; modelOpen = false; agentOpen = false;
      const was = effortOpen;
      effortOpen = !effortOpen;
      recompute();
      if (was) focusInput();
    });

    let pressed = false;
    const setPressed = (v) => { pressed = v; sendBtn.toggleAttribute("data-pressed", v); };
    sendBtn.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !(props.busy?.() || input.value.trim().length > 0 || props.hasAttachments?.())) return;
      setPressed(true);
    });
    ["pointerup", "pointercancel", "pointerleave"].forEach((t) => sendBtn.addEventListener(t, () => { if (pressed) setPressed(false); }));
    sendBtn.addEventListener("click", () => {
      if (props.busy?.()) props.onStop?.();
      else send();
    });
    for (const el of [plusBtn, modelBtn, agentBtn, effortBtn, sendBtn]) {
      el.addEventListener("mousedown", (e) => e.preventDefault());
    }

    // ── init
    if (props.placeholder) input.placeholder = props.placeholder;
    input.setAttribute("rows", "1");
    autosize();
    sync();

    return {
      sync,
      refresh: refreshSend,
      recompute,
      close: closeMenus,
      open(kind) {
        dismissed = true;
        plusOpen = kind === "at";
        modelOpen = kind === "model";
        agentOpen = kind === "agent";
        effortOpen = kind === "effort";
        active = kind === "model" ? Math.max(0, models.indexOf(currentModel())) : kind === "agent" ? Math.max(0, agents.indexOf(currentAgent())) : 0;
        recompute();
        if (kind !== "effort") focusInput();
      },
      isOpen: () => !!current.kind,
      escape() {
        if (!current.kind) return false;
        dismissed = true;
        closeMenus();
        return true;
      },
      clearDraft,
      insertText,
      autosize,
      focus: focusInput,
      get open() { return current.kind; },
    };
  }

  window.createPromptBar = createPromptBar;
})();
