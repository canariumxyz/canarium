// The scan engine (ref motion-3-1): a photographic subject turned into a dense greyscale point scan.
// Source = a scan map PNG made by tools/scan-prep.py (R luminance, G depth, B edge, A mask). Every masked pixel on a kept
// row becomes a point (2 of 3 rows kept = visible scanlines), z from depth, colour from luminance with a cool tint.
// Motion lives in the vertex shader: breathing, 4 horizontal slices that drift sideways, image-tile block glitch,
// a moving scan band and the death (the scan falls apart). Shared by the live hero and the still/loop renderer.
import {
  WebGLRenderer, Scene, PerspectiveCamera, BufferGeometry, BufferAttribute, ShaderMaterial, Points, CustomBlending,
  OneFactor, OneMinusSrcAlphaFactor, AddEquation, BoxGeometry, EdgesGeometry, LineSegments, LineBasicMaterial, Group, Vector3, Vector4,
} from "three";

const VERT = /* glsl */ `
uniform float uTime, uScale, uGlitch, uSeed, uDeath, uScan, uBright, uFlash;
uniform vec4 uBand[4];          // y0, y1, dx, unused (object space)
attribute float aL, aE, aR;
varying float vL, vA, vE;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  vec3 p = position;
  p *= 1.0 + 0.008 * sin(uTime * 1.6);
  for (int i = 0; i < 4; i++) { if (p.y > uBand[i].x && p.y < uBand[i].y) p.x += uBand[i].z; }
  // image-tile block glitch: rectangular cells of the subject jump sideways as whole pictures
  vec2 cell = floor(vec2(position.x * 3.2, position.y * 6.0) + uSeed * 7.0);
  float h = hash(cell + uSeed);
  if (h < uGlitch * 0.32) p.xy += (vec2(hash(cell + 1.7), hash(cell + 3.1) * 0.4) - vec2(0.5, 0.2)) * 0.62;
  float fall = uDeath * uDeath;
  p += vec3((aR - 0.5) * 1.1 * uDeath, -1.4 * fall * (0.3 + aR), (fract(aR * 7.13) - 0.5) * 0.8 * uDeath);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float scan = exp(-pow((position.y - uScan) * 9.0, 2.0));
  // uFlash: the ref's over-exposed frame (highlights blow out to white, points swell)
  vL = aL * uBright * (1.0 + uFlash * 2.6) + uFlash * 0.45 + scan * 0.25 + aE * 0.12;
  vE = scan;
  vA = (0.18 + 0.82 * smoothstep(0.03, 0.35, aL)) * (1.0 - uDeath * 0.7);
  gl_PointSize = uScale * (0.85 + 0.35 * aR) * (1.0 + uFlash * 0.6) / -mv.z;
}`;
const FRAG = /* glsl */ `
varying float vL, vA, vE;
void main() {
  float l = clamp(vL, 0.0, 1.0);
  vec3 c = vec3(pow(l, 1.4)) * vec3(0.94, 0.97, 1.04) + vE * vec3(0.0, 0.02, 0.08);
  float a = vA;
  gl_FragColor = vec4(min(c, vec3(1.0)) * a, a);
}`;

