import * as THREE from "three";
import { canvasTex, clamp, noiseCanvas } from "./util";

const DOWN = new THREE.Vector3(0, -1, 0);
const _p = new THREE.Vector3(), _d = new THREE.Vector3(), _n = new THREE.Vector3(), _e = new THREE.Vector3();
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _pq = new THREE.Quaternion();

/** Analytic two-bone IK. Bones extend along local -Y. Quaternion based, no gimbal issues. */
export function ik2(upper: THREE.Object3D, lower: THREE.Object3D, l1: number, l2: number, target: THREE.Vector3, pole: THREE.Vector3) {
  upper.parent!.updateWorldMatrix(true, false);
  upper.updateWorldMatrix(false, false);
  upper.getWorldPosition(_p);
  _d.copy(target).sub(_p);
  let dist = _d.length();
  dist = clamp(dist, Math.abs(l1 - l2) + 0.02, l1 + l2 - 0.002);
  _d.normalize();
  const cosA = clamp((l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist), -1, 1);
  const a = Math.acos(cosA);
  _n.copy(pole).sub(_p);
  _n.addScaledVector(_d, -_n.dot(_d));
  if (_n.lengthSq() < 1e-6) _n.set(0, 0, 1);
  _n.normalize();
  const elbowDir = _e.copy(_d).multiplyScalar(Math.cos(a)).addScaledVector(_n, Math.sin(a)).normalize();
  const elbow = _p.clone().addScaledVector(elbowDir, l1);
  const endPos = _p.clone().addScaledVector(_d, dist);
  const dir2 = endPos.sub(elbow).normalize();
  _q1.setFromUnitVectors(DOWN, elbowDir);
  upper.parent!.getWorldQuaternion(_pq);
  upper.quaternion.copy(_pq.invert()).multiply(_q1);
  _q2.setFromUnitVectors(DOWN, dir2);
  lower.quaternion.copy(_q1.invert()).multiply(_q2);
  upper.updateWorldMatrix(false, true);
}

const matCache = new Map<string, THREE.MeshStandardMaterial>();
let fabricBump: THREE.Texture | null = null;
function cloth(color: number, rough = 0.85) {
  const k = color + "_" + rough;
  let m = matCache.get(k);
  if (!m) {
    if (!fabricBump) fabricBump = canvasTex(128, 128, (c, w, h) => {
      noiseCanvas(c, w, h, "#888", 90);
      c.strokeStyle = "rgba(0,0,0,.25)";
      for (let i = 0; i < w; i += 3) { c.beginPath(); c.moveTo(i, 0); c.lineTo(i, h); c.stroke(); }
    }, false, [6, 6]);
    m = new THREE.MeshStandardMaterial({ color, roughness: rough, bumpMap: fabricBump, bumpScale: 0.6 });
    matCache.set(k, m);
  }
  return m;
}
const skinMat = (c: number) => new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.55, sheen: 0.4, sheenColor: new THREE.Color(0xffa070), clearcoat: 0.05 });

export interface HumanCfg {
  skin: number; robe?: number; shirt?: number; pants?: number; shoes?: number;
  hat?: "kumma" | "masar" | "cap" | "helmet" | "none"; hatColor?: number; beard?: boolean; apron?: number; scale?: number; vest?: number;
}

function limb(r1: number, r2: number, len: number, mat: THREE.Material) {
  const g = new THREE.CylinderGeometry(r1, r2, len, 12, 1);
  g.translate(0, -len / 2, 0);
  const m = new THREE.Mesh(g, mat);
  m.castShadow = true;
  return m;
}
function sph(r: number, mat: THREE.Material, sx = 1, sy = 1, sz = 1) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(r, 16, 12), mat);
  m.scale.set(sx, sy, sz);
  m.castShadow = true;
  return m;
}

export interface Arm {
  shoulder: THREE.Group; upper: THREE.Group; fore: THREE.Group; hand: THREE.Group; fingers: { prox: THREE.Group; dist: THREE.Group }[]; thumb: THREE.Group;
  /** animation-blending state: smoothed IK target / hand orientation and finger pose targets */
  tgt: THREE.Vector3; hq: THREE.Quaternion; has: boolean; ft: { p: number[]; d: number[]; z: number[]; t: number };
}
export interface Leg { thigh: THREE.Group; shin: THREE.Group; foot: THREE.Group }

