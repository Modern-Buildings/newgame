import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { canvasTex, clamp, noiseCanvas, terrainH, rng } from "./util";
import { paintMaps, tireMaps, fabricMaps, leatherMaps, dashGrainMaps, brushedMetalMaps } from "./pbr";
import type { CarDyn } from "./physics";

const V = THREE.Vector3;
const M4 = new THREE.Matrix4(), EU = new THREE.Euler(), QN = new THREE.Quaternion();

function T(g: THREE.BufferGeometry, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  M4.compose(new V(x, y, z), QN.setFromEuler(EU.set(rx, ry, rz)), new V(1, 1, 1));
  g.applyMatrix4(M4);
  return g;
}
const rbox = (w: number, h: number, d: number, r = 0.02, seg = 2) => new RoundedBoxGeometry(w, h, d, seg, Math.min(r, w / 2 - 0.001, h / 2 - 0.001, d / 2 - 0.001));
const cyl = (rt: number, rb: number, h: number, seg = 16) => new THREE.CylinderGeometry(rt, rb, h, seg);

class Acc {
  m = new Map<string, { mat: THREE.Material; g: THREE.BufferGeometry[] }>();
  add(key: string, mat: THREE.Material, g: THREE.BufferGeometry) {
    let e = this.m.get(key);
    if (!e) { e = { mat, g: [] }; this.m.set(key, e); }
    e.g.push(g.index ? g.toNonIndexed() : g);
  }
  flush(parent: THREE.Object3D, shadow = true) {
    for (const e of this.m.values()) {
      const geo = mergeGeometries(e.g, false);
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, e.mat);
      mesh.castShadow = shadow; mesh.receiveShadow = true;
      parent.add(mesh);
    }
    this.m.clear();
  }
}

function bar(a: THREE.Vector3, b: THREE.Vector3, t1: number, t2: number) {
  const len = a.distanceTo(b);
  const g = new THREE.BoxGeometry(t1, len, t2);
  const q = new THREE.Quaternion().setFromUnitVectors(new V(0, 1, 0), b.clone().sub(a).normalize());
  const m = new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), q, new V(1, 1, 1));
  g.applyMatrix4(m);
  return g;
}
function quad(p0: THREE.Vector3, p1: THREE.Vector3, p2: THREE.Vector3, p3: THREE.Vector3) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([p0, p1, p2, p0, p2, p3].flatMap((p) => [p.x, p.y, p.z]), 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1], 2));
  g.computeVertexNormals();
  return g;
}
/** side profile (z,y) extruded across the car width. Bevels give smooth subdivision-like rounded surfaces. */
function extrudeProfile(pts: [number, number][], width: number, bevel = 0.07, bevelSeg = 4) {
  const s = new THREE.Shape(pts.map(([z, y]) => new THREE.Vector2(z, y)));
  const g = new THREE.ExtrudeGeometry(s, { depth: width - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel * 0.7, bevelSegments: bevelSeg, curveSegments: 6 });
  g.rotateY(-Math.PI / 2);
  g.translate(width / 2 - bevel, 0, 0);
  return g;
}