/** Decode a scan map PNG into point arrays. Rows: keep 2 of every 3 (scanlines). Adds sparse edge dust. */
export async function loadScan(url, { minPoints = 64000, dust = 3000, depth = 0.55 } = {}) {
  const blob = await (await fetch(url)).blob();
  const bmp = await createImageBitmap(blob);
  const S = bmp.width;
  const cv = new OffscreenCanvas(S, S);
  const g = cv.getContext("2d", { willReadFrequently: true });
  g.drawImage(bmp, 0, 0);
  const px = g.getImageData(0, 0, S, S).data;
  let masked = 0;
  for (let y = 0; y < S; y++) if (y % 3 !== 2) for (let x = 0; x < S; x++) if (px[(y * S + x) * 4 + 3] > 127) masked++;
  const per = Math.min(3, Math.max(1, Math.ceil(minPoints / Math.max(1, masked))));
  const n = masked * per + dust;
  const pos = new Float32Array(n * 3), L = new Float32Array(n), E = new Float32Array(n), R = new Float32Array(n);
  let k = 0, seed = 1;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let y = 0; y < S; y++) {
    if (y % 3 === 2) continue;
    for (let x = 0; x < S; x++) {
      const o = (y * S + x) * 4;
      if (px[o + 3] <= 127) continue;
      for (let j = 0; j < per; j++, k++) {
        pos[k * 3] = ((x + (j + rnd()) / per) / S - 0.5) * 2;
        pos[k * 3 + 1] = -((y + 0.5) / S - 0.5) * 2;
        pos[k * 3 + 2] = (px[o + 1] / 255 - 0.35) * depth;
        L[k] = px[o] / 255;
        E[k] = px[o + 2] / 255;
        R[k] = rnd();
      }
    }
  }
  // dust: faint fragments thrown off the silhouette, mostly sideways (the ref's broken scan edges)
  for (let d = 0; d < dust && k < n; d++) {
    let x = 0, y = 0, tries = 0;
    do { x = Math.floor(rnd() * S); y = Math.floor(rnd() * S); tries++; } while (px[(y * S + x) * 4 + 3] <= 127 && tries < 40);
    const o = (y * S + x) * 4;
    // thrown off the edge: keep only fragments that land outside the silhouette (a dim point over the bright body
    // would darken it, the blend is premultiplied "over")
    const dx = (rnd() - 0.3) * 0.5 * rnd(), dy = (rnd() - 0.5) * 0.04;
    const nx = Math.round(x + (dx * S) / 2), ny = Math.round(y - (dy * S) / 2);
    if (nx >= 0 && nx < S && ny >= 0 && ny < S && px[(ny * S + nx) * 4 + 3] > 40) continue;
    pos[k * 3] = (x / S - 0.5) * 2 + dx;
    pos[k * 3 + 1] = -(y / S - 0.5) * 2 + dy;
    pos[k * 3 + 2] = (px[o + 1] / 255 - 0.35) * depth + (rnd() - 0.5) * 0.2;
    L[k] = 0.25 + rnd() * 0.5 * (px[o] / 255);
    E[k] = 0;
    R[k] = rnd();
    k++;
  }
  bmp.close?.();
  return { n: k, S, pos, L, E, R, px, depth };
}

/** Object-space position of an image pixel (for nodes and anchors). */
export function pixelToObject(scan, x, y) {
  const o = (Math.round(y) * scan.S + Math.round(x)) * 4;
  return new Vector3((x / scan.S - 0.5) * 2, -(y / scan.S - 0.5) * 2, (scan.px[o + 1] / 255 - 0.35) * scan.depth + 0.02);
}

const BAND_SEEDS = [[0.21, 0.27, 0.9], [0.47, 0.52, 1.7], [0.63, 0.71, 2.3], [0.83, 0.86, 3.1]];

/** One scan as a Points cloud with its own uniforms (a scene can hold two: the story's canary and lifeboat). */
export function makeCloud(scan) {
  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(scan.pos.subarray(0, scan.n * 3), 3));
  geo.setAttribute("aL", new BufferAttribute(scan.L.subarray(0, scan.n), 1));
  geo.setAttribute("aE", new BufferAttribute(scan.E.subarray(0, scan.n), 1));
  geo.setAttribute("aR", new BufferAttribute(scan.R.subarray(0, scan.n), 1));
  const uniforms = {
    uTime: { value: 0 }, uScale: { value: 1 }, uGlitch: { value: 0 }, uSeed: { value: 0 }, uDeath: { value: 0 }, uScan: { value: -3 }, uBright: { value: 1.05 }, uFlash: { value: 0 },
    uBand: { value: BAND_SEEDS.map(() => new Vector4(9, 9, 0, 0)) },
  };
  const mat = new ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG, uniforms, transparent: true, depthWrite: false, premultipliedAlpha: true,
    blending: CustomBlending, blendEquation: AddEquation, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor, blendSrcAlpha: OneFactor, blendDstAlpha: OneMinusSrcAlphaFactor,
  });
  const cloud = new Points(geo, mat);
  cloud.frustumCulled = false;
  return { cloud, uniforms };
}

/**
 * Build the scene. Returns { renderer, camera, rig, cloud, box, setSize(w,h), update(t, opts), render() }.
 * opts for update: { sway, glitch, death, bands (amount 0..1), seed }
 */
