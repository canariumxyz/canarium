// art/canary.glb (TRELLIS mesh) -> web/assets/canary-points.dat: area-weighted random points on the surface.
// Layout per point (8 bytes): int16 x, y, z (normalised to [-1, 1] on the longest axis) + int8 nx, ny (normal hint).
// Points are sorted by y so the scan shader can slice them; the header is a uint32 count.
import fs from "node:fs";
const N = +(process.argv[2] || 48000);
const glb = fs.readFileSync("art/canary.glb");
const jlen = glb.readUInt32LE(12);
const gltf = JSON.parse(glb.subarray(20, 20 + jlen).toString());
const binStart = 20 + jlen + 8;
const bin = glb.subarray(binStart);
function accessor(i) {
  const a = gltf.accessors[i], v = gltf.bufferViews[a.bufferView];
  const comps = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type];
  const off = (v.byteOffset || 0) + (a.byteOffset || 0);
  const Ctor = { 5126: Float32Array, 5125: Uint32Array, 5123: Uint16Array, 5121: Uint8Array }[a.componentType];
  const stride = v.byteStride ? v.byteStride / Ctor.BYTES_PER_ELEMENT : comps;
  const raw = new Ctor(bin.buffer, bin.byteOffset + off, (a.count - 1) * stride + comps);
  const out = new Float64Array(a.count * comps);
  for (let k = 0; k < a.count; k++) for (let c = 0; c < comps; c++) out[k * comps + c] = raw[k * stride + c];
  return out;
}
const tris = [];
for (const mesh of gltf.meshes) for (const prim of mesh.primitives) {
  const pos = accessor(prim.attributes.POSITION);
  const idx = prim.indices !== undefined ? accessor(prim.indices) : Float64Array.from({ length: pos.length / 3 }, (_, i) => i);
  for (let t = 0; t < idx.length; t += 3) tris.push([idx[t], idx[t + 1], idx[t + 2]].map((k) => [pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]]));
}
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const areas = tris.map(([a, b, c]) => { const n = cross(sub(b, a), sub(c, a)); return Math.hypot(...n) / 2; });
const cum = [];
areas.reduce((s, x, i) => (cum[i] = s + x), 0);
const total = cum.at(-1);
let seed = 12345;
const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
const pts = [];
for (let i = 0; i < N; i++) {
  const r = rnd() * total;
  let lo = 0, hi = cum.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < r) lo = m + 1; else hi = m; }
  const [a, b, c] = tris[lo];
  let u = rnd(), v = rnd();
  if (u + v > 1) { u = 1 - u; v = 1 - v; }
  const p = [0, 1, 2].map((k) => a[k] + u * (b[k] - a[k]) + v * (c[k] - a[k]));
  const n = cross(sub(b, a), sub(c, a)); const l = Math.hypot(...n) || 1;
  pts.push({ p, n: n.map((x) => x / l) });
}
const min = [0, 1, 2].map((k) => Math.min(...pts.map((q) => q.p[k])));
const max = [0, 1, 2].map((k) => Math.max(...pts.map((q) => q.p[k])));
const ctr = min.map((m, k) => (m + max[k]) / 2);
const scale = Math.max(...max.map((m, k) => m - min[k])) / 2;
pts.sort((x, y) => x.p[1] - y.p[1]);
const buf = Buffer.alloc(4 + N * 8);
buf.writeUInt32LE(N, 0);
pts.forEach((q, i) => {
  const o = 4 + i * 8;
  for (let k = 0; k < 3; k++) buf.writeInt16LE(Math.round(((q.p[k] - ctr[k]) / scale) * 32767), o + k * 2);
  buf.writeInt8(Math.round(q.n[0] * 127), o + 6);
  buf.writeInt8(Math.round(q.n[1] * 127), o + 7);
});
fs.writeFileSync("web/assets/canary-points.dat", buf);
fs.writeFileSync("art/points-preview.json", JSON.stringify(pts.filter((_, i) => i % 4 === 0).map((q) => [((q.p[0] - ctr[0]) / scale), ((q.p[1] - ctr[1]) / scale), ((q.p[2] - ctr[2]) / scale)])));
console.log(`${N} points from ${tris.length} triangles, extents`, max.map((m, k) => (m - min[k]).toFixed(3)).join(" "), `-> ${buf.length} bytes`);
