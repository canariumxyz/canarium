// The pinned scroll story (homepage #story, desktop with smooth scroll only). One stage stays in the middle while five
// steps scrub past: calm canary -> flicker with the news dates drifting by -> live bounty -> the death (scrubbed by the
// scroll, block glitch, payout counter) -> the scan reforms as the lifeboat. With WebGL the stage is the live scan engine
// (canary + lifeboat clouds in one renderer, drawn only while the section is on screen, 30 fps cap); without it the five
// pre-rendered stills crossfade. Phones, reduced motion and keyboard-only reading get the static five panels (CSS).
import { $, $$, fmt, glitch, setText } from "./common.js";

const STEPS = 5;
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const ease = (x) => 1 - Math.pow(1 - clamp(x), 3);

export async function startStory({ gsap, ScrollTrigger, lenis, useGL, paidUsdg = 0 }) {
  const sec = $("[data-story]");
  if (!sec) return null;
  const stage = $("[data-story-stage]", sec);
  const steps = $$(".sstep", sec);
  const rail = $$("[data-story-rail] button", sec);
  const stills = $$("[data-still]", stage);
  const dates = $("[data-story-dates]", sec);
  const tags = $("[data-story-tags]", stage);
  sec.classList.add("pinned");
  stills.forEach((im) => { im.loading = "eager"; });

  const st = { p: 0, step: -1, local: 0, glitched: false };
  let gl = null;
  const st0 = ScrollTrigger.create({
    trigger: sec, start: "top top", end: () => "+=" + innerHeight * 4.2, pin: true, scrub: true, anticipatePin: 1,
    onUpdate: (self) => { st.p = self.progress; apply(); gl?.wake(); },
    onToggle: (self) => sec.classList.toggle("live", self.isActive),
  });

  function apply() {
    const f = clamp(st.p) * STEPS;
    const step = Math.min(STEPS - 1, Math.floor(f));
    st.local = f - step;
    if (step !== st.step) {
      st.step = step;
      steps.forEach((el, i) => el.classList.toggle("active", i === step));
      rail.forEach((b, i) => (i === step ? b.setAttribute("aria-current", "step") : b.removeAttribute("aria-current")));
      stills.forEach((im, i) => im.classList.toggle("on", i === step));
      sec.dataset.step = String(step);
      if (step !== 3) st.glitched = false;
    }
    // step 2: the news dates drift up past the stage; step 4: the payout counter runs with the scroll
    if (dates) dates.style.transform = `translate3d(0, ${(60 - (step === 1 ? st.local : step > 1 ? 1 : 0) * 120).toFixed(1)}%, 0)`;
    if (tags) tags.classList.toggle("on", step === 0 || step === 2);
    if (step === 3) {
      setText("[data-chip-paid]", fmt.int(Math.round(paidUsdg * ease(st.local * 1.3))));
      if (!st.glitched && st.local > 0.12) { st.glitched = true; glitch(stage, { source: gl?.canvas || stills[3], ms: 650, strength: 0.7, rect: [0.25, 0.08, 0.5, 0.84] }); }
    } else if (step > 3) setText("[data-chip-paid]", fmt.int(paidUsdg));
  }
  rail.forEach((b, i) => b.addEventListener("click", () => {
    const y = st0.start + ((i + 0.5) / STEPS) * (st0.end - st0.start);
    lenis ? lenis.scrollTo(y, { duration: 1.1 }) : scrollTo({ top: y, behavior: "smooth" });
  }));
  // keyboard: tabbing into a step's text jumps the scroll to that step
  steps.forEach((el, i) => el.addEventListener("focusin", () => rail[i].click()));
  apply();
  if (useGL) gl = await startGL(stage, st).catch(() => null);
  if (gl) sec.classList.add("story-gl");
  return { trigger: st0 };
}

async function startGL(stage, st) {
  const [{ loadScan, createScan, makeCloud }] = await Promise.all([import("./scan-gl.js")]);
  const meta = await (await fetch("/img/scan/canary.json")).json();
  const [canary, boat] = await Promise.all([loadScan("/img/scan/canary.png", { depth: meta.depth ?? 0.55 }), loadScan("/img/scan/boat.png", { depth: 0.55, minPoints: 48000 })]);
  const S = createScan(canary, { pixelRatio: Math.min(devicePixelRatio || 1, 1.5), boxSize: meta.box, distMul: 1.25, pointScale: 1.45 });
  S.uniforms.uBright.value = 1.2;
  const B = makeCloud(boat);
  B.uniforms.uBand.value = S.uniforms.uBand.value;
  B.uniforms.uBright.value = 1.15;
  B.cloud.scale.setScalar(0.92);
  S.rig.add(B.cloud);
  S.renderer.domElement.className = "story-canvas";
  stage.prepend(S.renderer.domElement);
  const size = () => { const r = stage.getBoundingClientRect(); S.setSize(r.width, r.height); B.uniforms.uScale.value = S.uniforms.uScale.value * (canary.S / boat.S); };
  size();
  addEventListener("resize", size);
  let visible = false, raf = 0, last = 0;
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; wake(); }).observe(stage);
  const t0 = performance.now();
  function frame(now) {
    raf = 0;
    if (!visible || document.hidden) return;
    if (now - last < 1000 / 30) { raf = requestAnimationFrame(frame); return; }
    last = now;
    const t = (now - t0) / 1000, k = st.step, l = st.local;
    let glitch = 0, death = 0, flash = 0, bands = 0.3, rotY = 0;
    if (k === 1) { glitch = (0.25 + 0.6 * Math.abs(Math.sin(t * 7.3)) * (Math.sin(t * 2.1) > 0.2 ? 1 : 0.2)) * ease(l * 2); bands = 0.3 + 2 * l; flash = Math.sin(t * 3.1) > 0.97 ? 0.4 : 0; }
    if (k === 2) { rotY = 0.18 * ease(l); bands = 0.5; }
    if (k === 3) { death = ease(l * 0.95); glitch = 0.8 * (1 - death * 0.5); bands = 1.5; }
    if (k >= 4) death = 1;
    S.update(t, { sway: 0.6, glitch, death, flash, bands, seed: Math.floor(t * 3) % 9, rotY });
    S.cloud.visible = death < 0.995;
    // the lifeboat assembles out of the canary's dust in step 5 (its own death runs backwards)
    const bd = k >= 4 ? 1 - ease(l * 1.4) : 1;
    B.uniforms.uDeath.value = bd;
    B.uniforms.uTime.value = S.uniforms.uTime.value;
    B.uniforms.uScan.value = S.uniforms.uScan.value;
    B.cloud.visible = bd < 0.995;
    S.render();
    raf = requestAnimationFrame(frame);
  }
  function wake() { if (!raf && visible && !document.hidden) raf = requestAnimationFrame(frame); }
  document.addEventListener("visibilitychange", wake);
  S.renderer.compile(S.scene, S.camera);
  wake();
  return { canvas: S.renderer.domElement, wake };
}