export const L_UP = 0.3, L_FORE = 0.27, L_THIGH = 0.46, L_SHIN = 0.46;

export class Human {
  root = new THREE.Group();
  hips = new THREE.Group();
  spine = new THREE.Group();
  neck = new THREE.Group();
  head = new THREE.Group();
  skirt: THREE.Mesh | null = null;
  arms: Arm[] = [];
  legs: Leg[] = [];
  phase = 0;
  speedBlend = 0;
  cfg: HumanCfg;
  carry = new THREE.Group(); // attach point near hands
  /** per-frame delta + blending switches (set by the game) */
  dt = 1 / 60; smooth = false; reachRate = 16;
  constructor(cfg: HumanCfg) {
    this.cfg = cfg;
    const skin = skinMat(cfg.skin);
    const robe = cfg.robe !== undefined;
    const top = cloth(robe ? cfg.robe! : cfg.shirt ?? 0x335577);
    const bottom = cloth(robe ? cfg.robe! : cfg.pants ?? 0x222222);
    const shoe = new THREE.MeshStandardMaterial({ color: cfg.shoes ?? 0x3a2a1e, roughness: 0.6 });
    this.root.add(this.hips);
    this.hips.position.y = 0.94;
    this.hips.add(this.spine);
    // torso
    const torsoG = new THREE.CylinderGeometry(0.19, 0.155, 0.56, 16, 1);
    torsoG.scale(1.0, 1, 0.62);
    torsoG.translate(0, 0.26, 0);
    const torso = new THREE.Mesh(torsoG, top);
    torso.castShadow = true;
    this.spine.add(torso);
    const pelvis = sph(0.165, bottom, 1, 0.8, 0.7); pelvis.position.y = 0.0; this.spine.add(pelvis);
    const chest = sph(0.2, top, 1, 0.8, 0.62); chest.position.y = 0.42; this.spine.add(chest);
    if (cfg.apron) {
      const ap = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.62, 0.02), cloth(cfg.apron));
      ap.position.set(0, 0.0, 0.125); ap.castShadow = true; this.spine.add(ap);
    }
    if (cfg.vest) {
      const v = new THREE.Mesh(new THREE.CylinderGeometry(0.205, 0.17, 0.5, 16, 1, true), new THREE.MeshStandardMaterial({ color: cfg.vest, roughness: 0.7, side: THREE.DoubleSide }));
      v.scale.z = 0.66; v.position.y = 0.27; this.spine.add(v);
      const stripe = new THREE.Mesh(new THREE.CylinderGeometry(0.208, 0.208, 0.04, 16, 1, true), new THREE.MeshStandardMaterial({ color: 0xdddddd, emissive: 0x333333, roughness: 0.4, side: THREE.DoubleSide }));
      stripe.scale.z = 0.66; stripe.position.y = 0.3; this.spine.add(stripe);
    }
    // neck + head
    this.spine.add(this.neck);
    this.neck.position.y = 0.56;
    const neckM = limb(0.05, 0.055, 0.12, skin); neckM.rotation.x = Math.PI; neckM.position.y = 0.06; this.neck.add(neckM);
    this.neck.add(this.head);
    this.head.position.y = 0.17;
    this.buildHead(cfg, skin);
    if (robe) { // collar tassel
      const t = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.012, 0.16, 6), cloth(0xe8e8e8)); t.position.set(0, 0.46, 0.115); this.spine.add(t);
    }
    // arms
    for (const side of [1, -1]) {
      const shoulder = new THREE.Group(); shoulder.position.set(side * 0.215, 0.5, 0); this.spine.add(shoulder);
      const sj = sph(0.065, top); shoulder.add(sj);
      const upper = new THREE.Group(); shoulder.add(upper);
      upper.add(limb(0.058, 0.048, L_UP, top));
      const fore = new THREE.Group(); fore.position.y = -L_UP; upper.add(fore);
      fore.add(sph(0.05, robe ? cloth(cfg.robe!) : (cfg.shirt && cfg.shirt === -1 ? skin : top)));
      const foreM = limb(0.047, 0.036, L_FORE, robe || cfg.shirt !== undefined ? top : skin);
      fore.add(foreM);
      const wrist = limb(0.034, 0.032, 0.03, skin); wrist.position.y = -L_FORE + 0.01; fore.add(wrist);
      const hand = new THREE.Group(); hand.position.y = -L_FORE; fore.add(hand);
      const palm = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.09, 0.028), skin);
      palm.position.set(0, -0.045, 0); palm.castShadow = true; hand.add(palm);
      const fingers: Arm["fingers"] = [];
      const fx = [0.027, 0.009, -0.009, -0.027];
      const fl = [0.042, 0.048, 0.044, 0.036];
      for (let i = 0; i < 4; i++) {
        const prox = new THREE.Group(); prox.position.set(fx[i] * side, -0.09, 0); hand.add(prox);
        const pm = limb(0.0085, 0.008, fl[i], skin); prox.add(pm);
        const dist = new THREE.Group(); dist.position.y = -fl[i]; prox.add(dist);
        dist.add(limb(0.008, 0.0065, fl[i] * 0.8, skin));
        fingers.push({ prox, dist });
      }
      const thumb = new THREE.Group(); thumb.position.set(-0.04 * side, -0.03, 0.005); thumb.rotation.z = 0.5 * side; hand.add(thumb);
      thumb.add(limb(0.0095, 0.008, 0.05, skin));
      const arm: Arm = { shoulder, upper, fore, hand, fingers, thumb, tgt: new THREE.Vector3(), hq: new THREE.Quaternion(), has: false, ft: { p: [-1.35, -1.35, -1.35, -1.35], d: [-1.5, -1.5, -1.5, -1.5], z: [0, 0, 0, 0], t: -0.8 } };
      this.arms.push(arm);
    }
    // legs
    for (const side of [1, -1]) {
      const thigh = new THREE.Group(); thigh.position.set(side * 0.09, 0, 0); this.hips.add(thigh);
      thigh.add(limb(robe ? 0.115 : 0.095, robe ? 0.12 : 0.07, L_THIGH, bottom));
      const shin = new THREE.Group(); shin.position.y = -L_THIGH; thigh.add(shin);
      shin.add(limb(robe ? 0.12 : 0.07, robe ? 0.105 : 0.052, L_SHIN, bottom));
      const foot = new THREE.Group(); foot.position.y = -L_SHIN; shin.add(foot);
      const fm = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.06, 0.26), shoe);
      fm.position.set(0, -0.0, 0.07); fm.castShadow = true; foot.add(fm);
      this.legs.push({ thigh, shin, foot });
    }
    if (robe) {
      const sk = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.27, 0.66, 20, 1, true), new THREE.MeshStandardMaterial({ color: cfg.robe!, roughness: 0.85, side: THREE.DoubleSide, bumpMap: fabricBump ?? undefined, bumpScale: 0.5 }));
      sk.scale.z = 0.75; sk.position.y = -0.3; sk.castShadow = true;
      this.hips.add(sk); this.skirt = sk;
    }
    this.hips.add(this.carry);
    this.root.scale.setScalar(cfg.scale ?? 1);
    this.setFingers([false, false, false, false, false], 1);
    this.relax();
  }

  private buildHead(cfg: HumanCfg, skin: THREE.Material) {
    const h = this.head;
    const skull = sph(0.1, skin, 0.98, 1.2, 1.08); skull.position.y = 0.04; h.add(skull);
    const jaw = sph(0.085, skin, 1, 0.8, 1); jaw.position.set(0, -0.045, 0.012); h.add(jaw);
    const nose = sph(0.02, skin, 0.9, 1.4, 1.2); nose.position.set(0, 0.015, 0.108); h.add(nose);
    for (const s of [1, -1]) {
      const eye = sph(0.014, new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.2 }), 1.2, 0.8, 0.6); eye.position.set(s * 0.038, 0.05, 0.1); h.add(eye);
      const iris = sph(0.0075, new THREE.MeshStandardMaterial({ color: 0x1a0f08, roughness: 0.1 }), 1, 1, 0.6); iris.position.set(s * 0.038, 0.05, 0.108); h.add(iris);
      const brow = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.008, 0.01), new THREE.MeshStandardMaterial({ color: 0x120c08, roughness: 0.9 })); brow.position.set(s * 0.038, 0.073, 0.103); h.add(brow);
      const ear = sph(0.022, skin, 0.5, 1, 0.8); ear.position.set(s * 0.1, 0.03, 0); h.add(ear);
    }
    const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.005, 0.008), new THREE.MeshStandardMaterial({ color: 0x5a2a25, roughness: 0.5 })); mouth.position.set(0, -0.045, 0.1); h.add(mouth);
    const hairMat = new THREE.MeshStandardMaterial({ color: 0x0d0907, roughness: 0.95 });
    if (cfg.beard) {
      const b = new THREE.Mesh(new THREE.SphereGeometry(0.09, 20, 14, 0, Math.PI * 2, Math.PI * 0.42, Math.PI * 0.5), hairMat);
      b.scale.set(1.0, 0.95, 1.1); b.position.set(0, -0.025, 0.012); h.add(b);
      const st = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.01, 0.012), hairMat); st.position.set(0, -0.026, 0.104); h.add(st);
    }
    const hat = cfg.hat ?? "none";
    if (hat === "kumma") {
      const c = new THREE.Mesh(new THREE.SphereGeometry(0.106, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.46), cloth(cfg.hatColor ?? 0xf4f0e6, 0.9));
      c.scale.set(1, 1.1, 1.08); c.position.y = 0.05; c.castShadow = true; h.add(c);
      const band = new THREE.Mesh(new THREE.TorusGeometry(0.103, 0.006, 6, 24), new THREE.MeshStandardMaterial({ color: 0xcdb27a, roughness: 0.6, metalness: 0.4 }));
      band.rotation.x = Math.PI / 2; band.position.y = 0.075; band.scale.set(1, 1.08, 1); h.add(band);
    } else if (hat === "masar") {
      const tex = canvasTex(128, 64, (c, w, hh) => {
        c.fillStyle = "#7a3b1c"; c.fillRect(0, 0, w, hh);
        const cols = ["#d9a441", "#2c5a3a", "#b0332a", "#f2e2b8", "#1f3d6b"];
        for (let i = 0; i < 14; i++) { c.fillStyle = cols[i % cols.length]; c.fillRect(i * 9, 0, 4, hh); }
        for (let y = 0; y < hh; y += 8) { c.fillStyle = "rgba(255,255,255,.18)"; c.fillRect(0, y, w, 1); }
      });
      const m = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9, bumpMap: fabricBump ?? undefined, bumpScale: 0.6 });
      const c = new THREE.Mesh(new THREE.SphereGeometry(0.118, 22, 14, 0, Math.PI * 2, 0, Math.PI * 0.62), m);
      c.scale.set(1.02, 0.95, 1.12); c.position.y = 0.055; c.castShadow = true; h.add(c);
      const tail = new THREE.Mesh(new THREE.TorusGeometry(0.108, 0.026, 8, 24), m);
      tail.rotation.x = Math.PI / 2; tail.position.y = 0.075; tail.scale.set(1.02, 1.12, 1.4); h.add(tail);
    } else if (hat === "cap") {
      const c = new THREE.Mesh(new THREE.SphereGeometry(0.108, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.5), cloth(cfg.hatColor ?? 0x1c3a6b));
      c.scale.set(1, 1.0, 1.1); c.position.y = 0.065; c.castShadow = true; h.add(c);
      const br = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.008, 0.09), cloth(cfg.hatColor ?? 0x1c3a6b)); br.position.set(0, 0.07, 0.13); br.rotation.x = 0.15; h.add(br);
    } else if (hat === "helmet") {
      const c = new THREE.Mesh(new THREE.SphereGeometry(0.135, 22, 14, 0, Math.PI * 2, 0, Math.PI * 0.72), new THREE.MeshPhysicalMaterial({ color: cfg.hatColor ?? 0xff6a00, roughness: 0.25, clearcoat: 1 }));
      c.scale.set(1, 1.02, 1.12); c.position.y = 0.04; c.castShadow = true; h.add(c);
      const visor = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.045, 0.02), new THREE.MeshPhysicalMaterial({ color: 0x0a0a10, roughness: 0.05, metalness: 0.6 })); visor.position.set(0, 0.055, 0.138); h.add(visor);
    }
  }

  setFingers(ext: boolean[], handSide = 1) {
    for (const a of this.arms) {
      for (let i = 0; i < 4; i++) {
        const e = ext[i];
        a.fingers[i].prox.rotation.x = e ? 0 : -1.35;
        a.fingers[i].dist.rotation.x = e ? 0 : -1.5;
        a.fingers[i].prox.rotation.z = e ? (i === 0 ? 0.05 : -0.05) * handSide * (i === 1 ? -1 : 1) : 0;
      }
      a.thumb.rotation.x = ext[4] ? 0 : -0.8;
    }
  }
  private applyFt(a: Arm, instant: boolean, k = 1) {
    for (let i = 0; i < 4; i++) {
      const f = a.fingers[i];
      f.prox.rotation.x = instant ? a.ft.p[i] : f.prox.rotation.x + (a.ft.p[i] - f.prox.rotation.x) * k;
      f.dist.rotation.x = instant ? a.ft.d[i] : f.dist.rotation.x + (a.ft.d[i] - f.dist.rotation.x) * k;
      f.prox.rotation.z = instant ? a.ft.z[i] : f.prox.rotation.z + (a.ft.z[i] - f.prox.rotation.z) * k;
    }
    a.thumb.rotation.x = instant ? a.ft.t : a.thumb.rotation.x + (a.ft.t - a.thumb.rotation.x) * k;
  }
  setFingersOne(armIdx: number, ext: boolean[]) {
    const a = this.arms[armIdx];
    for (let i = 0; i < 4; i++) { a.ft.p[i] = ext[i] ? 0 : -1.35; a.ft.d[i] = ext[i] ? 0 : -1.5; a.ft.z[i] = ext[i] ? (i === 0 ? 0.12 : -0.12) : 0; }
    a.ft.t = ext[4] ? 0 : -0.8;
    this.applyFt(a, !this.smooth);
  }
  /** Relaxed grip (finger curl eases toward the target when smoothing is on) */
  gripArm(armIdx: number, amount = 0.6) {
    const a = this.arms[armIdx];
    // distal joints curl a little more than proximal, index finger slightly less – looks like a real wrap grip
    const bias = [0.9, 1.0, 1.05, 1.1];
    for (let i = 0; i < 4; i++) { a.ft.p[i] = -amount * 1.3 * bias[i]; a.ft.d[i] = -amount * 1.45 * bias[i]; a.ft.z[i] = 0; }
    a.ft.t = -amount * 0.7;
    this.applyFt(a, !this.smooth);
  }
  /** called once per frame: eases finger joints toward their targets */
  updateFingers() { if (!this.smooth) return; const k = 1 - Math.exp(-18 * this.dt); for (const a of this.arms) this.applyFt(a, false, k); }

  relax() {
    this.arms.forEach((a, i) => {
      const s = i === 0 ? 1 : -1;
      a.upper.quaternion.setFromEuler(new THREE.Euler(0, 0, s * 0.06));
      a.fore.quaternion.setFromEuler(new THREE.Euler(-0.12, 0, 0));
      a.hand.quaternion.identity();
    });
    this.legs.forEach((l) => { l.thigh.quaternion.identity(); l.shin.quaternion.identity(); l.foot.quaternion.identity(); });
    this.arms.forEach((a) => { a.has = false; });
    this.neck.rotation.set(0, 0, 0); this.head.rotation.set(0, 0, 0);
    this.spine.rotation.set(0, 0, 0);
    this.hips.position.y = 0.94;
    this.hips.rotation.set(0, 0, 0);
    if (this.skirt) { this.skirt.visible = true; this.skirt.scale.set(1, 1, 0.75); this.skirt.position.y = -0.3; this.skirt.rotation.set(0, 0, 0); }
  }

  /** procedural gait (FK). speed in m/s */
  walk(dt: number, speed: number) {
    this.speedBlend += (speed - this.speedBlend) * Math.min(1, dt * 8);
    const sb = this.speedBlend;
    this.phase += dt * (2.2 + sb * 1.15) * (sb > 0.05 ? 1 : 0);
    const amp = clamp(sb / 3, 0, 1) * (sb > 3.2 ? 1.15 : 0.8);
    const s = Math.sin(this.phase * Math.PI * 2 * 0.5);
    const c = Math.cos(this.phase * Math.PI * 2 * 0.5);
    const [lL, lR] = this.legs;
    lL.thigh.rotation.x = -s * 0.7 * amp;
    lR.thigh.rotation.x = s * 0.7 * amp;
    lL.shin.rotation.x = Math.max(0, c * 1.0 * Math.sign(-s) * 0.0 + (s > 0 ? 0 : Math.abs(c)) * 1.0) * amp;
    lR.shin.rotation.x = Math.max(0, (s < 0 ? 0 : Math.abs(c)) * 1.0) * amp;
    lL.foot.rotation.x = -lL.shin.rotation.x * 0.3; lR.foot.rotation.x = -lR.shin.rotation.x * 0.3;
    this.arms[0].upper.rotation.x = s * 0.55 * amp;
    this.arms[1].upper.rotation.x = -s * 0.55 * amp;
    this.arms[0].fore.rotation.x = -0.2 - Math.max(0, -s) * 0.5 * amp;
    this.arms[1].fore.rotation.x = -0.2 - Math.max(0, s) * 0.5 * amp;
    this.hips.position.y = 0.94 - Math.abs(Math.sin(this.phase * Math.PI)) * 0.035 * amp + (1 - amp) * 0.0;
    this.spine.rotation.y = -s * 0.1 * amp;
    this.spine.rotation.x = 0.05 * amp;
    if (this.skirt) { this.skirt.rotation.x = -Math.abs(s) * 0.12 * amp; }
  }

  /** arm IK to world target. armIdx 0 = character's left (+x local), 1 = right */
  reach(armIdx: number, target: THREE.Vector3, handQuatWorld?: THREE.Quaternion, poleOut = 0.5) {
    const a = this.arms[armIdx];
    const side = armIdx === 0 ? 1 : -1;
    a.shoulder.updateWorldMatrix(true, false);
    const pole = new THREE.Vector3(side * poleOut, -0.35, -0.6);
    this.spine.localToWorld(pole.add(new THREE.Vector3(0, 0.5, 0)));
    // animation blending: the IK goal and hand orientation ease toward whatever the caller asks for
    if (!a.has || !this.smooth) { a.tgt.copy(target); if (handQuatWorld) a.hq.copy(handQuatWorld); a.has = true; }
    else { const k = 1 - Math.exp(-this.reachRate * this.dt); a.tgt.lerp(target, k); if (handQuatWorld) a.hq.slerp(handQuatWorld, k); }
    ik2(a.upper, a.fore, L_UP, L_FORE, a.tgt, pole);
    if (handQuatWorld) {
      a.fore.updateWorldMatrix(true, false);
      const fq = new THREE.Quaternion(); a.fore.getWorldQuaternion(fq);
      a.hand.quaternion.copy(fq.invert()).multiply(a.hq);
    }
  }
  /** leg IK to world target (ankle position) */
  stepLeg(legIdx: number, target: THREE.Vector3, kneeOut = 0.1) {
    const l = this.legs[legIdx];
    const side = legIdx === 0 ? 1 : -1;
    l.thigh.updateWorldMatrix(true, false);
    const pole = new THREE.Vector3(side * kneeOut, -0.1, 1.0);
    this.hips.localToWorld(pole.add(new THREE.Vector3(side * 0.09, 0, 0)));
    ik2(l.thigh, l.shin, L_THIGH, L_SHIN, target, pole);
  }
  handWorld(armIdx: number, out = new THREE.Vector3()) {
    const a = this.arms[armIdx];
    a.hand.updateWorldMatrix(true, false);
    return a.hand.localToWorld(out.set(0, -0.07, 0));
  }
  sitPose() {
    if (this.skirt) { this.skirt.visible = false; }
  }
  standPose() {
    if (this.skirt) this.skirt.visible = true;
  }
  worldHead(out = new THREE.Vector3()) { this.head.updateWorldMatrix(true, false); return this.head.localToWorld(out.set(0, 0.06, 0.05)); }
}
