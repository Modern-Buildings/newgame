import * as THREE from "three";

export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const damp = (a: number, b: number, k: number, dt: number) => lerp(a, b, 1 - Math.exp(-k * dt));
export function angDiff(a: number, b: number) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const rng = mulberry(20240611);
export const rr = (a: number, b: number) => a + (b - a) * rng();
export const pick = <T,>(arr: T[]): T => arr[Math.floor(rng() * arr.length) % arr.length];

// ---- value noise ----
function hash(x: number, y: number) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}
export function vnoise(x: number, y: number) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  return lerp(lerp(hash(xi, yi), hash(xi + 1, yi), u), lerp(hash(xi, yi + 1), hash(xi + 1, yi + 1), u), v);
}
export function fbm(x: number, y: number, o = 4) {
  let a = 0.5, s = 0, f = 1;
  for (let i = 0; i < o; i++) { s += a * vnoise(x * f, y * f); f *= 2; a *= 0.5; }
  return s;
}

// ---- world layout ----
export const CAMP = new THREE.Vector3(-300, 0, 260);
export const KUKH = { bay: new THREE.Vector3(35.4, 0, -60), building: new THREE.Vector3(49, 0, -61) };
export const HOME = new THREE.Vector3(64, 0, 62.2);
export const CROSS_Z = [-340, -240, -140, -40, 60, 160, 260];
export const INNER_X_E = [112, 216];

/** terrain height: flat in town, rolling dunes in the Jarbaib desert. */
export function terrainH(x: number, z: number): number {
  const d = smooth(-105, -190, x);
  if (d <= 0) return 0;
  const dunes = (fbm(x * 0.0065 + 11, z * 0.0065 - 3, 4) - 0.42) * 22 + (fbm(x * 0.03, z * 0.03, 2) - 0.4) * 1.6;
  const trackMask = smooth(16, 70, Math.abs(z - CAMP.z));
  const campMask = smooth(55, 110, Math.hypot(x - CAMP.x, z - CAMP.z));
  const m = Math.min(trackMask, campMask) * d;
  return Math.max(0, dunes * m);
}

// ---- canvas texture helpers ----
export function canvasTex(w: number, h: number, draw: (c: CanvasRenderingContext2D, w: number, h: number) => void, srgb = true, repeat?: [number, number]) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  draw(c.getContext("2d")!, w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]); }
  return t;
}
export function noiseCanvas(c: CanvasRenderingContext2D, w: number, h: number, base: string, amt: number) {
  c.fillStyle = base; c.fillRect(0, 0, w, h);
  const img = c.getImageData(0, 0, w, h);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (Math.random() - 0.5) * amt;
    img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n;
  }
  c.putImageData(img, 0, 0);
}

export const V3 = THREE.Vector3;