/** Smooth lofted body block (curved cross-sections, tumblehome, crowned top, plan-view rounded nose/tail). */
function loftBlock(z0: number, z1: number, top: (z: number) => number, bottom: number, hw: (z: number) => number, crown = 0.025, Rs = 0.13, nz = 30) {
  const stations: number[][][] = [];
  const secAt = (z: number) => {
    const T = top(z), W = hw(z), R = Math.min(Rs, (T - bottom) * 0.4, W * 0.45), sideH = T - R - bottom;
    const sx = (t: number) => W * (0.93 + 0.07 * Math.sin(Math.PI * t)) * (1 - 0.035 * t * t);
    const pts: number[][] = [];
    for (let k = 0; k <= 4; k++) { const t = k / 4; pts.push([-sx(t), bottom + sideH * t]); }
    const xt = sx(1) - R, cy = T - R;
    for (let k = 1; k <= 5; k++) { const th = Math.PI - (k / 5) * (Math.PI / 2); pts.push([-xt + R * Math.cos(th), cy + R * Math.sin(th)]); }
    // top surface with crown
    for (let k = 1; k < 8; k++) { const x = -xt + (2 * xt * k) / 8; pts.push([x, T + crown * (1 - (x / xt) * (x / xt))]); }
    for (let k = 0; k <= 4; k++) { const th = Math.PI / 2 - (k / 5) * (Math.PI / 2); pts.push([xt + R * Math.cos(th), cy + R * Math.sin(th)]); }
    for (let k = 4; k >= 0; k--) { const t = k / 4; pts.push([sx(t), bottom + sideH * t]); }
    pts.push([0, bottom - 0.005]);
    return pts;
  };
  for (let i = 0; i <= nz; i++) stations.push(secAt(z0 + ((z1 - z0) * i) / nz));
  const NP = stations[0].length;
  const pos: number[] = [], uv: number[] = [];
  for (let i = 0; i <= nz; i++) for (let j = 0; j < NP; j++) { const z = z0 + ((z1 - z0) * i) / nz; pos.push(stations[i][j][0], stations[i][j][1], z); uv.push((j / NP) * 3, z * 1.3); }
  const idx: number[] = [];
  const cy0 = (bottom + top((z0 + z1) / 2)) / 2, cz0 = (z0 + z1) / 2;
  const orient = (a: number, b: number, c: number, P: number[]) => {
    const ax = P[b * 3] - P[a * 3], ay = P[b * 3 + 1] - P[a * 3 + 1], az = P[b * 3 + 2] - P[a * 3 + 2];
    const bx = P[c * 3] - P[a * 3], by = P[c * 3 + 1] - P[a * 3 + 1], bz = P[c * 3 + 2] - P[a * 3 + 2];
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz2 = ax * by - ay * bx;
    const mx = (P[a * 3] + P[b * 3] + P[c * 3]) / 3, my = (P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3 - cy0, mz = (P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3 - cz0;
    return nx * mx + ny * my + nz2 * mz >= 0 ? [a, b, c] : [a, c, b];
  };
  for (let i = 0; i < nz; i++) for (let j = 0; j < NP; j++) {
    const a = i * NP + j, b = i * NP + ((j + 1) % NP), c = (i + 1) * NP + j, d = (i + 1) * NP + ((j + 1) % NP);
    idx.push(...orient(a, b, c, pos), ...orient(b, d, c, pos));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();
  // flat end caps
  const capPos: number[] = [], capUv: number[] = [];
  for (const [i, ] of [[0], [nz]] as number[][]) {
    const cx = 0, cyy = (top(z0 + ((z1 - z0) * i) / nz) + bottom) / 2, z = z0 + ((z1 - z0) * i) / nz;
    const P: number[] = [cx, cyy, z]; for (let j = 0; j < NP; j++) P.push(stations[i][j][0], stations[i][j][1], z);
    for (let j = 0; j < NP; j++) { const o = orient(0, 1 + j, 1 + ((j + 1) % NP), P); for (const q of o) { capPos.push(P[q * 3], P[q * 3 + 1], P[q * 3 + 2]); capUv.push(P[q * 3] * 2, P[q * 3 + 1] * 2); } }
  }
  const cg = new THREE.BufferGeometry();
  cg.setAttribute("position", new THREE.Float32BufferAttribute(capPos, 3)); cg.setAttribute("uv", new THREE.Float32BufferAttribute(capUv, 2)); cg.computeVertexNormals();
  return mergeGeometries([g.toNonIndexed(), cg], false)!;
}
const smoothFn = (fn: (z: number) => number, win: number) => (z: number) => (fn(z - win) + fn(z - win / 2) + fn(z) + fn(z + win / 2) + fn(z + win)) / 5;
const plin = (pts: [number, number][]) => (z: number) => {
  if (z <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) if (z <= pts[i][0]) { const t = (z - pts[i - 1][0]) / (pts[i][0] - pts[i - 1][0]); return pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t; }
  return pts[pts.length - 1][1];
};

// ---------- shared materials ----------
const plateTexs: THREE.Texture[] = [];
function plateTex() {
  if (plateTexs.length < 5) {
    const n = Math.floor(rng() * 9000 + 1000), letters = "ABDEGHKLMNRSTUWZ";
    const t = canvasTex(256, 64, (c, w, h) => {
      c.fillStyle = "#f2f2ec"; c.fillRect(0, 0, w, h);
      c.strokeStyle = "#111"; c.lineWidth = 4; c.strokeRect(3, 3, w - 6, h - 6);
      c.fillStyle = "#b32020"; c.fillRect(10, 10, 22, 8); c.fillStyle = "#1c7a3a"; c.fillRect(10, 18, 22, 8); c.fillStyle = "#eee"; c.fillRect(10, 26, 22, 8);
      c.fillStyle = "#111"; c.font = "bold 40px Arial"; c.textAlign = "center"; c.textBaseline = "middle";
      c.fillText(`${n}  ${letters[Math.floor(rng() * 16)]}${letters[Math.floor(rng() * 16)]}`, w / 2 + 14, h / 2 + 3);
      c.font = "10px Arial"; c.fillText("OMAN", 21, 52);
    });
    plateTexs.push(t);
  }
  return plateTexs[Math.floor(rng() * plateTexs.length)];
}
let grain: THREE.Texture | null = null;
const getGrain = () => grain ?? (grain = canvasTex(128, 128, (c, w, h) => noiseCanvas(c, w, h, "#808080", 70), false, [4, 4]));

export const lampShared = {
  head: new THREE.MeshStandardMaterial({ color: 0xdfe8ff, emissive: 0xfff2d8, emissiveIntensity: 0.1, roughness: 0.1 }),
  tail: new THREE.MeshStandardMaterial({ color: 0x5a0000, emissive: 0xff1000, emissiveIntensity: 0.2, roughness: 0.2 }),
};

const tirePBR = tireMaps(), fabricPBR = fabricMaps(), leatherPBR = leatherMaps(), dashPBR = dashGrainMaps(), brushedPBR = brushedMetalMaps(), paintPBR = paintMaps();
const rubber = new THREE.MeshStandardMaterial({ color: 0x151516, roughness: 1, normalMap: tirePBR.normal, normalScale: new THREE.Vector2(1.2, 1.2), roughnessMap: tirePBR.rough });
const pillarTrim = new THREE.MeshStandardMaterial({ color: 0x2b2a27, roughness: 0.9, normalMap: fabricPBR.normal, roughnessMap: fabricPBR.rough });
const brakeDisc = new THREE.MeshStandardMaterial({ color: 0x6d6d70, metalness: 0.9, roughness: 0.45 });
const caliper = new THREE.MeshStandardMaterial({ color: 0xb01e1e, metalness: 0.4, roughness: 0.35 });
const chromeM = new THREE.MeshStandardMaterial({ color: 0xdadada, metalness: 1, roughness: 0.12 });
const blackTrim = new THREE.MeshStandardMaterial({ color: 0x101012, roughness: 0.55, metalness: 0.1 });
const rimM = new THREE.MeshStandardMaterial({ color: 0xc4c8ce, metalness: 1, roughness: 1, roughnessMap: brushedPBR.rough, normalMap: brushedPBR.normal });
const glassOpaque = new THREE.MeshPhysicalMaterial({ color: 0x0b1316, roughness: 0.03, metalness: 0.85, clearcoat: 1, side: THREE.DoubleSide });
const glassHero = new THREE.MeshPhysicalMaterial({ color: 0x23323a, roughness: 0.02, metalness: 0.0, transparent: true, opacity: 0.22, side: THREE.DoubleSide, envMapIntensity: 1.6, depthWrite: false });

export interface Spec {
  name: string; L: number; W: number; floorY: number; cowlZ: number; hoodY: number; noseY: number; beltY: number; roofY: number;
  roofFrontZ: number; roofRearZ: number; zN: number; deckY: number; wallY: number; wr: number; axF: number; axR: number; track: number;
  wagon?: boolean; pickup?: boolean; old?: boolean; modern?: boolean; boxy?: boolean; frontDoorLen: number; roofRack?: boolean; bevel?: number;
}
export const SPECS: Record<string, Spec> = {
  sunny: { name: "Nissan Sunny", L: 4.45, W: 1.7, floorY: 0.36, cowlZ: 0.78, hoodY: 0.93, noseY: 0.8, beltY: 0.96, roofY: 1.48, roofFrontZ: 0.05, roofRearZ: -0.98, zN: -1.25, deckY: 0.72, wallY: 0.93, wr: 0.3, axF: 1.3, axR: -1.3, track: 1.46, frontDoorLen: 0.78 },
  modern: { name: "Modern sedan", L: 4.9, W: 1.86, floorY: 0.34, cowlZ: 0.95, hoodY: 0.92, noseY: 0.76, beltY: 0.98, roofY: 1.44, roofFrontZ: 0.05, roofRearZ: -1.2, zN: -1.55, deckY: 0.74, wallY: 0.94, wr: 0.34, axF: 1.45, axR: -1.4, track: 1.6, frontDoorLen: 0.86, modern: true },
  old: { name: "Old sedan", L: 4.4, W: 1.66, floorY: 0.36, cowlZ: 0.82, hoodY: 0.95, noseY: 0.88, beltY: 1.0, roofY: 1.42, roofFrontZ: 0.1, roofRearZ: -1.05, zN: -1.25, deckY: 0.78, wallY: 0.97, wr: 0.28, axF: 1.28, axR: -1.28, track: 1.4, frontDoorLen: 0.78, old: true, boxy: true, bevel: 0.03 },
  crossover: { name: "Crossover", L: 4.55, W: 1.86, floorY: 0.42, cowlZ: 0.9, hoodY: 1.02, noseY: 0.82, beltY: 1.08, roofY: 1.64, roofFrontZ: 0.1, roofRearZ: -2.1, zN: -2.28, deckY: 0.8, wallY: 1.0, wr: 0.36, axF: 1.38, axR: -1.35, track: 1.6, frontDoorLen: 0.82, wagon: true, modern: true },
  lc: { name: "Land Cruiser", L: 4.98, W: 1.98, floorY: 0.55, cowlZ: 1.0, hoodY: 1.28, noseY: 1.08, beltY: 1.3, roofY: 1.92, roofFrontZ: 0.2, roofRearZ: -2.3, zN: -2.48, deckY: 1.0, wallY: 1.2, wr: 0.4, axF: 1.45, axR: -1.5, track: 1.68, frontDoorLen: 0.9, wagon: true, roofRack: true, boxy: true, bevel: 0.05 },
  patrol: { name: "Nissan Patrol", L: 5.1, W: 1.99, floorY: 0.55, cowlZ: 1.0, hoodY: 1.27, noseY: 1.12, beltY: 1.3, roofY: 1.94, roofFrontZ: 0.15, roofRearZ: -2.4, zN: -2.55, deckY: 1.0, wallY: 1.2, wr: 0.4, axF: 1.5, axR: -1.5, track: 1.7, frontDoorLen: 0.9, wagon: true, boxy: true, bevel: 0.05 },
  pickup: { name: "Pickup", L: 5.2, W: 1.84, floorY: 0.5, cowlZ: 1.2, hoodY: 1.1, noseY: 0.95, beltY: 1.14, roofY: 1.78, roofFrontZ: 0.3, roofRearZ: -0.6, zN: -0.8, deckY: 0.88, wallY: 1.2, wr: 0.36, axF: 1.6, axR: -1.55, track: 1.56, frontDoorLen: 0.86, pickup: true, boxy: true, bevel: 0.05 },
};

export class Vehicle {
  root = new THREE.Group();
  body = new THREE.Group();
  spec: Spec;
  kind: string;
  hero: boolean;
  pivots: THREE.Group[] = [];
  spins: THREE.Group[] = [];
  doorL: THREE.Group | null = null;
  glassL: THREE.Group | null = null;
  trunkLid: THREE.Group | null = null;
  trunkItems = new THREE.Group();
  steerWheel: THREE.Group | null = null;
  handMarks: THREE.Object3D[] = [];
  eye = new THREE.Object3D();
  speedNeedle: THREE.Object3D | null = null;
  tachNeedle: THREE.Object3D | null = null;
  clusterMat: THREE.MeshStandardMaterial | null = null;
  paint: THREE.MeshPhysicalMaterial;
  headMat = lampShared.head;
  tailMat = lampShared.tail;
  pedalGas: THREE.Object3D | null = null;
  pedalBrake: THREE.Object3D | null = null;
  seatBack: THREE.Object3D | null = null;
  // state
  yaw = 0; speed = 0; steer = 0; wheelRot = 0; doorOpen = 0; doorTarget = 0; trunkOpen = 0; trunkTarget = 0; windowDown = 0; windowTarget = 0;
  accel = 0; latAcc = 0; rpm = 0;
  vy = 0;
  qT = new THREE.Quaternion();
  braking = false;
  headlights = false;
  spots: THREE.SpotLight[] = [];
  lastSteerYaw = 0;
  radius = 1.0;

  constructor(kind: string, color: number, hero = false) {
    this.kind = kind; this.hero = hero;
    const s = (this.spec = SPECS[kind]);
    this.root.add(this.body);
    const old = !!s.old;
    this.paint = new THREE.MeshPhysicalMaterial({
      color, metalness: old ? 0.35 : 0.75, roughness: old ? 1.15 : 0.62, roughnessMap: paintPBR.rough, normalMap: paintPBR.normal, normalScale: new THREE.Vector2(old ? 0.35 : 0.16, old ? 0.35 : 0.16), clearcoat: old ? 0.2 : 1, clearcoatRoughness: old ? 0.5 : 0.035, envMapIntensity: 1.25,
    });
    if (hero) { this.headMat = lampShared.head.clone(); this.tailMat = lampShared.tail.clone(); }
    this.buildBody();
    if (hero) this.buildSunnyInterior();
    this.buildWheels();
    this.root.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.receiveShadow = true; });
    this.radius = s.W / 2;
  }

  private buildBody() {
    const s = this.spec, L2 = s.L / 2, hero = this.hero;
    const a = new Acc();
    const paint = this.paint;
    const glass = hero ? glassHero : glassOpaque;
    const bev = s.bevel ?? 0.07;
    const nose = s.noseY, floor = s.floorY;
    const pts: [number, number][] = [];
    pts.push([-L2, 0.36]);
    if (s.wagon) pts.push([-L2, floor]);
    else pts.push([-L2, s.deckY], [s.zN, s.deckY], [s.zN, floor]);
    pts.push([s.cowlZ, floor], [s.cowlZ, s.hoodY], [L2 - 0.45, s.hoodY - (s.hoodY - nose) * 0.45], [L2 - 0.02, nose], [L2, nose - 0.2], [L2 - 0.06, 0.36], [L2 - 0.4, 0.3], [-L2 + 0.4, 0.3]);
    void pts; void bev;
    // smooth lofted body: tray + front (hood / fenders) + rear (trunk / tail) blocks
    const hwB = s.W / 2 - 0.03;
    const zRearEnd = s.wagon ? -L2 : s.zN + 0.02;
    a.add("paint", paint, T(rbox(s.W - 0.06, floor - 0.28, s.cowlZ - zRearEnd, 0.05, 3), 0, (floor + 0.28) / 2, (s.cowlZ + zRearEnd) / 2));
    const topF = smoothFn(plin([[s.cowlZ - 0.02, s.hoodY], [L2 - 0.5, s.hoodY - (s.hoodY - nose) * 0.38], [L2 - 0.1, nose + 0.01], [L2, nose - 0.14]]), 0.2);
    const boxyK = s.boxy ? 0.5 : 1;
    a.add("paint", paint, loftBlock(s.cowlZ - 0.02, L2, topF, 0.34, (z) => hwB * (1 - (s.boxy ? 0.22 : 0.4) * Math.pow(clamp((z - (L2 - 0.6)) / 0.6, 0, 1), 2.2)), 0.03 * boxyK, s.boxy ? 0.07 : 0.15));
    if (!s.wagon) {
      const topR = smoothFn((z) => s.deckY - 0.09 * Math.pow(clamp((-L2 + 0.4 - z) / 0.4, 0, 1), 2), 0.16);
      a.add("paint", paint, loftBlock(-L2, s.zN + 0.02, topR, 0.34, (z) => hwB * (1 - (s.boxy ? 0.15 : 0.32) * Math.pow(clamp((-L2 + 0.6 - z) / 0.6, 0, 1), 2)), 0.015, s.boxy ? 0.07 : 0.12));
    }
    // rear bumper
    a.add("trim", blackTrim, T(rbox(s.W - 0.28, 0.2, 0.09, 0.04), 0, 0.46, -L2 + 0.02));
    a.add("chrome", chromeM, T(rbox(s.W - 0.4, 0.02, 0.03, 0.008), 0, 0.57, -L2 + 0.01));
    // under tray
    a.add("under", blackTrim, T(new THREE.BoxGeometry(s.W - 0.3, 0.1, s.L - 0.5), 0, 0.27, 0));
    // bumpers / grille / lamps
    const fz = L2 - 0.01;
    a.add("trim", blackTrim, T(rbox(s.W - 0.3, 0.2, 0.1, 0.04), 0, 0.5, fz));
    a.add("trim", blackTrim, T(rbox(s.W * 0.42, s.old ? 0.16 : 0.14, 0.06, 0.03), 0, nose - 0.14, fz - 0.02));
    a.add("chrome", chromeM, T(rbox(s.W * 0.4, 0.025, 0.05, 0.01), 0, nose - 0.115, fz - 0.005));
    if (s.old || s.boxy) a.add("chrome", chromeM, T(rbox(s.W - 0.1, 0.07, 0.1, 0.03), 0, 0.42, fz + 0.02));
    for (const sd of [1, -1]) {
      const hl = s.old ? cyl(0.1, 0.1, 0.08, 18) : rbox(0.38, 0.1, 0.08, 0.04);
      if (s.old) T(hl, sd * (s.W / 2 - 0.25), nose - 0.1, fz - 0.03, Math.PI / 2, 0, 0);
      else T(hl, sd * (s.W / 2 - 0.28), nose - 0.07, fz - 0.06, 0, 0, sd * -0.05);
      a.add("headlamp", this.headMat, hl);
      a.add("tail", this.tailMat, T(rbox(s.wagon ? 0.14 : 0.36, 0.13, 0.06, 0.03), sd * (s.W / 2 - (s.wagon ? 0.14 : 0.26)), s.wagon ? s.beltY - 0.12 : s.deckY + 0.12, -fz - 0.0));
      // mirrors
      if (!(hero && sd === 1)) {
        a.add("paint", paint, T(rbox(0.1, 0.08, 0.16, 0.03), sd * (s.W / 2 + 0.08), s.beltY + 0.1, s.cowlZ - 0.2));
        a.add("trim", blackTrim, T(new THREE.BoxGeometry(0.1, 0.02, 0.03), sd * (s.W / 2 + 0.02), s.beltY + 0.06, s.cowlZ - 0.2));
      }
    }
    if (s.modern) { // LED strips (emission)
      a.add("tail", this.tailMat, T(new THREE.BoxGeometry(s.W - 0.4, 0.02, 0.03), 0, s.wagon ? s.beltY - 0.12 : s.deckY + 0.16, -fz - 0.02));
      for (const sd of [1, -1]) a.add("headlamp", this.headMat, T(new THREE.BoxGeometry(0.34, 0.018, 0.03), sd * (s.W / 2 - 0.28), nose - 0.02, fz - 0.04));
    }
    // exhaust
    a.add("chrome", chromeM, T(cyl(0.035, 0.035, 0.1, 10), 0.45, 0.33, -fz, Math.PI / 2, 0, 0));
    // roof rack
    if (s.roofRack) {
      for (const sd of [1, -1]) a.add("trim", blackTrim, bar(new V(sd * 0.7, s.roofY + 0.07, s.roofFrontZ - 0.1), new V(sd * 0.7, s.roofY + 0.07, s.roofRearZ + 0.1), 0.03, 0.03));
      for (let z = s.roofRearZ + 0.1; z < s.roofFrontZ; z += 0.55) a.add("trim", blackTrim, bar(new V(-0.7, s.roofY + 0.07, z), new V(0.7, s.roofY + 0.07, z), 0.025, 0.025));
    }
    // arches (dark discs hint at wheel wells)
    for (const ax of [s.axF, s.axR]) for (const sd of [1, -1]) {
      a.add("trim", blackTrim, T(cyl(s.wr + 0.08, s.wr + 0.08, 0.04, 22), sd * (s.W / 2 - 0.01), s.wr, ax, 0, 0, Math.PI / 2));
    }
    // ----- cabin -----
    const half = s.W / 2 - 0.06;
    const topX = half - 0.14;
    const belt = s.beltY, roof = s.roofY;
    const zA0 = s.cowlZ - 0.04, zA1 = s.roofFrontZ;
    const fdEnd = zA0 - 0.12 - s.frontDoorLen; // rear edge of front door
    const rdEnd = s.zN + 0.22;
    const zB = fdEnd - 0.02;
    // roof
    a.add("paint", paint, T(rbox(topX * 2 + 0.1, 0.06, zA1 - (s.wagon ? s.roofRearZ : s.roofRearZ) + 0.1, 0.03), 0, roof, (zA1 + s.roofRearZ) / 2));
    if (s.modern && !s.wagon) a.add("glass", glass, T(new THREE.BoxGeometry(topX * 1.4, 0.01, 0.9), 0, roof + 0.032, (zA1 + s.roofRearZ) / 2 - 0.1));
    // pillars
    for (const sd of [1, -1]) {
      const xb = sd * (half - 0.01), xt = sd * topX;
      a.add("paint", paint, bar(new V(xb, belt, zA0), new V(xt, roof, zA1), hero ? 0.045 : 0.06, hero ? 0.05 : 0.06));
      a.add("paint", paint, bar(new V(xb, belt, zB), new V(xt, roof, zB), hero ? 0.045 : 0.06, 0.05));
      if (hero) { // interior pillar trim (dark fabric) so the cabin never shows body paint
        const dx = -sd * 0.03;
        a.add("pillarTrim", pillarTrim, bar(new V(xb + dx, belt, zA0 - 0.02), new V(xt + dx, roof - 0.04, zA1 - 0.01), 0.04, 0.055));
        a.add("pillarTrim", pillarTrim, bar(new V(xb + dx, belt, zB), new V(xt + dx, roof - 0.04, zB), 0.04, 0.055));
      }
      if (s.wagon) a.add("paint", paint, bar(new V(xb, belt, s.roofRearZ - 0.02), new V(xt, roof, s.roofRearZ), 0.07, 0.07));
      else a.add("paint", paint, bar(new V(xb, belt, s.zN + 0.05), new V(xt, roof, s.roofRearZ), 0.08, 0.07));
      // window rails
      a.add("trim", blackTrim, bar(new V(xb, belt + 0.01, zA0), new V(xb, belt + 0.01, s.wagon ? s.roofRearZ : s.zN), 0.025, 0.02));
      if (s.wagon) a.add("paint", paint, T(rbox(0.07, belt - floor, 1.2, 0.03), sd * (s.W / 2 - 0.05), (belt + floor) / 2, s.roofRearZ - 0.3));
      // rear door + quarter
      const rdFront = zB - 0.02;
      const rdLen = rdFront - rdEnd;
      a.add("paint", paint, T(rbox(0.07, belt - floor, rdLen, 0.025), sd * (s.W / 2 - 0.05), (belt + floor) / 2, (rdFront + rdEnd) / 2));
      a.add("paint", paint, T(rbox(0.07, belt - floor, rdEnd - s.zN + 0.05, 0.025), sd * (s.W / 2 - 0.05), (belt + floor) / 2, (rdEnd + s.zN) / 2 - 0.02));
      a.add("chrome", chromeM, T(rbox(0.03, 0.025, 0.14, 0.01), sd * (s.W / 2 + 0.0), belt - 0.1, rdFront - 0.12));
      // glass (rear side window)
      a.add("glass", glass, quad(new V(sd * half, belt + 0.02, zB - 0.03), new V(sd * half, belt + 0.02, rdEnd - 0.02), new V(sd * topX, roof - 0.03, s.wagon ? s.roofRearZ + 0.04 : s.roofRearZ + 0.1), new V(sd * topX, roof - 0.03, zB - 0.03)));
      // right front door (static) for all, left front door static for non-hero
      if (!(hero && sd === 1)) {
        const door = new THREE.Group();
        this.buildDoor(door, sd, a, true);
      }
      // interior panels for static doors
      a.add("doorcard", blackTrim, T(rbox(0.03, belt - floor - 0.1, rdLen - 0.06, 0.01), sd * (s.W / 2 - 0.1), (belt + floor) / 2 + 0.02, (rdFront + rdEnd) / 2));
    }
    // windshield & rear glass
    a.add("glass", glass, quad(new V(half, belt + 0.04, zA0), new V(-half, belt + 0.04, zA0), new V(-topX, roof - 0.03, zA1), new V(topX, roof - 0.03, zA1)));
    if (s.wagon) a.add("glass", glass, quad(new V(half, belt + 0.1, -L2 + 0.08), new V(-half, belt + 0.1, -L2 + 0.08), new V(-topX, roof - 0.03, s.roofRearZ + 0.02), new V(topX, roof - 0.03, s.roofRearZ + 0.02)));
    else a.add("glass", glass, quad(new V(half - 0.05, s.deckY + 0.24, s.zN + 0.02), new V(-half + 0.05, s.deckY + 0.24, s.zN + 0.02), new V(-topX, roof - 0.03, s.roofRearZ + 0.04), new V(topX, roof - 0.03, s.roofRearZ + 0.04)));
    // tailgate panel / trunk
    if (s.wagon) {
      a.add("paint", paint, T(rbox(s.W - 0.06, belt - 0.5, 0.08, 0.03), 0, (belt + 0.5) / 2 - 0.0, -L2 + 0.04));
    } else {
      for (const sd of [1, -1]) a.add("paint", paint, T(rbox(0.08, s.wallY - s.deckY, s.zN + L2, 0.02), sd * (s.W / 2 - 0.06), (s.wallY + s.deckY) / 2, (s.zN - L2) / 2));
      a.add("paint", paint, T(rbox(s.W - 0.04, s.wallY - s.deckY, 0.08, 0.02), 0, (s.wallY + s.deckY) / 2, -L2 + 0.04));
      if (!s.pickup) {
        a.add("carpet", new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 1, bumpMap: getGrain(), bumpScale: 2 }), T(new THREE.BoxGeometry(s.W - 0.24, 0.02, s.zN + L2 - 0.1), 0, s.deckY + 0.012, (s.zN - L2) / 2));
      } else {
        a.add("carpet", new THREE.MeshStandardMaterial({ color: 0x222226, roughness: 0.8, bumpMap: getGrain() }), T(new THREE.BoxGeometry(s.W - 0.24, 0.02, s.zN + L2 - 0.1), 0, s.deckY + 0.012, (s.zN - L2) / 2));
      }
    }
    // plates
    const pm = new THREE.MeshStandardMaterial({ map: plateTex(), roughness: 0.35 });
    a.add("plateF", pm, T(new THREE.PlaneGeometry(0.46, 0.115), 0, 0.5, fz + 0.06));
    a.add("plateR", pm, T(new THREE.PlaneGeometry(0.46, 0.115), 0, s.wagon ? 0.78 : s.deckY + 0.1, -L2 - 0.005, 0, Math.PI, 0));
    a.flush(this.body);
    // trunk lid
    const lidLen = (s.zN - -L2) * -1 + 0.0;
    if (!s.wagon && !s.pickup) {
      const lid = new THREE.Group();
      lid.position.set(0, s.wallY + 0.02, s.zN);
      const len = s.zN + L2;
      const lm = new THREE.Mesh(rbox(s.W - 0.1, 0.05, Math.abs(len) + 0.05, 0.02), paint);
      lm.position.z = -len / 2 - 0.0;
      lm.castShadow = true; lid.add(lm);
      this.trunkLid = lid;
      this.body.add(lid);
      void lidLen;
    }
    // trunk cargo (for hero)
    this.trunkItems.position.set(0, s.deckY, (s.zN - L2) / 2);
    this.body.add(this.trunkItems);
    // hero front-left door
    if (hero) {
      const d = new THREE.Group();
      this.doorL = d;
      const a2 = new Acc();
      this.buildDoor(d, 1, a2, false);
      this.body.add(d);
    }
    this.body.add(this.eye);
  }

  /** door built with hinge at the front edge. static=true merges it into the body accumulator. */
  private buildDoor(group: THREE.Group, sd: number, a: Acc, isStatic: boolean) {
    const s = this.spec, hero = this.hero;
    const half = s.W / 2 - 0.06, topX = half - 0.14;
    const belt = s.beltY, roof = s.roofY, floor = s.floorY;
    const zA0 = s.cowlZ - 0.04;
    const zF = zA0 - 0.12;
    const zA1 = s.roofFrontZ;
    const len = s.frontDoorLen;
    const zB = zF - len - 0.02;
    const glass = hero && !isStatic ? glassHero : (hero ? glassHero : glassOpaque);
    const ox = isStatic ? 0 : 0, oz = isStatic ? 0 : zF; // when moving, geometry is relative to the hinge
    const X = (v: number) => sd * v;
    const add = (k: string, m: THREE.Material, g: THREE.BufferGeometry) => {
      if (isStatic) a.add(k, m, g); else {
        const mesh = new THREE.Mesh(g, m); mesh.castShadow = true; mesh.receiveShadow = true; group.add(mesh);
      }
    };
    const dz = (z: number) => z - oz + ox;
    const panelH = belt - floor;
    add("paint", this.paint, T(rbox(0.07, panelH, len, 0.025), X(s.W / 2 - 0.05), (belt + floor) / 2, dz(zF - len / 2)));
    add("trim", blackTrim, T(rbox(0.03, panelH - 0.1, len - 0.06, 0.01), X(s.W / 2 - 0.1), (belt + floor) / 2 + 0.02, dz(zF - len / 2)));
    // armrest + pull
    if (hero) {
      add("trim", new THREE.MeshStandardMaterial({ color: 0x2a2a2e, roughness: 0.7 }), T(rbox(0.07, 0.06, 0.4, 0.02), X(s.W / 2 - 0.14), belt - 0.12, dz(zF - 0.45)));
      add("trim", new THREE.MeshStandardMaterial({ color: 0x8a7d68, roughness: 0.8, bumpMap: getGrain() }), T(rbox(0.02, 0.22, len - 0.12, 0.01), X(s.W / 2 - 0.115), (belt + floor) / 2 - 0.12, dz(zF - len / 2)));
    }
    add("chrome", chromeM, T(rbox(0.03, 0.025, 0.14, 0.01), X(s.W / 2 + 0.0), belt - 0.1, dz(zF - len + 0.15)));
    // mirror
    if (!isStatic) {
      add("paint", this.paint, T(rbox(0.09, 0.09, 0.17, 0.03), X(s.W / 2 + 0.08), belt + 0.11, dz(zF - 0.02)));
      add("trim", blackTrim, T(new THREE.BoxGeometry(0.1, 0.02, 0.03), X(s.W / 2 + 0.01), belt + 0.06, dz(zF - 0.02)));
      add("mirror", new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 0.03 }), T(new THREE.PlaneGeometry(0.15, 0.08), X(s.W / 2 + 0.08), belt + 0.11, dz(zF - 0.105), 0, Math.PI, 0));
    }
    // window frame
    const gq = quad(new V(X(half), belt + 0.02, dz(zF - 0.04)), new V(X(half), belt + 0.02, dz(zB + 0.04)), new V(X(topX), roof - 0.03, dz(zB + 0.04)), new V(X(topX), roof - 0.03, dz(zA1 + 0.05)));
    if (isStatic) a.add("glass", glass, gq);
    else {
      const gg = new THREE.Group(); group.add(gg); this.glassL = gg;
      const gm = new THREE.Mesh(gq, glass); gg.add(gm);
      // frame bars
      const fr = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.5 });
      const p = (x: number, y: number, z: number) => new V(X(x), y, dz(z));
      const bars: [THREE.Vector3, THREE.Vector3][] = [[p(half, belt + 0.02, zF - 0.04), p(topX, roof - 0.03, zA1 + 0.05)], [p(topX, roof - 0.03, zA1 + 0.05), p(topX, roof - 0.03, zB + 0.04)], [p(half, belt + 0.02, zB + 0.04), p(topX, roof - 0.03, zB + 0.04)]];
      for (const [b0, b1] of bars) { const m = new THREE.Mesh(bar(b0, b1, 0.025, 0.025), fr); gg.add(m); }
    }
    if (!isStatic) {
      group.position.set(0, 0, zF);
      void sd;
    }
  }

  allPivots: THREE.Group[] = [];
  heroWheelMats: THREE.Material[] = [];
  private buildWheels() {
    const s = this.spec, wr = s.wr;
    // tyre profile (lathe): real sidewall bulge + shoulder radius instead of a plain cylinder
    const hwid = 0.11, rimR = wr * 0.66;
    const prof: THREE.Vector2[] = [];
    prof.push(new THREE.Vector2(rimR - 0.01, -hwid + 0.02), new THREE.Vector2(rimR + 0.02, -hwid - 0.002), new THREE.Vector2(wr * 0.82, -hwid - 0.012), new THREE.Vector2(wr - 0.045, -hwid + 0.0), new THREE.Vector2(wr - 0.012, -hwid * 0.72), new THREE.Vector2(wr, -hwid * 0.45));
    prof.push(new THREE.Vector2(wr + 0.002, 0));
    for (let i = prof.length - 2; i >= 0; i--) prof.push(new THREE.Vector2(prof[i].x, -prof[i].y));
    const tread = new THREE.LatheGeometry(prof, 40);
    tread.rotateZ(Math.PI / 2);
    // split: sidewalls use plain rubber, tread band uses the normal-mapped tyre material
    const mk = () => {
      const a = new Acc();
      a.add("tire", rubber, tread.clone());
      a.add("rim", rimM, T(new THREE.TorusGeometry(rimR + 0.012, 0.016, 8, 32), 0.1, 0, 0, 0, Math.PI / 2, 0));
      a.add("rim", rimM, T(cyl(rimR, rimR * 0.96, 0.17, 28), 0, 0, 0, 0, 0, Math.PI / 2));
      a.add("hub", blackTrim, T(cyl(wr * 0.2, wr * 0.2, 0.2, 14), 0, 0, 0, 0, 0, Math.PI / 2));
      a.add("hub", chromeM, T(cyl(wr * 0.1, wr * 0.1, 0.012, 14), 0.108, 0, 0, 0, 0, Math.PI / 2));
      for (let i = 0; i < 5; i++) { // twin-spoke alloy
        const ang = (i / 5) * Math.PI * 2;
        for (const off of [-0.07, 0.07]) {
          const aa = ang + off;
          a.add("rim", rimM, T(new THREE.BoxGeometry(0.028, rimR * 0.78, 0.034), 0.1, Math.cos(aa) * rimR * 0.5, Math.sin(aa) * rimR * 0.5, aa - Math.PI / 2 + Math.PI / 2, 0, 0).rotateX(0));
        }
      }
      a.add("brake", brakeDisc, T(cyl(wr * 0.5, wr * 0.5, 0.025, 28), -0.02, 0, 0, 0, 0, Math.PI / 2));
      a.add("hub", caliper, T(rbox(0.07, wr * 0.26, wr * 0.34, 0.012), -0.025, wr * 0.0, wr * 0.42));
      for (let i = 0; i < 5; i++) { const ang = (i / 5) * Math.PI * 2; a.add("rim", chromeM, T(cyl(0.01, 0.01, 0.014, 6), 0.113, Math.cos(ang) * wr * 0.17, Math.sin(ang) * wr * 0.17, 0, 0, Math.PI / 2)); }
      return a;
    };
    for (const [ax, front] of [[s.axF, true], [s.axR, false]] as [number, boolean][]) {
      for (const sd of [1, -1]) {
        const pivot = new THREE.Group();
        pivot.position.set(sd * s.track / 2, s.wr, ax);
        const spin = new THREE.Group();
        const a = mk();
        a.flush(spin);
        if (sd < 0) spin.rotation.y = Math.PI;
        const spinOuter = new THREE.Group();
        spinOuter.add(spin);
        pivot.add(spinOuter);
        this.body.add(pivot);
        this.allPivots.push(pivot);
        if (front) this.pivots.push(pivot);
        this.spins.push(spinOuter);
      }
    }
  }

  private buildSunnyInterior() {
    const s = this.spec;
    const a = new Acc();
    const plastic = new THREE.MeshStandardMaterial({ color: 0x2c2d31, roughness: 1, roughnessMap: dashPBR.rough, normalMap: dashPBR.normal, normalScale: new THREE.Vector2(0.7, 0.7) });
    const beige = new THREE.MeshStandardMaterial({ color: 0x9b8f7a, roughness: 1, roughnessMap: dashPBR.rough, normalMap: dashPBR.normal, normalScale: new THREE.Vector2(0.5, 0.5) });
    const fabric = new THREE.MeshStandardMaterial({ color: 0x8a8678, roughness: 1, roughnessMap: fabricPBR.rough, normalMap: fabricPBR.normal, normalScale: new THREE.Vector2(1.1, 1.1) });
    const fabricDark = new THREE.MeshStandardMaterial({ color: 0x4d4a44, roughness: 1, roughnessMap: fabricPBR.rough, normalMap: fabricPBR.normal, normalScale: new THREE.Vector2(1.1, 1.1) });
    const carpet = new THREE.MeshStandardMaterial({ color: 0x2c2b2a, roughness: 1, normalMap: fabricPBR.normal, normalScale: new THREE.Vector2(1.6, 1.6) });
    const silver = new THREE.MeshStandardMaterial({ color: 0x9a9da3, metalness: 0.9, roughness: 0.35 });
    // floor
    a.add("carpet", carpet, T(new THREE.BoxGeometry(s.W - 0.3, 0.02, 2.1), 0, s.floorY + 0.075, -0.18));
    a.add("carpet", carpet, T(rbox(0.18, 0.16, 1.3, 0.05), 0, s.floorY + 0.12, -0.0)); // tunnel
    // dashboard (extruded profile)
    const dash = extrudeProfile([[0.82, 0.76], [0.83, 1.02], [0.66, 1.08], [0.42, 1.06], [0.33, 1.0], [0.35, 0.8], [0.5, 0.64], [0.8, 0.62]], 1.5, 0.025, 3);
    a.add("dash", plastic, dash);
    a.add("beige", beige, T(rbox(1.44, 0.07, 0.33, 0.02), 0, 0.86, 0.69, 0.18, 0, 0)); // lower dash
    // binnacle & cluster hood
    a.add("dash", plastic, T(rbox(0.44, 0.17, 0.16, 0.05), 0.37, 1.1, 0.52, 0.0, 0, 0));
    // vents
    for (const x of [-0.62, -0.34, 0.1, 0.62]) {
      a.add("trim", blackTrim, T(rbox(0.13, 0.055, 0.03, 0.01), x, 1.015, 0.55, 0.0, 0, 0));
      for (let i = -2; i <= 2; i++) a.add("chrome", silver, T(new THREE.BoxGeometry(0.1, 0.004, 0.02), x, 1.015 + i * 0.01, 0.57));
    }
    // centre stack
    a.add("dash", plastic, T(rbox(0.3, 0.52, 0.14, 0.03), -0.1, 0.84, 0.42, -0.25, 0, 0));
    a.add("chrome", silver, T(rbox(0.24, 0.025, 0.02, 0.005), -0.1, 0.92, 0.46, -0.25, 0, 0));
    // glovebox
    a.add("beige", beige, T(rbox(0.5, 0.2, 0.03, 0.015), -0.5, 0.82, 0.55, -0.3, 0, 0));
    // console, handbrake and gear lever
    a.add("dash", plastic, T(rbox(0.22, 0.26, 0.62, 0.04), 0, 0.52, 0.12));
    a.add("dash", plastic, T(rbox(0.22, 0.12, 0.42, 0.04), 0, 0.64, -0.5));
    a.add("chrome", silver, bar(new V(0, 0.65, 0.27), new V(0, 0.84, 0.23), 0.025, 0.025));
    a.add("leather", blackTrim, T(new THREE.SphereGeometry(0.035, 12, 10), 0, 0.86, 0.225));
    a.add("chrome", silver, bar(new V(0.0, 0.66, -0.12), new V(0.0, 0.8, -0.19), 0.03, 0.04));
    for (const z of [0.0, -0.08]) a.add("trim", blackTrim, T(cyl(0.035, 0.03, 0.04, 12), 0, 0.66, z - 0.3));
    // seats
    const seat = (x: number, z: number, hr = true) => {
      a.add("fab", fabric, T(rbox(0.52, 0.13, 0.54, 0.05), x, 0.46, z));
      a.add("fab", fabricDark, T(rbox(0.07, 0.11, 0.5, 0.03), x + 0.24, 0.52, z));
      a.add("fab", fabricDark, T(rbox(0.07, 0.11, 0.5, 0.03), x - 0.24, 0.52, z));
      a.add("fab", fabric, T(rbox(0.5, 0.68, 0.12, 0.05), x, 0.84, z - 0.3, -0.22, 0, 0));
      a.add("fab", fabricDark, T(rbox(0.06, 0.55, 0.1, 0.03), x + 0.23, 0.82, z - 0.27, -0.22, 0, 0));
      a.add("fab", fabricDark, T(rbox(0.06, 0.55, 0.1, 0.03), x - 0.23, 0.82, z - 0.27, -0.22, 0, 0));
      if (hr) {
        a.add("fab", fabric, T(rbox(0.25, 0.17, 0.09, 0.04), x, 1.27, z - 0.42, -0.14, 0, 0));
        for (const d of [-0.07, 0.07]) a.add("chrome", silver, T(cyl(0.008, 0.008, 0.12, 6), x + d, 1.16, z - 0.4));
      }
      a.add("trim", blackTrim, T(rbox(0.46, 0.18, 0.4, 0.02), x, 0.38, z));
    };
    seat(0.37, -0.15); seat(-0.37, -0.15);
    // rear bench
    a.add("fab", fabric, T(rbox(1.34, 0.13, 0.55, 0.05), 0, 0.46, -0.88));
    a.add("fab", fabric, T(rbox(1.34, 0.6, 0.14, 0.05), 0, 0.78, -1.14, -0.2, 0, 0));
    for (const x of [-0.4, 0, 0.4]) a.add("fab", fabric, T(rbox(0.22, 0.14, 0.08, 0.03), x, 1.12, -1.18, -0.1, 0, 0));
    // headliner & visors
    a.add("beige", beige, T(rbox(s.W - 0.28, 0.03, 1.15 + 0.1, 0.012), 0, s.roofY - 0.045, (s.roofFrontZ + s.roofRearZ) / 2));
    for (const sd of [1, -1]) {
      a.add("beige", beige, T(rbox(0.34, 0.015, 0.2, 0.006), sd * 0.4, s.roofY - 0.08, s.roofFrontZ + 0.1));
    }
    a.add("dome", new THREE.MeshStandardMaterial({ color: 0xdddddd, emissive: 0xfff0cc, emissiveIntensity: 0.0 }), T(rbox(0.16, 0.012, 0.1, 0.005), 0, s.roofY - 0.06, -0.15));
    // rear-view mirror
    a.add("trim", blackTrim, T(rbox(0.28, 0.07, 0.03, 0.02), 0, s.roofY - 0.14, s.roofFrontZ + 0.05));
    a.add("trim", blackTrim, bar(new V(0, s.roofY - 0.05, s.roofFrontZ + 0.04), new V(0, s.roofY - 0.12, s.roofFrontZ + 0.05), 0.012, 0.012));
    a.add("mirror", new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 0.03 }), T(new THREE.PlaneGeometry(0.25, 0.055), 0, s.roofY - 0.14, s.roofFrontZ + 0.034, 0, Math.PI, 0));
    // right side door cards (front right)
    a.add("trim", blackTrim, T(rbox(0.03, 0.5, 0.7, 0.01), -(s.W / 2 - 0.1), 0.7, 0.3));
    // floor pedals (static pedal housings)
    a.flush(this.body, false);
    // pedals
    const pedalM = new THREE.MeshStandardMaterial({ color: 0x252525, metalness: 0.5, roughness: 0.5 });
    const gas = new THREE.Group(); gas.position.set(0.47, 0.43, 0.7);
    const gm = new THREE.Mesh(rbox(0.07, 0.17, 0.02, 0.008), pedalM); gm.position.y = 0.1; gm.rotation.x = -0.5; gas.add(gm);
    const brk = new THREE.Group(); brk.position.set(0.3, 0.43, 0.7);
    const bm = new THREE.Mesh(rbox(0.12, 0.1, 0.02, 0.008), pedalM); bm.position.y = 0.1; bm.rotation.x = -0.5; brk.add(bm);
    this.body.add(gas, brk); this.pedalGas = gas; this.pedalBrake = brk;
    // steering column + wheel
    const col = new THREE.Group();
    col.position.set(0.37, 1.0, 0.2);
    col.rotation.x = Math.PI + 0.38;
    const colM = new THREE.Mesh(cyl(0.035, 0.04, 0.4, 12), plastic); colM.rotation.x = Math.PI / 2; colM.position.z = -0.22; col.add(colM);
    const spin = new THREE.Group(); col.add(spin);
    const leather = new THREE.MeshStandardMaterial({ color: 0x151517, roughness: 1, roughnessMap: leatherPBR.rough, normalMap: leatherPBR.normal, normalScale: new THREE.Vector2(0.9, 0.9) });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.18, 0.018, 16, 40), leather); ring.castShadow = true; spin.add(ring);
    const hub = new THREE.Mesh(rbox(0.12, 0.12, 0.05, 0.03), leather); hub.position.z = 0.0; spin.add(hub);
    const badge = new THREE.Mesh(cyl(0.032, 0.032, 0.005, 20), silver); badge.rotation.x = Math.PI / 2; badge.position.z = -0.028; spin.add(badge);
    for (const ang of [Math.PI, 0, -Math.PI / 2]) {
      const sp = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.022, 0.02), leather);
      sp.position.set(Math.cos(ang) * 0.09, Math.sin(ang) * 0.09, 0); sp.rotation.z = ang; spin.add(sp);
    }
    for (const sd of [-1, 1]) {
      const m = new THREE.Object3D(); m.position.set(sd * 0.178, -0.02, 0.0); spin.add(m); this.handMarks.push(m);
    }
    this.body.add(col);
    this.steerWheel = spin;
    // instrument cluster
    const dial = canvasTex(512, 200, (c, w, h) => {
      c.fillStyle = "#07090b"; c.fillRect(0, 0, w, h);
      const dialDraw = (cx: number, max: number, step: number, red?: number) => {
        c.strokeStyle = "#d8e6ee"; c.fillStyle = "#e8f1f6"; c.font = "bold 14px Arial"; c.textAlign = "center"; c.textBaseline = "middle";
        for (let v = 0; v <= max; v += step / 2) {
          const ang = (-225 + (v / max) * 270) * Math.PI / 180;
          const major = v % step === 0;
          const r1 = 78, r2 = major ? 62 : 70;
          c.strokeStyle = red && v >= red ? "#ff4a3a" : "#d8e6ee";
          c.lineWidth = major ? 3 : 1.5;
          c.beginPath(); c.moveTo(cx + Math.cos(ang) * r1, 100 + Math.sin(ang) * r1); c.lineTo(cx + Math.cos(ang) * r2, 100 + Math.sin(ang) * r2); c.stroke();
          if (major) c.fillText(String(max > 100 ? v : v), cx + Math.cos(ang) * 48, 100 + Math.sin(ang) * 48);
        }
        c.strokeStyle = "#5fa8d3"; c.lineWidth = 2; c.beginPath(); c.arc(cx, 100, 84, 0, Math.PI * 2); c.stroke();
      };
      dialDraw(135, 220, 20); dialDraw(377, 8, 1, 6);
      c.fillStyle = "#5fa8d3"; c.font = "bold 12px Arial"; c.fillText("km/h", 135, 150); c.fillText("x1000 rpm", 377, 150);
      c.fillStyle = "#ffb347"; c.fillRect(236, 40, 40, 6); c.fillRect(236, 160, 40, 6); c.fillStyle = "#fff"; c.font = "10px Arial"; c.fillText("E   F", 256, 56); c.fillText("C   H", 256, 150);
    });
    const cm = new THREE.MeshStandardMaterial({ map: dial, emissiveMap: dial, emissive: 0xffffff, emissiveIntensity: 0.12, roughness: 0.3 });
    this.clusterMat = cm;
    const cluster = new THREE.Group();
    cluster.position.set(0.37, 1.02, 0.585); cluster.rotation.x = -0.35 + 0;
    cluster.rotation.y = Math.PI;
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.117), cm); cluster.add(plane);
    const needleMat = new THREE.MeshStandardMaterial({ color: 0xff6a2a, emissive: 0xff4400, emissiveIntensity: 1.2 });
    const mkNeedle = (px: number) => {
      const g = new THREE.Group(); g.position.set(px, 0, 0.002);
      const n = new THREE.Mesh(new THREE.BoxGeometry(0.0035, 0.045, 0.002), needleMat); n.position.y = 0.0225; g.add(n);
      cluster.add(g); return g;
    };
    // after rotating y by PI the +x of the plane faces left; place needles mirrored
    this.speedNeedle = mkNeedle(0.3 * (135 / 512 - 0.5) * -1);
    this.tachNeedle = mkNeedle(0.3 * (377 / 512 - 0.5) * -1);
    this.body.add(cluster);
    this.eye.position.set(0.37, 1.24, -0.06);
    this.buildHeadUnit(silver);
    const fill = new THREE.PointLight(0xfff0dd, 1.4, 3.2, 2); fill.position.set(0.1, 1.15, 0.0); this.body.add(fill); // cabin fill / bounce light
  }


  // ---------------------------------------------------------------- in-dash radio head unit
  headUnit: { ctx: CanvasRenderingContext2D; tex: THREE.CanvasTexture; mat: THREE.MeshStandardMaterial; knobVol: THREE.Mesh; knobTune: THREE.Mesh; buttons: THREE.Mesh[]; press: number[]; last: string; glow: THREE.PointLight } | null = null;
  private buildHeadUnit(silver: THREE.Material) {
    const g = new THREE.Group();
    g.position.set(-0.1, 0.915, 0.452); g.rotation.x = -0.25;
    const bezel = new THREE.Mesh(rbox(0.27, 0.2, 0.034, 0.012), new THREE.MeshStandardMaterial({ color: 0x0d0e10, roughness: 0.45, metalness: 0.3, normalMap: dashPBR.normal, normalScale: new THREE.Vector2(0.3, 0.3) }));
    g.add(bezel);
    const cv = document.createElement("canvas"); cv.width = 512; cv.height = 190;
    const ctx = cv.getContext("2d")!;
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    const mat = new THREE.MeshStandardMaterial({ color: 0x020304, map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 0.0, roughness: 0.12, metalness: 0.2 });
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.225, 0.0835), mat);
    scr.position.set(0, 0.048, -0.0176); scr.rotation.y = Math.PI; g.add(scr);
    const knobGeo = new THREE.CylinderGeometry(0.0225, 0.0235, 0.022, 28); knobGeo.rotateX(Math.PI / 2);
    const knurl = new THREE.MeshStandardMaterial({ color: 0xb9bcc2, metalness: 1, roughness: 1, roughnessMap: brushedPBR.rough, normalMap: brushedPBR.normal });
    const mkKnob = (x: number) => {
      const k = new THREE.Mesh(knobGeo, knurl); k.position.set(x, -0.038, -0.027); g.add(k);
      const tick = new THREE.Mesh(new THREE.BoxGeometry(0.003, 0.012, 0.002), new THREE.MeshStandardMaterial({ color: 0xff7a22, emissive: 0xff5500, emissiveIntensity: 0.5 })); tick.position.set(0, 0.014, -0.0115); k.add(tick);
      return k;
    };
    const knobVol = mkKnob(-0.092), knobTune = mkKnob(0.092);
    const buttons: THREE.Mesh[] = [];
    const bm = new THREE.MeshStandardMaterial({ color: 0x1b1c1f, roughness: 0.4, metalness: 0.5 });
    [-0.05, -0.0167, 0.0167, 0.05].forEach((x) => { const b = new THREE.Mesh(rbox(0.03, 0.02, 0.012, 0.004), bm); b.position.set(x, -0.078, -0.02); g.add(b); buttons.push(b); });
    void silver;
    const glow = new THREE.PointLight(0x58c8ff, 0, 0.9, 2); glow.position.set(0, 0.0, -0.14); g.add(glow);
    this.body.add(g);
    this.headUnit = { ctx, tex, mat, knobVol, knobTune, buttons, press: [0, 0, 0, 0], last: "", glow };
    this.drawRadio({ on: false, title: "", artist: "", vol: 0.7, playing: false, pos: 0, dur: 0, index: 0, count: 0 });
  }
  /** repaint the dash radio screen (only when something changed) */
  drawRadio(st: { on: boolean; title: string; artist: string; vol: number; playing: boolean; pos: number; dur: number; index: number; count: number }) {
    const hu = this.headUnit; if (!hu) return;
    const key = [st.on, st.title, st.artist, Math.round(st.vol * 20), st.playing, Math.floor(st.pos), st.index].join("|");
    if (key === hu.last) return; hu.last = key;
    const c = hu.ctx, w = 512, h = 190;
    c.fillStyle = "#03070a"; c.fillRect(0, 0, w, h);
    hu.mat.emissiveIntensity = st.on ? 0.9 : 0.0; hu.glow.intensity = st.on ? 0.5 : 0;
    if (st.on) {
      const gr = c.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, "#07202c"); gr.addColorStop(1, "#03090d"); c.fillStyle = gr; c.fillRect(0, 0, w, h);
      c.fillStyle = "#58c8ff"; c.textAlign = "center"; c.direction = "rtl";
      c.font = "bold 22px 'Noto Naskh Arabic', 'Segoe UI', Tahoma, Arial"; c.fillText(st.playing ? "▶  راديو السيارة" : "❚❚  متوقف مؤقتاً", w / 2, 34);
      c.fillStyle = "#ffffff"; c.font = "bold 38px 'Noto Naskh Arabic', 'Segoe UI', Tahoma, Arial";
      let t = st.title || "لا توجد أغانٍ"; while (c.measureText(t).width > w - 40 && t.length > 4) t = t.slice(0, -2);
      c.fillText(t, w / 2, 92);
      c.fillStyle = "#8fb6c8"; c.font = "24px 'Noto Naskh Arabic', 'Segoe UI', Tahoma, Arial"; c.fillText(st.artist, w / 2, 126);
      c.fillStyle = "#16313d"; c.fillRect(40, 150, w - 80, 8); c.fillStyle = "#58c8ff"; if (st.dur > 0) c.fillRect(w - 40 - (w - 80) * clamp(st.pos / st.dur, 0, 1), 150, (w - 80) * clamp(st.pos / st.dur, 0, 1), 8);
      c.fillStyle = "#58c8ff"; for (let i = 0; i < 10; i++) { c.globalAlpha = i / 10 < st.vol ? 1 : 0.18; c.fillRect(w - 50 - i * 9, 176 - i * 1.6, 5, 4 + i * 1.6); } c.globalAlpha = 1;
      c.font = "20px 'Noto Naskh Arabic', Tahoma, Arial"; c.fillStyle = "#8fb6c8"; c.textAlign = "left"; c.fillText(`${st.index + 1} / ${st.count}`, 20, 180);
    }
    hu.tex.needsUpdate = true;
  }
  pressRadioButton(i: number) { if (this.headUnit) this.headUnit.press[i] = 1; }

  /** Called per frame. */
  animate(dt: number) {
    const k = 1 - Math.exp(-7 * dt);
    this.doorOpen += (this.doorTarget - this.doorOpen) * k;
    this.trunkOpen += (this.trunkTarget - this.trunkOpen) * (1 - Math.exp(-4 * dt));
    this.windowDown += (this.windowTarget - this.windowDown) * (1 - Math.exp(-5 * dt));
    if (this.doorL) this.doorL.rotation.y = -this.doorOpen * 1.05 * 1; // outwards
    if (this.glassL) this.glassL.position.y = -this.windowDown * 0.4;
    if (this.trunkLid) this.trunkLid.rotation.x = this.trunkOpen * 1.15;
    this.trunkItems.visible = this.trunkOpen > 0.15;
    const d = this.dyn;
    // wheel rotation: separate front / rear rates so wheelspin and brake lock-up are visible
    const wF = d ? d.omegaF : this.speed / this.spec.wr, wR = d ? d.omegaR : this.speed / this.spec.wr;
    this.wheelRot += wR * dt; this.wheelRotF += wF * dt;
    this.spins.forEach((sp, i) => { sp.children[0].rotation.x = i < 2 ? this.wheelRotF : this.wheelRot; });
    // Ackermann steering: the inner wheel turns more than the outer wheel
    const delta = this.steer * (d ? d.maxSteer : 0.55);
    const L = this.spec.axF - this.spec.axR, hw = this.spec.track / 2;
    if (this.pivots.length === 2) {
      const t = Math.tan(Math.abs(delta));
      const inner = Math.atan(L * t / Math.max(0.05, L - hw * t)), outer = Math.atan(L * t / (L + hw * t));
      const sg = Math.sign(delta);
      this.pivots[0].rotation.y = sg > 0 ? inner : -outer; // left wheel (+x)
      this.pivots[1].rotation.y = sg > 0 ? outer : -inner;
      if (sg === 0) { this.pivots[0].rotation.y = 0; this.pivots[1].rotation.y = 0; }
    }
    if (this.steerWheel) this.steerWheel.rotation.z = this.steer * -2.4;
    if (this.speedNeedle) this.speedNeedle.rotation.z = (-225 + clamp(Math.abs(this.speed) * 3.6 / 220, 0, 1) * 270) * Math.PI / 180 + Math.PI / 2 + Math.PI;
    if (this.tachNeedle) this.tachNeedle.rotation.z = (-225 + clamp(this.rpm, 0, 1) * 270) * Math.PI / 180 + Math.PI / 2 + Math.PI;
    if (d) {
      // 4-corner suspension drives body heave / pitch / roll and per-wheel travel
      this.body.position.y = d.heave;
      this.body.rotation.x = -d.pitch;
      this.body.rotation.z = d.roll;
      this.allPivots.forEach((p, i) => { p.position.y = this.spec.wr - clamp(d.s[i], -0.1, 0.1); });
    } else {
      this.body.rotation.x = clamp(-this.accel * 0.006, -0.05, 0.05);
      this.body.rotation.z = clamp(this.latAcc * 0.004, -0.06, 0.06);
    }
    // radio head-unit button travel
    const hu = this.headUnit;
    if (hu) hu.buttons.forEach((b, i) => { hu.press[i] = Math.max(0, hu.press[i] - dt * 6); b.position.z = -0.02 + hu.press[i] * 0.006; });
  }
  dyn: CarDyn | null = null;
  wheelRotF = 0;

  /** place on terrain (quaternion slerp) */
  place(dt: number, snap = false) {
    const s = this.spec;
    const y = this.yaw, sn = Math.sin(y), cs = Math.cos(y);
    const px = this.root.position.x, pz = this.root.position.z;
    const f = s.axF, r = s.axR, hw = s.track / 2;
    const hf = terrainH(px + sn * f, pz + cs * f), hr = terrainH(px + sn * r, pz + cs * r);
    const hl = terrainH(px + cs * hw, pz - sn * hw), hrr = terrainH(px - cs * hw, pz + sn * hw);
    const pitch = Math.atan2(hf - hr, f - r), roll = Math.atan2(hl - hrr, hw * 2);
    this.root.position.y = (hf + hr + hl + hrr) / 4 + 0.0;
    this.qT.setFromEuler(EU.set(-pitch, y, roll, "YXZ"));
    if (snap) this.root.quaternion.copy(this.qT); else this.root.quaternion.slerp(this.qT, 1 - Math.exp(-10 * dt));
    this.lastPitch = pitch;
  }
  lastPitch = 0;

  forward(out = new V()) { return out.set(Math.sin(this.yaw), 0, Math.cos(this.yaw)); }
  left(out = new V()) { return out.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw)); }
  get pos() { return this.root.position; }

  setHeadlights(on: boolean) {
    this.headlights = on;
    this.headMat.emissiveIntensity = on ? 6 : 0.15;
  }
  setTail(braking: boolean, night: boolean) {
    this.tailMat.emissiveIntensity = braking ? 6 : night && this.headlights ? 1.6 : 0.2;
  }
  addSpots() {
    for (const sd of [1, -1]) {
      const sp = new THREE.SpotLight(0xfff0d8, 0, 70, 0.5, 0.6, 1.5);
      sp.position.set(sd * 0.6, 0.75, this.spec.L / 2 - 0.1);
      sp.target.position.set(sd * 0.6, 0, this.spec.L / 2 + 30);
      this.body.add(sp, sp.target);
      this.spots.push(sp);
    }
  }
}