export function createScan(scan, { canvas = undefined, alpha = true, pixelRatio = 1, boxSize = [2.15, 2.1, 0.9], fov = 26, distMul = 1.0, pointScale = 1.25 } = {}) {
  const renderer = new WebGLRenderer({ ...(canvas ? { canvas } : {}), antialias: false, alpha, preserveDrawingBuffer: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(pixelRatio);
  renderer.setClearColor(0x000000, 0);
  const scene = new Scene();
  const camera = new PerspectiveCamera(fov, 1, 0.1, 50);
  const rig = new Group();
  scene.add(rig);
  const { cloud, uniforms } = makeCloud(scan);
  rig.add(cloud);
  const box = new LineSegments(new EdgesGeometry(new BoxGeometry(...boxSize)), new LineBasicMaterial({ color: 0xecedf2, transparent: true, opacity: 0.2 }));
  rig.add(box);
  const fitH = boxSize[1] * 1.04;
  let viewH = 1, baseDist = 1;
  // shiftX/shiftY: move the subject on screen by a fraction of the canvas (keeps it right of the headline)
  function setSize(w, h, { shiftX = 0, shiftY = 0 } = {}) {
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(1, h);
    const t = Math.tan((camera.fov * Math.PI) / 360);
    const dist = Math.max(fitH / (2 * t), (boxSize[0] * 1.1) / (2 * t * camera.aspect)) * distMul;
    baseDist = dist;
    camera.position.set(0, 0, dist);
    camera.lookAt(0, 0, 0);
    if (shiftX || shiftY) camera.setViewOffset(w, h, -shiftX * w, -shiftY * h, w, h); else camera.clearViewOffset();
    camera.updateProjectionMatrix();
    viewH = h * renderer.getPixelRatio();
    // one row of the scan map = 2/S object units; a point covers ~1.25 rows so a kept row reads as a solid streak
    uniforms.uScale.value = (pointScale * (2 / scan.S) * viewH) / (2 * t);
  }
  // period (s): when set, every motion term is a whole number of cycles per period, so a rendered loop is seamless
  function update(t, { sway = 1, glitch = 0, death = 0, bands = 1, seed = 0, rotX = 0, rotY = 0, period = 0, flash = 0, dolly = 0 } = {}) {
    const w = period ? (2 * Math.PI) / period : 0;
    const a = (f, k) => (w ? t * w * k : t * f);
    uniforms.uTime.value = w ? Math.sin(a(0, 1)) * 4 : t;
    uniforms.uGlitch.value = glitch;
    uniforms.uSeed.value = seed;
    uniforms.uDeath.value = death;
    uniforms.uFlash.value = flash;
    uniforms.uScan.value = 1.25 - ((period ? t / period : t * 0.18) % 1) * 2.5;
    BAND_SEEDS.forEach(([y, h, ph], i) => {
      const yy = 0.9 - y * 1.8 + Math.sin(a(0.13, 1) + ph) * 0.06;
      const dx = bands * (Math.sin(a(0.37, 2) + ph * 1.9) * 0.09 + (i % 2 ? 0.05 : -0.04));
      uniforms.uBand.value[i].set(yy - h * 0.25, yy + h * 0.25 - 0.06, dx, 0);
    });
    // slow orbit (about +-18 deg, a 30-36 deg turn, ~40 s) with a slight dolly in/out, like the ref's camera circling the head
    rig.rotation.y = (Math.sin(a(0.155, 1)) * 0.25 + Math.sin(a(0.06, 1) + 2) * 0.07) * sway + rotY;
    rig.rotation.x = Math.sin(a(0.11, 1) + 1) * 0.06 * sway + rotX;
    if (dolly) {
      camera.position.z = baseDist * (1 - dolly * (0.5 + 0.5 * Math.sin(a(0.09, 1) - 1.2)));
      camera.position.y = Math.sin(a(0.07, 1)) * baseDist * dolly * 0.5;
      camera.lookAt(0, 0, 0);
    }
  }
  const render = () => renderer.render(scene, camera);
  return { renderer, scene, camera, rig, cloud, box, uniforms, setSize, update, render };
}
