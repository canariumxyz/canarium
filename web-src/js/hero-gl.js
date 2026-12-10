// The hero subject, live: the glass canary as a dense greyscale scan (scan-gl.js) inside a thin wireframe box.
// Overlays drawn from the 3D projection every frame: three solid blue nodes (eye / wing / breast) with mono labels and a
// 6-digit id, hairlines from each node down to the HUD only, a ruler of ticks on the box's right edge and a column of
// live block numbers at its top-left corner. Every 6-10 s image tiles of the scan jump sideways (block glitch).
// Renders on demand, 30 fps cap, paused off-screen and in hidden tabs, pixel ratio <= 1.5. die() plays a death.
import { Vector3 } from "three";
import { loadScan, createScan, pixelToObject } from "./scan-gl.js";

const yieldTask = () => new Promise((r) => setTimeout(r, 0)); // split setup into short tasks (keeps blocking time low)
const SVG = "http://www.w3.org/2000/svg";

export async function startHero({ stage, nodes = {}, svg, hud, numCol = null, thumb = null, onGlitch = null }) {
  const meta = await (await fetch("/img/scan/canary.json")).json();
  const scan = await loadScan("/img/scan/canary.png", { depth: meta.depth ?? 0.55 });
  await yieldTask();
  const pr = Math.min(devicePixelRatio || 1, 1.5);
  const S = createScan(scan, { pixelRatio: pr, boxSize: meta.box, distMul: meta.heroDist ?? 1.55, pointScale: 1.5 });
  S.uniforms.uBright.value = 1.25;
  stage.prepend(S.renderer.domElement);
  const anc = Object.fromEntries(Object.entries(meta.nodes).map(([k, [x, y]]) => [k, pixelToObject(scan, x, y)]));
  // labels sit outward from the subject: nodes on its left side label to the left
  for (const [k, el] of Object.entries(nodes)) {
    const [side = "right", gap = 12] = meta.labelSide?.[k] ?? [];
    el.classList.toggle("lab-left", side === "left");
    el.style.setProperty("--lg", gap + "px"); // clears the beak / wing edge so the label sits on empty background
  }
  await yieldTask();

  function size() {
    const r = stage.getBoundingClientRect();
    S.setSize(r.width, r.height, { shiftX: meta.heroShift?.[0] ?? 0.07, shiftY: meta.heroShift?.[1] ?? -0.02 });
  }
  size();

  // ---------------------------------------------------------------- overlay elements
  const lines = {};
  for (const k of Object.keys(nodes)) { const l = document.createElementNS(SVG, "line"); svg.append(l); lines[k] = l; }
  const ruler = document.createElementNS(SVG, "g");
  ruler.setAttribute("class", "ruler");
  svg.append(ruler);
  const TICKS = 5;
  const tickEls = Array.from({ length: TICKS }, () => {
    const g = document.createElementNS(SVG, "g");
    const l = document.createElementNS(SVG, "line"), t = document.createElementNS(SVG, "text");
    l.setAttribute("x1", 0); l.setAttribute("x2", 7); l.setAttribute("y1", 0); l.setAttribute("y2", 0);
    t.setAttribute("x", 11); t.setAttribute("y", 3.5);
    g.append(l, t); ruler.append(g);
    return { g, t };
  });

  // ---------------------------------------------------------------- live loop
  const state = { visible: true, hidden: document.hidden, px: 0, py: 0, tx: 0, ty: 0, death: 0, deathTarget: 0, hot: null, glitch: 0, gUntil: 0, seed: 0, nextGlitch: 4, block: 0, flashAt: 9, nextFlash: 9 };
  const io = new IntersectionObserver(([e]) => { state.visible = e.isIntersecting; wake(); }, { threshold: 0 });
  io.observe(stage);
  document.addEventListener("visibilitychange", () => { state.hidden = document.hidden; wake(); });
  addEventListener("resize", () => { size(); wake(); });
  addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse") return;
    state.tx = (e.clientX / innerWidth - 0.5) * 2;
    state.ty = (e.clientY / innerHeight - 0.5) * 2;
  }, { passive: true });

  const tmp = new Vector3();
  const corner = (x, y, z) => { tmp.set(x, y, z).applyMatrix4(S.rig.matrixWorld).project(S.camera); return tmp; };
  const [bx, by, bz] = meta.box.map((v) => v / 2);
  const t0 = performance.now();
  let raf = 0, last = 0, lastThumb = 0;
  function frame(now) {
    raf = 0;
    if (!state.visible || state.hidden) return;
    if (now - last < 1000 / 30) { raf = requestAnimationFrame(frame); return; }
    last = now;
    const t = (now - t0) / 1000;
    // block glitch every 6-10 s: a short burst of image tiles jumping, new seed each time
    if (t > state.nextGlitch) {
      state.seed = Math.random() * 10;
      state.gUntil = t + 0.45;
      state.nextGlitch = t + 6 + Math.random() * 4;
      onGlitch?.();
    }
    // over-exposed frame (ref sheet row 2 col 1): about once every 20 s the scan blows out to white for ~0.4 s
    if (t > state.nextFlash) { state.flashAt = t; state.nextFlash = t + 18 + Math.random() * 6; }
    const ft = t - state.flashAt;
    const flash = ft >= 0 && ft < 0.9 ? (ft < 0.08 ? ft / 0.08 : Math.exp(-(ft - 0.08) * 4.5)) : 0;
    state.glitch = t < state.gUntil ? 0.6 + 0.4 * Math.random() : Math.max(0, state.glitch - 0.25);
    state.px += (state.tx - state.px) * 0.06;
    state.py += (state.ty - state.py) * 0.06;
    state.death += (state.deathTarget - state.death) * 0.07;
    const scroll = Math.min(1, scrollY / innerHeight);
    S.update(t, { flash, dolly: 0.07, glitch: Math.max(state.glitch, state.death * 0.8), seed: state.seed, death: state.death, rotY: state.px * 0.2 + scroll * 0.5, rotX: state.py * 0.06 + scroll * 0.1 });
    S.render();
    const sr = stage.getBoundingClientRect();
    const W = sr.width, H = sr.height;
    const toPx = (v) => [(v.x * 0.5 + 0.5) * W, (-v.y * 0.5 + 0.5) * H];
    S.rig.updateMatrixWorld();
    // nodes + hairlines (each line ends on its own HUD baseline number, never crossing the copy)
    const hr = hud?.getBoundingClientRect();
    for (const [k, el] of Object.entries(nodes)) {
      if (!anc[k]) continue;
      const [x, y0] = toPx(tmp.copy(anc[k]).applyMatrix4(S.rig.matrixWorld).project(S.camera));
      const y = y0 - state.death * 160;
      el.style.transform = `translate3d(${(x - el.offsetWidth / 2).toFixed(1)}px, ${(y - el.offsetHeight / 2).toFixed(1)}px, 0)`;
      el.style.opacity = String(1 - state.death);
      if (lines[k] && hr) {
        const end = hud.querySelector(`[data-hud-end="${k}"]`)?.getBoundingClientRect();
        const hx = end ? end.left + end.width / 2 - sr.left : hr.left - sr.left + hr.width / 2;
        const hy = (end ? end.top : hr.top) - sr.top - 4;
        lines[k].setAttribute("x1", x.toFixed(1)); lines[k].setAttribute("y1", y.toFixed(1));
        lines[k].setAttribute("x2", hx.toFixed(1)); lines[k].setAttribute("y2", hy.toFixed(1));
        lines[k].classList.toggle("hot", state.hot === k);
        lines[k].style.opacity = String(1 - state.death);
      }
    }
    // ruler on the box's right-front edge, block-like numbers
    const top = toPx(corner(bx, by, bz)), bot = toPx(corner(bx, -by, bz));
    tickEls.forEach(({ g, t: txt }, i) => {
      const f = 0.45 + (i / (TICKS - 1)) * 0.5;
      const x = top[0] + (bot[0] - top[0]) * f + 10, y = top[1] + (bot[1] - top[1]) * f;
      g.setAttribute("transform", `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
      if (state.block) txt.textContent = String((state.block + i * 7) % 1e6).padStart(6, "0");
    });
    // HUD thumbnail: a small framed copy of the scan, refreshed twice a second
    if (thumb && now - lastThumb > 500) {
      lastThumb = now;
      const g = thumb.getContext("2d"), c = S.renderer.domElement;
      g.clearRect(0, 0, thumb.width, thumb.height);
      const s = Math.min(c.width, c.height) * 0.7;
      g.drawImage(c, (c.width - s) / 2 + c.width * 0.05, (c.height - s) / 2, s, s, 0, 0, thumb.width, thumb.height);
    }
    raf = requestAnimationFrame(frame);
  }
  function wake() { if (!raf && state.visible && !state.hidden) raf = requestAnimationFrame(frame); }
  S.renderer.compile(S.scene, S.camera); // shader programs now, in their own task, not inside the first frame
  await yieldTask();
  wake();
  return {
    canvas: S.renderer.domElement,
    setHot(k) { state.hot = k; },
    setBlock(b) { state.block = b; },
    glitchNow() { state.seed = Math.random() * 10; state.gUntil = (performance.now() - t0) / 1000 + 0.9; wake(); },
    die() { state.deathTarget = 1; wake(); },
    revive() { state.deathTarget = 0; wake(); },
  };
}