// ---------- motorbike for delivery ----------
export class Motorbike {
  root = new THREE.Group();
  wheels: THREE.Object3D[] = [];
  yaw = 0; speed = 0;
  constructor() {
    const paint = new THREE.MeshPhysicalMaterial({ color: 0xe0e0e0, metalness: 0.6, roughness: 0.3, clearcoat: 1 });
    const a = new Acc();
    a.add("paint", paint, T(rbox(0.28, 0.3, 0.8, 0.08), 0, 0.62, 0.0));
    a.add("paint", paint, T(rbox(0.3, 0.12, 0.5, 0.05), 0, 0.82, -0.3));
    a.add("trim", blackTrim, T(rbox(0.32, 0.08, 0.6, 0.04), 0, 0.84, -0.1));
    a.add("chrome", chromeM, T(cyl(0.012, 0.012, 0.7, 8), 0, 1.05, 0.55, 0, 0, Math.PI / 2));
    a.add("chrome", chromeM, bar(new V(0, 0.4, 0.6), new V(0, 1.05, 0.5), 0.04, 0.04));
    a.add("head", lampShared.head, T(cyl(0.08, 0.08, 0.06, 12), 0, 0.95, 0.62, Math.PI / 2, 0, 0));
    a.add("tail", lampShared.tail, T(rbox(0.12, 0.05, 0.04, 0.01), 0, 0.82, -0.8));
    a.flush(this.root);
    const wm = () => {
      const g = new THREE.Group();
      const w = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.07, 10, 24), rubber); w.rotation.y = Math.PI / 2; g.add(w);
      const h = new THREE.Mesh(cyl(0.2, 0.2, 0.05, 14), rimM); h.rotation.z = Math.PI / 2; g.add(h);
      return g;
    };
    for (const z of [0.6, -0.55]) { const g = new THREE.Group(); g.position.set(0, 0.37, z); g.add(wm()); this.root.add(g); this.wheels.push(g.children[0]); }
    // delivery box
    const box = new THREE.Mesh(rbox(0.5, 0.5, 0.5, 0.03), new THREE.MeshStandardMaterial({ color: 0xff5a1f, roughness: 0.5, emissive: 0x401400 }));
    box.position.set(0, 1.12, -0.7); box.castShadow = true; this.root.add(box);
    const logo = new THREE.Mesh(new THREE.PlaneGeometry(0.38, 0.2), new THREE.MeshStandardMaterial({
      map: canvasTex(256, 128, (c, w, h) => { c.fillStyle = "#ff5a1f"; c.fillRect(0, 0, w, h); c.fillStyle = "#fff"; c.font = "bold 44px Arial"; c.textAlign = "center"; c.fillText("DHOFAR", w / 2, 60); c.fillText("EATS", w / 2, 105); }), emissive: 0xffffff, emissiveIntensity: 0.15,
    }));
    logo.position.set(0.2501, 1.12, -0.7); logo.rotation.y = Math.PI / 2; this.root.add(logo);
    const logo2 = logo.clone(); logo2.position.x = -0.2501; logo2.rotation.y = -Math.PI / 2; this.root.add(logo2);
  }
}
