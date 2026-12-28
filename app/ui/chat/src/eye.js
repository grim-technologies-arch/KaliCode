// The lids and iris share a fixed character grid. Only their coverage changes.
const home = document.querySelector("#welcome");
const canvas = document.createElement("canvas");
canvas.id = "eye-hero";
canvas.setAttribute("aria-hidden", "true");
home.prepend(canvas);
const ctx = canvas.getContext("2d");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const clamp = n => Math.max(0, Math.min(1, n));
const smooth = n => n * n * (3 - 2 * n);
const glyphs = " .:-=+*xX#%@";
const grid = [];
for (let row = -9; row <= 9; row++) {
  for (let col = -31; col <= 31; col++) {
    const x = col * 4.5, y = row * 6;
    const arch = Math.max(0, 1 - (x / 136) ** 2);
    const grain = (Math.sin(col * 59 + row * 103) + 1) / 2;
    grid.push({x,y,arch,grain});
  }
}

let gazeX = 0, gazeY = 0, dilation = 0;
let pointer, frame, timer, last, blinkAt, active, still;
function paint(open) {
  const scale = Math.min(3, Math.max(2, window.devicePixelRatio));
  if (canvas.width !== Math.round(288 * scale)) {
    canvas.width = Math.round(288 * scale);
    canvas.height = Math.round(120 * scale);
  }
  ctx.setTransform(scale,0,0,scale,0,0);
  ctx.clearRect(0,0,288,120);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = '600 7.5px "JetBrains Mono", monospace';
  ctx.fillStyle = "#edeef4";
  for (const {x,y,arch,grain} of grid) {
    if (!arch) continue;
    const seam = 13 * arch;
    const top = seam - 61 * arch * open;
    const bottom = seam + 32 * arch * open;
    const edge = Math.min(y - top, bottom - y);
    const lid = clamp(1 - Math.abs(edge) / 7);
    if (edge < -7) continue;
    const dx = x - gazeX, dy = y - gazeY;
    const radius = Math.hypot(dx,dy);
    const pupil = 15 + 4 * dilation;
    const glint = clamp(1.8 - Math.hypot(dx + 8,dy + 9) / 6);
    const spokes = Math.cos(27 * Math.atan2(dy,dx) + radius * .09);
    const iris = (.68 + .15 * spokes + .17 * grain + .17 * Math.cos(radius * .45))
      * clamp((40 - radius) / 4) * clamp((radius - pupil) / 3);
    const white = (.13 + grain * .19) * clamp((radius - 43) / 9) * clamp(edge / 11);
    const ink = Math.max(lid, clamp(edge / 4) * Math.max(glint, iris, white));
    if (ink < .05) continue;
    ctx.globalAlpha = clamp(.12 + ink * 1.1);
    ctx.fillText(glyphs[Math.ceil(clamp(ink) * (glyphs.length - 1))],144 + x,60 + y);
  }
  ctx.globalAlpha = 1;
}

function wake() {
  if (!active || still || frame) return;
  clearTimeout(timer);
  frame = requestAnimationFrame(tick);
}
function tick(now) {
  frame = 0;
  const rect = canvas.getBoundingClientRect();
  const dx = pointer ? pointer.x - rect.left - rect.width / 2 : 0;
  const dy = pointer ? pointer.y - rect.top - rect.height / 2 : 0;
  const distance = Math.hypot(dx,dy);
  const norm = Math.hypot(155, distance);
  const x = 51 * dx / norm, y = 17 * dy / norm;
  const zoom = pointer ? clamp(1 - distance / 170) : 0;
  const dt = Math.min(48, now - last);
  last = now;
  const follow = 1 - Math.exp(-dt / 75);
  gazeX += (x - gazeX) * follow;
  gazeY += (y - gazeY) * follow;
  dilation += (zoom - dilation) * (1 - Math.exp(-dt / 160));
  const age = now - blinkAt;
  const open = age < 85 ? 1 - smooth(clamp(age / 85)) : smooth(clamp((age - 104) / 155));
  if (age >= 259) blinkAt = now + 3500 + Math.random() * 4000;
  paint(open);
  if ((age >= 0 && age < 259) || Math.hypot(x-gazeX,y-gazeY,zoom-dilation) > .01) wake();
  else timer = setTimeout(wake, Math.max(0,blinkAt-now));
}
function sync() {
  cancelAnimationFrame(frame);
  frame = 0;
  clearTimeout(timer);
  active = !document.hidden && !home.classList.contains("hidden");
  still = reduced.matches || document.body.classList.contains("still");
  last = performance.now();
  blinkAt = last + 2800;
  if (!active) return;
  if (still) {
    gazeX = gazeY = dilation = 0;
    paint(1);
  } else wake();
}
function reset() { pointer = null; wake(); }
window.addEventListener("pointermove", e => {
  if (e.pointerType === "touch") return;
  pointer = {x:e.clientX, y:e.clientY};
  wake();
}, {passive:true});
document.documentElement.addEventListener("pointerleave", reset);
window.addEventListener("blur", reset);
document.addEventListener("visibilitychange",sync);
reduced.addEventListener("change",sync);
const observer = new MutationObserver(sync);
for (const target of [home,document.body]) observer.observe(target,{attributeFilter:["class"]});
const resize = new ResizeObserver(wake);
resize.observe(canvas);
resize.observe(home);
document.fonts.load('600 7.5px "JetBrains Mono"').then(sync,sync);
sync();
