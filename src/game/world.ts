import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { asphaltMaps, stuccoMaps, sandMaps, concreteMaps } from "./pbr";
import { CAMP, CROSS_Z, KUKH, INNER_X_E, canvasTex, fbm, noiseCanvas, rng, rr, pick, terrainH, smooth } from "./util";

const V = THREE.Vector3;
export interface Rect { x0: number; x1: number; z0: number; z1: number }

class Inst {
  mesh: THREE.InstancedMesh;
  n = 0;
  constructor(public geo: THREE.BufferGeometry, mat: THREE.Material, cap: number, shadow = true, receive = true) {
    this.mesh = new THREE.InstancedMesh(geo, mat, cap);
    this.mesh.castShadow = shadow; this.mesh.receiveShadow = receive;
    this.mesh.frustumCulled = false;
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3).fill(1), 3);
  }
  private m = new THREE.Matrix4(); private q = new THREE.Quaternion(); private e = new THREE.Euler(); private c = new THREE.Color();
  add(x: number, y: number, z: number, sx: number, sy: number, sz: number, ry = 0, color?: THREE.ColorRepresentation, rx = 0, rz = 0) {
    if (this.n >= this.mesh.instanceMatrix.count) return;
    this.m.compose(new V(x, y, z), this.q.setFromEuler(this.e.set(rx, ry, rz)), new V(sx, sy, sz));
    this.mesh.setMatrixAt(this.n, this.m);
    if (color !== undefined) { this.c.set(color); this.mesh.setColorAt(this.n, this.c); }
    this.n++;
  }
  /** add in a local frame (origin ox,oz rotated by rot) */
  local(ox: number, oz: number, rot: number, lx: number, ly: number, lz: number, sx: number, sy: number, sz: number, color?: THREE.ColorRepresentation) {
    const c = Math.cos(rot), s = Math.sin(rot);
    this.add(ox + lx * c + lz * s, ly, oz - lx * s + lz * c, sx, sy, sz, rot, color);
  }
  done() { this.mesh.count = this.n; this.mesh.instanceMatrix.needsUpdate = true; if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true; }
}

export class World {
  group = new THREE.Group();
  colliders: Rect[] = [];
  grid = new Map<string, Rect[]>();
  roads: (Rect & { kind: string })[] = [];
  lots: Rect[] = [];
  lamps: THREE.Vector3[] = [];
  litWin: THREE.MeshStandardMaterial;
  lampMat: THREE.MeshStandardMaterial;
  signMats: THREE.MeshStandardMaterial[] = [];
  stringMat: THREE.MeshStandardMaterial;
  lanternMats: THREE.MeshStandardMaterial[] = [];
  kukh = { counter: new V(), worker: new V(), tables: [] as THREE.Vector3[], tray: new V() };
  mountains!: THREE.Mesh;

  private boxes: Inst; private wins: Inst; private lit: Inst; private cyls: Inst; private lampHeads: Inst;
  private trunks: Inst; private crowns: Inst; private bushes: Inst; private leafy: Inst;

  constructor() {
    const stucco = canvasTex(256, 256, (c, w, h) => {
      noiseCanvas(c, w, h, "#d8d8d8", 38);
      c.globalAlpha = 0.06; c.fillStyle = "#000";
      for (let i = 0; i < 30; i++) c.fillRect(Math.random() * w, Math.random() * h, 40 + Math.random() * 60, 1 + Math.random() * 2);
      c.globalAlpha = 1;
    }, true, [1, 1]);
    const bump = canvasTex(256, 256, (c, w, h) => noiseCanvas(c, w, h, "#808080", 110), false);
    void bump; const stuccoPBR = stuccoMaps();
    const wallMat = new THREE.MeshStandardMaterial({ color: 0xffffff, map: stucco, normalMap: stuccoPBR.normal, normalScale: new THREE.Vector2(1.1, 1.1), roughnessMap: stuccoPBR.rough, roughness: 1 });
    const box = new THREE.BoxGeometry(1, 1, 1);
    this.boxes = new Inst(box, wallMat, 20000);
    this.wins = new Inst(box, new THREE.MeshPhysicalMaterial({ color: 0x14212a, roughness: 0.05, metalness: 0.7, clearcoat: 1, envMapIntensity: 1.6 }), 14000, false);
    this.litWin = new THREE.MeshStandardMaterial({ color: 0x251e14, emissive: 0xffc070, emissiveIntensity: 0.0, roughness: 0.2, metalness: 0.2 });
    this.lit = new Inst(box, this.litWin, 8000, false);
    this.cyls = new Inst(new THREE.CylinderGeometry(1, 1, 1, 14), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6 }), 3000);
    this.lampMat = new THREE.MeshStandardMaterial({ color: 0x333333, emissive: 0xffd9a0, emissiveIntensity: 0, roughness: 0.4 });
    this.lampHeads = new Inst(new THREE.BoxGeometry(0.9, 0.12, 0.35), this.lampMat, 400, false);
    this.stringMat = new THREE.MeshStandardMaterial({ color: 0x222222, emissive: 0xffc46b, emissiveIntensity: 0.4, roughness: 0.3 });

    // palms
    const trunkTex = canvasTex(64, 128, (c, w, h) => {
      noiseCanvas(c, w, h, "#7a6247", 50);
      c.strokeStyle = "rgba(30,20,10,.55)"; c.lineWidth = 3;
      for (let y = 0; y < h; y += 9) { c.beginPath(); c.moveTo(0, y); c.lineTo(w, y + 3); c.stroke(); }
    }, true);
    const tg = new THREE.CylinderGeometry(0.17, 0.27, 1, 8, 1); tg.translate(0, 0.5, 0);
    this.trunks = new Inst(tg, new THREE.MeshStandardMaterial({ map: trunkTex, bumpMap: trunkTex, bumpScale: 2, roughness: 1 }), 2500);
    this.crowns = new Inst(this.frondGeo(), new THREE.MeshStandardMaterial({ map: this.frondTex(), alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.65 }), 2500, false);
    const bgeo = new THREE.IcosahedronGeometry(1, 1); bgeo.scale(1, 0.7, 1);
    this.bushes = new Inst(bgeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, flatShading: true }), 3000, true);
    const lg = new THREE.IcosahedronGeometry(1, 1); lg.scale(1, 0.55, 1);
    this.leafy = new Inst(lg, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, flatShading: true }), 1200, true);

    this.buildTerrain();
    this.buildRoads();
    this.buildBlocks();
    this.buildLamps();
    this.buildKukh();
    this.buildDesert();
    this.buildMountains();
    this.buildSigns();
    for (const i of [this.boxes, this.wins, this.lit, this.cyls, this.lampHeads, this.trunks, this.crowns, this.bushes, this.leafy]) { i.done(); this.group.add(i.mesh); }
  }

  // ------------------------------------------------------------- colliders
  addCollider(r: Rect) {
    this.colliders.push(r);
    for (let gx = Math.floor(r.x0 / 40); gx <= Math.floor(r.x1 / 40); gx++)
      for (let gz = Math.floor(r.z0 / 40); gz <= Math.floor(r.z1 / 40); gz++) {
        const k = gx + "," + gz; let a = this.grid.get(k); if (!a) this.grid.set(k, (a = [])); a.push(r);
      }
  }
  /** push circle out of colliders; returns true when hit */
  resolve(p: THREE.Vector3, r: number, normal?: THREE.Vector3): boolean {
    let hit = false;
    for (let gx = Math.floor((p.x - r) / 40); gx <= Math.floor((p.x + r) / 40); gx++)
      for (let gz = Math.floor((p.z - r) / 40); gz <= Math.floor((p.z + r) / 40); gz++) {
        const a = this.grid.get(gx + "," + gz); if (!a) continue;
        for (const b of a) {
          const cx = Math.max(b.x0, Math.min(p.x, b.x1)), cz = Math.max(b.z0, Math.min(p.z, b.z1));
          let dx = p.x - cx, dz = p.z - cz; const d2 = dx * dx + dz * dz;
          if (d2 < r * r) {
            let d = Math.sqrt(d2);
            if (d < 1e-4) { dx = 1; dz = 0; d = 1e-4; const pen = Math.min(p.x - b.x0, b.x1 - p.x); dx = p.x - b.x0 < b.x1 - p.x ? -1 : 1; p.x += dx * (pen + r); hit = true; normal?.set(dx, 0, 0); continue; }
            p.x += (dx / d) * (r - d); p.z += (dz / d) * (r - d); hit = true; normal?.set(dx / d, 0, dz / d);
          }
        }
      }
    return hit;
  }

  // ------------------------------------------------------------- terrain
  private buildTerrain() {
    const size = 2800, seg = 330;
    const g = new THREE.PlaneGeometry(size, size, seg, seg);
    g.rotateX(-Math.PI / 2);
    const pos = g.attributes.position as THREE.BufferAttribute;
    const col = new Float32Array(pos.count * 3);
    const c = new THREE.Color(), a = new THREE.Color(0xc9b392), b = new THREE.Color(0xdcb27a), d = new THREE.Color(0xe8c892), e = new THREE.Color(0x9a7f5c);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      const h = terrainH(x, z);
      pos.setY(i, h);
      const des = smooth(-90, -190, x);
      c.copy(a).lerp(b, des);
      c.lerp(d, smooth(1, 9, h) * 0.6);
      c.lerp(e, smooth(0.6, 0.9, fbm(x * 0.02, z * 0.02)) * 0.4);
      const n = 0.92 + fbm(x * 0.1, z * 0.1, 2) * 0.16;
      col[i * 3] = c.r * n; col[i * 3 + 1] = c.g * n; col[i * 3 + 2] = c.b * n;
    }
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    g.computeVertexNormals();
    const sand = canvasTex(512, 512, (cx, w, h) => {
      noiseCanvas(cx, w, h, "#e6d8bd", 50);
      cx.globalAlpha = 0.15;
      for (let i = 0; i < 700; i++) { cx.fillStyle = Math.random() > 0.5 ? "#fff" : "#6b5333"; cx.fillRect(Math.random() * w, Math.random() * h, 2 + Math.random() * 3, 1 + Math.random() * 2); }
      cx.globalAlpha = 1;
    }, true, [450, 450]);
    const sandBump = canvasTex(256, 256, (cx, w, h) => noiseCanvas(cx, w, h, "#808080", 140), false, [700, 700]);
    void sandBump; const sandPBR = sandMaps([600, 600]);
    const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, map: sand, normalMap: sandPBR.normal, normalScale: new THREE.Vector2(1.4, 1.4), roughnessMap: sandPBR.rough, roughness: 1 }));
    mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  // ------------------------------------------------------------- roads
  private roadMat!: THREE.MeshStandardMaterial;
  private roadPBR!: ReturnType<typeof asphaltMaps>;
  /** 0 dry .. 1 soaked: lowers roughness so the road mirrors the sky & lights (real reflections) */
  setWet(w: number) {
    void this.roadPBR;
    this.roadMat.roughness = 1 - 0.78 * w;
    this.roadMat.envMapIntensity = 1 + w * 1.4;
    this.roadMat.color.setScalar(1 - 0.35 * w);
  }
  private roadStrip(r: Rect, kind: string, yOff = 0) {
    this.roads.push({ ...r, kind });
    const w = r.x1 - r.x0, d = r.z1 - r.z0;
    const g = new THREE.PlaneGeometry(w, d, Math.max(1, Math.round(w / 40)), Math.max(1, Math.round(d / 40)));
    g.rotateX(-Math.PI / 2);
    g.translate((r.x0 + r.x1) / 2, 0.03 + yOff, (r.z0 + r.z1) / 2);
    const uv = g.attributes.uv as THREE.BufferAttribute, p = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, p.getX(i) / 7, p.getZ(i) / 7);
    const m = new THREE.Mesh(g, kind === "track" ? this.trackMat : this.roadMat);
    m.receiveShadow = true;
    this.group.add(m);
  }
  private trackMat!: THREE.MeshStandardMaterial;
  private inRoad(x: number, z: number, skip?: Rect) {
    for (const r of this.roads) if (r !== skip && x > r.x0 - 1.2 && x < r.x1 + 1.2 && z > r.z0 - 1.2 && z < r.z1 + 1.2) return true;
    return false;
  }
  private buildRoads() {
    const asph = canvasTex(512, 512, (c, w, h) => {
      noiseCanvas(c, w, h, "#3a3a3d", 34);
      c.globalAlpha = 0.25;
      for (let i = 0; i < 500; i++) { c.fillStyle = Math.random() > 0.4 ? "#777" : "#111"; c.fillRect(Math.random() * w, Math.random() * h, 1 + Math.random() * 2, 1 + Math.random() * 2); }
      c.globalAlpha = 0.07; c.fillStyle = "#000";
      for (let i = 0; i < 4; i++) c.fillRect(0, h * 0.3 + i * 30, w, 6);
      c.globalAlpha = 1;
    }, true, [1, 1]);
    asph.wrapS = asph.wrapT = THREE.RepeatWrapping;
    const abump = canvasTex(256, 256, (c, w, h) => noiseCanvas(c, w, h, "#808080", 160), false); abump.wrapS = abump.wrapT = THREE.RepeatWrapping;
    const asphPBR = asphaltMaps(); this.roadPBR = asphPBR;
    this.roadMat = new THREE.MeshStandardMaterial({ map: asph, normalMap: asphPBR.normal, normalScale: new THREE.Vector2(1, 1), roughnessMap: asphPBR.rough, roughness: 1, metalness: 0.0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const dirt = canvasTex(256, 256, (c, w, h) => {
      noiseCanvas(c, w, h, "#c9a46f", 40);
      c.globalAlpha = 0.18; c.fillStyle = "#4a3820";
      c.fillRect(w * 0.28, 0, 12, h); c.fillRect(w * 0.62, 0, 12, h); c.globalAlpha = 1;
    }, true); dirt.wrapS = dirt.wrapT = THREE.RepeatWrapping;
    this.trackMat = new THREE.MeshStandardMaterial({ map: dirt, normalMap: asphPBR.normal, normalScale: new THREE.Vector2(1.6, 1.6), roughnessMap: asphPBR.rough, roughness: 1, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });

    const ZMAX = 1100;
    const side: Rect = { x0: -13, x1: -5, z0: -ZMAX, z1: ZMAX };
    const north: Rect = { x0: 5, x1: 13, z0: -ZMAX, z1: ZMAX };
    this.roadStrip(side, "main"); this.roadStrip(north, "main");
    const zr = 4;
    // east & west service roads
    this.roadStrip({ x0: 24.5, x1: 31.5, z0: -344, z1: 264 }, "street");
    this.roadStrip({ x0: -31.5, x1: -24.5, z0: -344, z1: 264 }, "street");
    for (const z of CROSS_Z) {
      this.roadStrip({ x0: 13, x1: 330, z0: z - zr, z1: z + zr }, "street");
      this.roadStrip({ x0: -108, x1: -13, z0: z - zr, z1: z + zr }, "street");
    }
    this.roadStrip({ x0: -330, x1: -108, z0: CAMP.z - 3.5, z1: CAMP.z + 3.5 }, "track");
    for (const x of INNER_X_E) this.roadStrip({ x0: x - 4, x1: x + 4, z0: -344, z1: 264 }, "street");
    // KUKH parking apron
    const ap = new THREE.Mesh(new THREE.PlaneGeometry(10, 52).rotateX(-Math.PI / 2).translate(36, 0.034, -62), new THREE.MeshStandardMaterial({ color: 0x6b6b6e, roughness: 0.9, bumpMap: abump, bumpScale: 0.8, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }));
    ap.receiveShadow = true; this.group.add(ap);
    this.roads.push({ x0: 31, x1: 41, z0: -88, z1: -36, kind: "lot" });

    // markings (instanced thin boxes)
    const white = new Inst(new THREE.BoxGeometry(1, 0.01, 1), new THREE.MeshStandardMaterial({ color: 0xe8e8e0, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 }), 9000, false);
    const yellow = new Inst(new THREE.BoxGeometry(1, 0.01, 1), new THREE.MeshStandardMaterial({ color: 0xe8b920, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 }), 2000, false);
    for (const r of [side, north]) {
      const cx = (r.x0 + r.x1) / 2;
      const sgn = cx < 0 ? 1 : -1; // towards median
      for (let z = -ZMAX; z < ZMAX; z += 12) {
        const zc = z + 3;
        if (!(this.inRoadCross(cx, zc))) white.add(cx, 0.045, zc, 0.15, 1, 4.5);
      }
      white.add(cx - sgn * 4 + sgn * 0.0 - sgn * 0 + (cx < 0 ? -0.0 : 0), 0.045, 0, 0.18, 1, 2 * ZMAX); // outer edge
      yellow.add(cx + sgn * 3.85, 0.045, 0, 0.18, 1, 2 * ZMAX);
    }
    for (const r of this.roads) {
      if (r.kind !== "street") continue;
      const horiz = r.x1 - r.x0 > r.z1 - r.z0;
      if (horiz) { for (let x = r.x0 + 3; x < r.x1 - 3; x += 9) if (!this.inRoad(x, (r.z0 + r.z1) / 2, r)) white.add(x, 0.04, (r.z0 + r.z1) / 2, 3.5, 1, 0.14); }
      else { for (let z = r.z0 + 3; z < r.z1 - 3; z += 9) if (!this.inRoad((r.x0 + r.x1) / 2, z, r)) white.add((r.x0 + r.x1) / 2, 0.04, z, 0.14, 1, 3.5); }
    }
    white.done(); yellow.done(); this.group.add(white.mesh, yellow.mesh);

    // curbs / median / sidewalks
    const conPBR = concreteMaps();
    const concrete = new THREE.MeshStandardMaterial({ color: 0xbdb7ab, roughness: 1, normalMap: conPBR.normal, roughnessMap: conPBR.rough });
    const curbs = new Inst(new THREE.BoxGeometry(1, 1, 1), concrete, 400);
    curbs.add(0, 0.09, 0, 10.4, 0.18, 2 * ZMAX, 0, 0xbbb5a8);
    const soil = new THREE.Mesh(new THREE.PlaneGeometry(9.4, 2 * ZMAX).rotateX(-Math.PI / 2).translate(0, 0.185, 0), new THREE.MeshStandardMaterial({ color: 0x8b7452, roughness: 1, bumpMap: abump, bumpScale: 2 }));
    soil.receiveShadow = true; this.group.add(soil);
    // sidewalks in segments between cross streets
    const edges = [-ZMAX, ...CROSS_Z.flatMap((z) => [z - zr - 0.5, z + zr + 0.5]), ZMAX];
    for (let i = 0; i < edges.length; i += 2) {
      const z0 = edges[i], z1 = edges[i + 1];
      curbs.add(14.6, 0.08, (z0 + z1) / 2, 3.2, 0.16, z1 - z0, 0, 0xcfc9bc);
      curbs.add(-14.6, 0.08, (z0 + z1) / 2, 3.2, 0.16, z1 - z0, 0, 0xcfc9bc);
    }
    curbs.done(); this.group.add(curbs.mesh);

    // median palms + shrubs
    for (let z = -ZMAX + 8; z < ZMAX; z += 15) {
      this.palm(0, z, rr(7, 10));
      this.bushes.add(0, 0.3, z + 7.5, 0.9, 0.7, 0.9, rng() * 6, 0x3d6b2f);
    }
    for (let z = -ZMAX + 12; z < ZMAX; z += 28) {
      this.palm(20, z + rr(-3, 3), rr(6, 9)); this.palm(-20, z + rr(-3, 3), rr(6, 9));
    }
  }
  private inRoadCross(x: number, z: number) {
    for (const r of this.roads) if (r.kind === "street" && r.x1 - r.x0 > r.z1 - r.z0 && x > r.x0 - 1 && x < r.x1 + 1 && Math.abs(z - (r.z0 + r.z1) / 2) < 7) return true;
    return false;
  }

  // ------------------------------------------------------------- vegetation
  private frondTex() {
    return canvasTex(128, 256, (c, w, h) => {
      c.clearRect(0, 0, w, h);
      c.strokeStyle = "#4b6b2a"; c.lineWidth = 3; c.beginPath(); c.moveTo(w / 2, h); c.lineTo(w / 2, 0); c.stroke();
      for (let y = 8; y < h; y += 5) {
        const t = y / h, len = (w / 2) * (0.35 + 0.65 * Math.sin(Math.min(1, (1 - t) * 1.5 + 0.1) * Math.PI * 0.5)) * (t < 0.04 ? 0.4 : 1);
        const g = 90 + Math.random() * 60;
        c.strokeStyle = `rgb(${50 + Math.random() * 30},${g},${30 + Math.random() * 20})`; c.lineWidth = 1.6;
        for (const s of [-1, 1]) { c.beginPath(); c.moveTo(w / 2, y); c.lineTo(w / 2 + s * len, y + len * 0.6); c.stroke(); }
      }
    });
  }
  private frondGeo() {
    const geos: THREE.BufferGeometry[] = [];
    const n = 16;
    for (let i = 0; i < n; i++) {
      const pos: number[] = [], uv: number[] = [], idx: number[] = [];
      const seg = 7, len = 3.3 * (0.85 + (i % 3) * 0.1), wid = 0.95;
      const lift = 0.7 + (i % 4) * 0.35;
      for (let j = 0; j <= seg; j++) {
        const t = j / seg;
        const r = t * len, y = Math.sin(t * 1.5) * lift - t * t * 1.5 * (1 + (i % 2) * 0.3);
        const w = wid * (0.4 + Math.sin(t * Math.PI) * 0.6) * 0.5;
        pos.push(r, y, -w, r, y, w); uv.push(0, t, 1, t);
        if (j < seg) { const a = j * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex(idx);
      g.rotateX(0); g.rotateY((i / n) * Math.PI * 2 + (i % 2) * 0.2);
      g.computeVertexNormals();
      geos.push(g);
    }
    return mergeGeometries(geos.map((g) => g.toNonIndexed()))!;
  }
  palm(x: number, z: number, h = 8) {
    const y = terrainH(x, z);
    this.trunks.add(x, y, z, 1, h, 1, rng() * 6);
    this.crowns.add(x, y + h - 0.1, z, 1.1 + rng() * 0.3, 1.1 + rng() * 0.2, 1.1, rng() * 6, new THREE.Color().setHSL(0.24 + rng() * 0.05, 0.35, 0.72 + rng() * 0.14));
  }
  tree(x: number, z: number, s = 1) {
    const y = terrainH(x, z);
    this.trunks.add(x, y, z, 0.7 * s, 2.2 * s, 0.7 * s);
    for (let i = 0; i < 3; i++) this.leafy.add(x + rr(-1, 1) * s, y + 2.6 * s + rr(0, 0.8), z + rr(-1, 1) * s, rr(1.5, 2.2) * s, 1.3 * s, rr(1.5, 2.2) * s, rng() * 6, new THREE.Color().setHSL(0.25 + rng() * 0.05, 0.4, 0.2 + rng() * 0.07));
  }

  // ------------------------------------------------------------- blocks, lots, villas & apartments
  private buildBlocks() {
    const eastCols: [number, number][] = [[34, 106], [118, 210], [222, 330]];
    const westCols: [number, number][] = [[-100, -34]];
    const reserved: Rect[] = [{ x0: 30, x1: 70, z0: -100, z1: -36 }];
    for (let zi = 0; zi < CROSS_Z.length - 1; zi++) {
      const z0 = CROSS_Z[zi] + 6, z1 = CROSS_Z[zi + 1] - 6, mid = (z0 + z1) / 2;
      for (const [cols, west] of [[eastCols, false], [westCols, true]] as [[number, number][], boolean][]) {
        for (const [x0, x1] of cols) {
          const n = Math.max(2, Math.round((x1 - x0) / 25)), lw = (x1 - x0) / n;
          for (let i = 0; i < n; i++) {
            for (const row of [0, 1]) {
              const lot: Rect = { x0: x0 + i * lw + 0.5, x1: x0 + (i + 1) * lw - 0.5, z0: row === 0 ? z0 : mid + 0.5, z1: row === 0 ? mid - 0.5 : z1 };
              if (reserved.some((r) => lot.x1 > r.x0 && lot.x0 < r.x1 && lot.z1 > r.z0 && lot.z0 < r.z1)) continue;
              const front = row === 0 ? -1 : 1; // -1: front faces north (-z)
              const isFirst = !west ? x0 === 34 : x0 === -100;
              this.lot(lot, front, i === 0 && x0 === (west ? -100 : 34) && isFirst);
            }
          }
        }
      }
    }
  }
  private lot(l: Rect, front: number, mainStrip: boolean) {
    const w = l.x1 - l.x0, d = l.z1 - l.z0, cx = (l.x0 + l.x1) / 2, cz = (l.z0 + l.z1) / 2;
    const rot = front > 0 ? 0 : Math.PI;
    const r = rng();
    const wallCols = [0xe9dfc9, 0xefe7d6, 0xd9c8a6, 0xf2ece0, 0xe0cba6, 0xcdb48f];
    const accents = [0x7a5a3a, 0x9a7b4f, 0x4c5a68, 0x8c6a4a, 0x6a4a35, 0x3a4a3c];
    this.lots.push(l);
    const B = this.boxes;
    const wallCol = pick(wallCols), acc = pick(accents);
    // compound wall with gate
    const wh = 2.3, wt = 0.28;
    const gate = 4.6;
    const fz = front * (d / 2 - wt / 2);
    const segW = (w - gate) / 2;
    B.add(cx - gate / 2 - segW / 2, wh / 2, cz + fz, segW, wh, wt, 0, wallCol);
    B.add(cx + gate / 2 + segW / 2, wh / 2, cz + fz, segW, wh, wt, 0, wallCol);
    B.add(cx, wh / 2 + 0.2, cz + fz, gate, wh - 0.4, 0.08, 0, 0x2c3338);
    for (const s of [-1, 1]) B.add(cx + s * (gate / 2 + 0.2), wh / 2 + 0.3, cz + fz, 0.5, wh + 0.6, 0.5, 0, acc);
    B.add(cx, wh / 2, cz - front * (d / 2 - wt / 2), w, wh, wt, 0, wallCol);
    for (const s of [-1, 1]) B.add(cx + s * (w / 2 - wt / 2), wh / 2, cz, wt, wh, d, 0, wallCol);
    B.add(cx - gate / 2 - segW / 2, wh + 0.07, cz + fz, segW + 0.1, 0.14, wt + 0.1, 0, acc);
    B.add(cx + gate / 2 + segW / 2, wh + 0.07, cz + fz, segW + 0.1, 0.14, wt + 0.1, 0, acc);
    if (r < 0.1) { // empty plot
      for (let i = 0; i < 3; i++) this.bushes.add(cx + rr(-w / 3, w / 3), 0.4, cz + rr(-d / 3, d / 3), rr(0.7, 1.3), 0.8, rr(0.7, 1.3), rng() * 6, 0x6e7a3a);
      this.palm(cx + rr(-4, 4), cz + rr(-5, 5), rr(6, 9));
      this.addCollider({ x0: l.x0 + 0.1, x1: l.x1 - 0.1, z0: l.z0 + 0.1, z1: l.z1 - 0.1 });
      return;
    }
    this.addCollider({ x0: l.x0 + 0.05, x1: l.x1 - 0.05, z0: l.z0 + 0.05, z1: l.z1 - 0.05 });
    const apt = mainStrip && r < 0.65 || r > 0.93;
    if (apt) this.apartment(cx, cz, rot, w, d, wallCol, acc, front);
    else this.villa(cx, cz, rot, w, d, wallCol, acc, front);
    // yard greenery
    const nP = 2 + Math.floor(rng() * 3);
    for (let i = 0; i < nP; i++) this.palm(cx + rr(-w / 2 + 2, w / 2 - 2), cz + rr(-d / 2 + 2, d / 2 - 2), rr(5, 9));
    if (rng() < 0.7) this.tree(cx + rr(-w / 2 + 3, w / 2 - 3), cz + front * (d / 2 - 4), 1 + rng() * 0.5);
    // driveway tint
    B.add(cx, 0.03, cz + front * (d / 2 - 6), gate, 0.06, 12, 0, 0x8d8a85);
  }
  private windows(ox: number, oz: number, rot: number, lx: number, lz: number, faceDir: number, width: number, floors: number, floorH: number, spacing: number, skipCenter = 0, frameCol = 0xf5f0e6) {
    // windows along a facade at local z=lz, facing +/-z (faceDir)
    const n = Math.max(1, Math.floor(width / spacing));
    for (let f = 0; f < floors; f++) {
      for (let i = 0; i < n; i++) {
        const x = lx - width / 2 + (i + 0.5) * (width / n);
        if (skipCenter && Math.abs(x - lx) < skipCenter && f === 0) continue;
        const y = 1.9 + f * floorH;
        this.boxes.local(ox, oz, rot, x, y, lz + faceDir * 0.02, 1.55, 1.9, 0.12, frameCol);
        const target = rng() < 0.5 ? this.lit : this.wins;
        target.local(ox, oz, rot, x, y, lz + faceDir * 0.09, 1.25, 1.55, 0.08);
      }
    }
  }
  private sideWindows(ox: number, oz: number, rot: number, lx: number, bw: number, floors: number, floorH: number, depth: number, cz: number, frameCol: number) {
    const n = Math.max(1, Math.floor(depth / 3.6));
    const c = Math.cos(rot), sn = Math.sin(rot);
    for (const s of [-1, 1]) for (let f = 0; f < floors; f++) for (let i = 0; i < n; i++) {
      const z = cz - depth / 2 + (i + 0.5) * (depth / n), y = 1.9 + f * floorH;
      const put = (inst: Inst, off: number, sx: number, sy: number, sz: number, col?: number) => {
        const px = lx + s * (bw / 2 + off);
        inst.add(ox + px * c + z * sn, y, oz - px * sn + z * c, sx, sy, sz, rot, col);
      };
      put(this.boxes, 0.02, 0.12, 1.9, 1.55, frameCol);
      put(rng() < 0.45 ? this.lit : this.wins, 0.09, 0.08, 1.55, 1.25);
    }
  }
  private villa(cx: number, cz: number, rot: number, w: number, d: number, col: number, acc: number, front: number) {
    const B = this.boxes;
    const bw = Math.min(w - 4, rr(11, 15)), bd = rr(10, 13);
    const floors = rng() < 0.75 ? 2 : 1, fh = 3.5, bh = floors * fh + 0.2;
    // building positioned with 10m front yard
    const lz = d / 2 - 10 - bd / 2;
    const lx = rr(-1, 1) * (w - bw) / 2 * 0.6;
    const o = [cx, cz] as const;
    B.local(...o, rot, lx, bh / 2, lz, bw, bh, bd, col);
    B.local(...o, rot, lx, bh + 0.35, lz, bw + 0.5, 0.7, bd + 0.5, acc); // cornice
    B.local(...o, rot, lx, 0.3, lz, bw + 0.8, 0.6, bd + 0.8, 0xa59a88); // plinth
    // portico
    const pw = 4.6, pz = lz + bd / 2 + 1.2;
    B.local(...o, rot, lx, 3.6, pz, pw, 0.35, 2.6, acc);
    for (const s of [-1, 1]) B.local(...o, rot, lx + s * (pw / 2 - 0.3), 1.8, pz + 0.9, 0.5, 3.6, 0.5, 0xf2ede2);
    if (floors > 1) { B.local(...o, rot, lx, 3.6 + fh * 0.9, pz, pw + 0.6, 0.15, 2.9, col); for (const s of [-1, 1]) B.local(...o, rot, lx + s * (pw / 2), 5.1, pz + 1.3, 0.1, 1.0, 0.1, acc); B.local(...o, rot, lx, 5.1 + 0.5, pz + 1.3, pw, 0.08, 0.1, acc); }
    B.local(...o, rot, lx, 1.3, lz + bd / 2 + 0.05, 1.8, 2.6, 0.2, 0x4a3524); // door
    this.windows(...o, rot, lx, lz + bd / 2, 1, bw, floors, fh, 3.8, 2.8, 0xf3eee3);
    this.windows(...o, rot, lx, lz - bd / 2, -1, bw, floors, fh, 3.8, 0, 0xf3eee3);
    this.sideWindows(...o, rot, lx, bw, floors, fh, bd, lz, 0xf3eee3);
    // roof clutter
    this.cyls.local(...o, rot, lx - bw / 4, bh + 1.3, lz, 0.75, 1.2, 0.75, 0xf5f5f5);
    this.cyls.local(...o, rot, lx - bw / 4 + 1.8, bh + 1.3, lz, 0.75, 1.2, 0.75, 0xf5f5f5);
    B.local(...o, rot, lx + bw / 4, bh + 1.0, lz + 1, 0.9, 0.7, 0.6, 0xeeeeee);
    B.local(...o, rot, lx + bw / 4 + 1.2, bh + 1.0, lz + 1, 0.9, 0.7, 0.6, 0xeeeeee);
    // annex / carport at the back
    if (rng() < 0.7) {
      B.local(...o, rot, w / 2 - 4, 1.8, -d / 2 + 5, 5, 3.6, 6, col);
      B.local(...o, rot, -w / 2 + 4, 3.0, -d / 2 + 6, 5, 0.2, 7, 0x353a3d);
      for (const [x, z] of [[-1.8, 2.6], [1.8, 2.6], [-1.8, -3.2], [1.8, -3.2]]) B.local(...o, rot, -w / 2 + 4 + x, 1.5, -d / 2 + 6 + z, 0.2, 3, 0.2, 0x353a3d);
    }
    void front;
  }
  private apartment(cx: number, cz: number, rot: number, w: number, d: number, _col: number, acc: number, front: number) {
    const B = this.boxes;
    const floors = 3 + Math.floor(rng() * 3), fh = 3.4, bw = Math.min(w - 3, 20), bd = Math.min(d - 14, 14);
    const lz = d / 2 - 8 - bd / 2, bh = floors * fh + 0.4;
    const o = [cx, cz] as const;
    const cols = [0xdad2c2, 0xcdc6b6, 0xe6ddc9, 0xbfb8aa];
    B.local(...o, rot, 0, bh / 2, lz, bw, bh, bd, pick(cols));
    B.local(...o, rot, 0, bh + 0.4, lz, bw + 0.4, 0.8, bd + 0.4, acc);
    B.local(...o, rot, 0, 1.6, lz + bd / 2 + 0.05, bw - 1, 3.2, 0.12, 0x233038); // shopfront glass band
    this.lit.local(...o, rot, 0, 1.6, lz + bd / 2 + 0.12, bw - 2, 2.6, 0.06);
    for (let f = 1; f < floors; f++) {
      B.local(...o, rot, 0, f * fh + 0.2, lz + bd / 2 + 0.6, bw, 0.22, 1.3, 0xe8e2d4); // balcony slabs
      B.local(...o, rot, 0, f * fh + 0.85, lz + bd / 2 + 1.2, bw, 1.0, 0.08, 0xcfc9bd);
      const nWin = Math.floor(bw / 3.2);
      for (let i = 0; i < nWin; i++) {
        const x = -bw / 2 + (i + 0.5) * (bw / nWin);
        (rng() < 0.5 ? this.lit : this.wins).local(...o, rot, x, f * fh + 1.5, lz + bd / 2 + 0.06, 1.7, 1.9, 0.08);
        if (rng() < 0.4) B.local(...o, rot, x + 0.6, f * fh + 0.7, lz + bd / 2 + 0.9, 0.8, 0.6, 0.5, 0xf2f2f2); // AC
      }
    }
    for (const s of [-1, 1]) for (let f = 0; f < floors; f++) for (let i = 0; i < 3; i++) {
      const y = f * fh + 1.6, z = lz - bd / 2 + (i + 0.5) * (bd / 3);
      const c = Math.cos(rot), sn = Math.sin(rot), x = s * (bw / 2 + 0.05);
      (rng() < 0.5 ? this.lit : this.wins).add(cx + x * c + z * sn, y, cz - x * sn + z * c, 0.08, 1.5, 1.2, rot);
    }
    this.cyls.local(...o, rot, -bw / 3, bh + 1.6, lz, 1.0, 1.6, 1.0, 0xf5f5f5);
    this.cyls.local(...o, rot, bw / 3, bh + 1.6, lz, 1.0, 1.6, 1.0, 0xf5f5f5);
    void front;
  }

  // ------------------------------------------------------------- street lamps
  private buildLamps() {
    const pole = new Inst(new THREE.CylinderGeometry(0.07, 0.1, 1, 8), new THREE.MeshStandardMaterial({ color: 0x59606a, metalness: 0.6, roughness: 0.5 }), 400);
    const add = (x: number, z: number, h: number, dir: number, double: boolean) => {
      pole.add(x, h / 2, z, 1, h, 1);
      const arm = (s: number) => {
        pole.add(x + s * 1.2, h, z, 1, 1, 1, 0, 0x59606a, 0, Math.PI / 2 * 1);
        this.lampHeads.add(x + s * 2.3, h - 0.05, z, 1, 1, 1, 0, 0xcfcfcf);
        this.lamps.push(new V(x + s * 2.3, h - 0.2, z));
      };
      if (double) { arm(-1); arm(1); } else arm(dir);
    };
    for (let z = -700; z <= 700; z += 36) add(0, z, 9.5, 1, true);
    for (let z = -330; z <= 250; z += 40) { add(23, z, 7.5, -1, false); add(-23, z, 7.5, 1, false); }
    pole.done(); this.group.add(pole.mesh);
  }

  // ------------------------------------------------------------- Kukh Al Shay
  private buildKukh() {
    const B = this.boxes, c = KUKH.building;
    const cx = c.x, cz = c.z;
    const wood = canvasTex(256, 256, (cx2, w, h) => {
      noiseCanvas(cx2, w, h, "#8a5d36", 40);
      cx2.strokeStyle = "rgba(30,15,5,.6)"; cx2.lineWidth = 2;
      for (let y = 0; y < h; y += 32) { cx2.beginPath(); cx2.moveTo(0, y); cx2.lineTo(w, y); cx2.stroke(); }
    });
    const woodM = new THREE.MeshStandardMaterial({ map: wood, bumpMap: wood, bumpScale: 2, roughness: 0.8 });
    const add = (x: number, y: number, z: number, sx: number, sy: number, sz: number, m: THREE.Material, ry = 0) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), m); mesh.position.set(x, y, z); mesh.rotation.y = ry; mesh.castShadow = true; mesh.receiveShadow = true; this.group.add(mesh); return mesh;
    };
    const white = new THREE.MeshStandardMaterial({ color: 0xf1e9d8, roughness: 0.9 });
    const roofM = new THREE.MeshStandardMaterial({ color: 0x2f6f5b, roughness: 0.6, metalness: 0.2 });
    // main hut: x 41..57, z -70..-52
    add(cx + 1, 1.7, cz - 8, 14, 3.4, 0.3, white); // back wall
    add(cx + 8, 1.7, cz, 0.3, 3.4, 16, white);
    add(cx - 6.8, 1.7, cz - 7.5, 0.3, 3.4, 2, white);
    add(cx - 6.8, 1.7, cz + 8, 0.3, 3.4, 1, white);
    // counter (west face at x=cx-7) w/ gap at z north end for worker
    add(cx - 6.2, 0.55, cz - 1.5, 0.9, 1.1, 14, woodM);
    add(cx - 6.2, 1.12, cz - 1.5, 1.2, 0.08, 14.2, new THREE.MeshStandardMaterial({ color: 0x24272b, roughness: 0.3, metalness: 0.3 }));
    // sloped roof + canopy over the counter and bay
    const roof = add(cx - 2.5, 3.9, cz, 20, 0.2, 18.5, roofM); roof.rotation.z = 0.05;
    for (const [px, pz] of [[-12, -8], [-12, 8], [-12, 0]]) add(cx + px + 3.4, 1.95, cz + pz, 0.2, 3.9, 0.2, woodM);
    // sign
    const signTex = canvasTex(1024, 256, (g, w, h) => {
      g.fillStyle = "#13322c"; g.fillRect(0, 0, w, h);
      g.strokeStyle = "#f2c14e"; g.lineWidth = 10; g.strokeRect(12, 12, w - 24, h - 24);
      g.fillStyle = "#ffe9a8"; g.textAlign = "center"; g.textBaseline = "middle";
      g.font = "bold 110px Arial"; g.fillText("كوخ الشاي", w / 2, 95);
      g.font = "bold 74px Arial"; g.fillStyle = "#fff"; g.fillText("KUKH AL SHAY", w / 2, 190);
    });
    const signM = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 0.15, roughness: 0.4 });
    this.signMats.push(signM);
    const sign = add(cx - 6.5, 5.1, cz - 1, 0.25, 2.2, 8.8, new THREE.MeshStandardMaterial({ color: 0x13322c, roughness: 0.6 }));
    void sign;
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(8.8, 2.2), signM); plane.position.set(cx - 6.64, 5.1, cz - 1); plane.rotation.y = -Math.PI / 2; this.group.add(plane);
    // interior kit: tea urn, kettles, glasses
    const steel = new THREE.MeshStandardMaterial({ color: 0xd0d3d8, metalness: 1, roughness: 0.25 });
    const urn = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.7, 20), steel); urn.position.set(cx - 6.2, 1.5, cz - 6); urn.castShadow = true; this.group.add(urn);
    for (let i = 0; i < 4; i++) { const k = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.18, 0.24, 14), steel); k.position.set(cx - 6.3, 1.28, cz - 4 + i * 0.6); this.group.add(k); }
    const flame = new THREE.MeshStandardMaterial({ color: 0x1a1a1a, emissive: 0xff7a1a, emissiveIntensity: 0.8 });
    const burner = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.04, 14), flame); burner.position.set(cx - 6.3, 1.18, cz - 3.2); this.group.add(burner);
    // shelves behind
    for (let i = 0; i < 3; i++) add(cx + 6, 1.0 + i * 0.7, cz - 0.5, 0.4, 0.06, 12, woodM);
    // tables & chairs outside north
    const plastic = new THREE.MeshStandardMaterial({ color: 0xc8352b, roughness: 0.5 });
    const tableM = new THREE.MeshStandardMaterial({ color: 0xe8e2d2, roughness: 0.5 });
    const spots: [number, number][] = [[-3, -13], [2, -13], [7, -13], [-2.4, 12.5], [4, 12.5]];
    for (const [tx, tz] of spots) {
      const x = cx + tx, z = cz + tz * 0.9 + (tz > 0 ? 1 : -1);
      add(x, 0.72, z, 1.1, 0.06, 1.1, tableM);
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.7, 8), steel); leg.position.set(x, 0.36, z); this.group.add(leg);
      this.kukh.tables.push(new V(x, 0, z));
      for (const [dx, dz] of [[0.95, 0], [-0.95, 0]]) { add(x + dx, 0.45, z + dz, 0.5, 0.06, 0.5, plastic); add(x + dx + Math.sign(dx) * 0.22, 0.75, z + dz, 0.06, 0.6, 0.5, plastic); }
      this.addCollider({ x0: x - 0.6, x1: x + 0.6, z0: z - 0.6, z1: z + 0.6 });
    }
    // string lights
    const bulb = new THREE.SphereGeometry(0.07, 8, 6);
    const bulbs = new THREE.InstancedMesh(bulb, this.stringMat, 80);
    const m4 = new THREE.Matrix4(); let bi = 0;
    for (let row = 0; row < 3; row++) {
      for (let i = 0; i < 26; i++) {
        const t = i / 25, x = cx - 6.9 + row * 0.0, z = cz - 9 + t * 18.5;
        const sag = Math.sin(((t * 5) % 1) * Math.PI) * 0.35;
        m4.makeTranslation(cx - 6.4 - row * 0.9 + (row === 2 ? -1.5 : 0), 3.7 - sag, z); void x;
        if (bi < 80) bulbs.setMatrixAt(bi++, m4);
      }
    }
    bulbs.count = bi; this.group.add(bulbs);
    // colliders
    this.addCollider({ x0: cx - 6.9, x1: cx + 8.2, z0: cz - 8.2, z1: cz + 8.2 });
    this.kukh.counter.set(cx - 6.2, 1.15, cz - 1.5);
    this.kukh.worker.set(cx - 4.8, 0, cz - 1.5);
    this.kukh.tray.set(cx - 6.0, 1.2, cz + 1.0);
    void B;
    // cafe light
    const l = new THREE.PointLight(0xffc06a, 0, 22, 1.6); l.position.set(cx - 3, 3.2, cz); this.group.add(l);
    (this as unknown as { kukhLight: THREE.PointLight }).kukhLight = l;
    // parked pickup & trash bin & ice cooler, cola fridge
    add(cx - 6.8, 1.0, cz + 6.2, 1.0, 2.0, 0.9, new THREE.MeshStandardMaterial({ color: 0xd22a2a, roughness: 0.3, metalness: 0.4, emissive: 0x330000 }));
  }

  // ------------------------------------------------------------- desert
  private buildDesert() {
    // vegetation: acacia & bushes in the desert, outside track & camp
    for (let i = 0; i < 700; i++) {
      const x = rr(-1200, -130), z = rr(-700, 800);
      if (Math.abs(z - CAMP.z) < 8 && x > -340) continue;
      if (Math.hypot(x - CAMP.x, z - CAMP.z) < 28) continue;
      const y = terrainH(x, z);
      const s = rr(0.6, 1.6);
      if (rng() < 0.35) { // acacia
        this.trunks.add(x, y, z, 0.5 * s, 2.4 * s, 0.5 * s, 0, 0x6b5a45);
        this.leafy.add(x, y + 2.8 * s, z, 2.4 * s, 1.0 * s, 2.4 * s, rng() * 6, new THREE.Color().setHSL(0.2 + rng() * 0.06, 0.35, 0.28));
      } else this.bushes.add(x, y + 0.2 * s, z, s, s, s, rng() * 6, new THREE.Color().setHSL(0.14 + rng() * 0.1, 0.3, 0.28 + rng() * 0.1));
    }
    // rocks
    const rock = new Inst(new THREE.DodecahedronGeometry(1, 0), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, flatShading: true }), 300);
    for (let i = 0; i < 160; i++) { const x = rr(-900, -140), z = rr(-400, 700); if (Math.abs(z - CAMP.z) < 8) continue; const s = rr(0.3, 1.2); rock.add(x, terrainH(x, z) + s * 0.2, z, s * 1.3, s * 0.7, s, rng() * 6, new THREE.Color().setHSL(0.09, 0.2, 0.35 + rng() * 0.15)); }
    rock.done(); this.group.add(rock.mesh);
    // other campers far away (lanterns)
    const camps: [number, number][] = [[-380, 330], [-250, 180]];
    for (const [x, z] of camps) {
      const y = terrainH(x, z);
      const tent = new THREE.Mesh(new THREE.ConeGeometry(2.4, 2.2, 4), new THREE.MeshStandardMaterial({ color: 0xd9c9a3, roughness: 0.95 }));
      tent.position.set(x, y + 1.1, z); tent.rotation.y = 0.8; tent.castShadow = true; this.group.add(tent);
      const lm = new THREE.MeshStandardMaterial({ color: 0x331a00, emissive: 0xffa84a, emissiveIntensity: 0.3 }); this.lanternMats.push(lm);
      const lan = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), lm); lan.position.set(x + 3, y + 0.5, z + 1); this.group.add(lan);
      const fire = new THREE.Mesh(new THREE.ConeGeometry(0.3, 0.8, 7), new THREE.MeshStandardMaterial({ color: 0x220a00, emissive: 0xff6a1a, emissiveIntensity: 2.0, transparent: true, opacity: 0.9 }));
      fire.position.set(x - 2.5, y + 0.4, z + 2); this.group.add(fire);
      const rugM = new THREE.Mesh(new THREE.BoxGeometry(4, 0.03, 3), new THREE.MeshStandardMaterial({ color: 0x8c3a2e, roughness: 1 })); rugM.position.set(x + 1, y + 0.02, z + 1); this.group.add(rugM);
    }
    // camp pad: slightly firmer, paler sand disc
    const pad = new THREE.Mesh(new THREE.CircleGeometry(16, 40).rotateX(-Math.PI / 2).translate(CAMP.x, 0.035, CAMP.z), new THREE.MeshStandardMaterial({ color: 0xe5cfa2, roughness: 1, transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    pad.receiveShadow = true; this.group.add(pad);
  }

  private buildMountains() {
    // Jebel Qara / Dhofar mountains on the northern horizon
    const g = new THREE.PlaneGeometry(6000, 1200, 160, 20);
    const p = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i);
      const t = (y + 600) / 1200;
      const h = (fbm(x * 0.0016, 3.3, 5) * 520 + fbm(x * 0.008, 8, 3) * 60) * smooth(0, 0.7, t) * (0.5 + 0.5 * Math.sin(x * 0.0007 + 1)) + 20 * smooth(0, 1, t);
      p.setY(i, y < -590 ? -40 : y > -400 ? h * (1 - smooth(0.55, 1, t) * 0.0) : h * t);
      p.setZ(i, (1 - t) * -0 + (y < -590 ? 0 : 0));
    }
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0x6d6a66, fog: true, side: THREE.DoubleSide }));
    m.position.set(0, 0, -2300); this.mountains = m;
    this.mountains.material = new THREE.MeshStandardMaterial({ color: 0x8a7a66, roughness: 1, flatShading: true, side: THREE.DoubleSide, fog: true });
    // build ridge differently: simple fan of cones for robust silhouette
    const ridge = new Inst(new THREE.ConeGeometry(1, 1, 7), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, flatShading: true }), 140, false);
    for (let i = 0; i < 90; i++) {
      const x = -2600 + i * 58 + rr(-20, 20), z = -1900 - rr(0, 420), s = rr(150, 340);
      ridge.add(x, 0, z, s * 1.6, s * (0.5 + fbm(x * 0.002, 4) * 0.7), s * 1.2, rng() * 6, new THREE.Color().setHSL(0.09, 0.22, 0.34 + rng() * 0.1));
    }
    ridge.done(); this.group.add(ridge.mesh);
  }

  private buildSigns() {
    const mk = (w: number, h: number, draw: (c: CanvasRenderingContext2D, w: number, h: number) => void) => {
      const t = canvasTex(Math.round(w * 128), Math.round(h * 128), draw);
      const m = new THREE.MeshStandardMaterial({ map: t, roughness: 0.35, emissiveMap: t, emissive: 0xffffff, emissiveIntensity: 0.05 });
      this.signMats.push(m);
      return m;
    };
    // overhead gantries over the dual carriageway
    const steel = new THREE.MeshStandardMaterial({ color: 0x777c84, metalness: 0.7, roughness: 0.4 });
    for (const z of [-120, 180, 500]) {
      for (const x of [-16.5, 16.5]) { const p = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.26, 8.2, 10), steel); p.position.set(x, 4.1, z); p.castShadow = true; this.group.add(p); }
      const beam = new THREE.Mesh(new THREE.BoxGeometry(34, 0.45, 0.6), steel); beam.position.set(0, 8, z); beam.castShadow = true; this.group.add(beam);
      for (const [x, txt, ar] of [[-8.5, "Salalah", "صلالة"], [8.5, "Al Saada", "السعادة"]] as [number, string, string][]) {
        const m = mk(7, 2.6, (c, w, h) => {
          c.fillStyle = "#0c6b38"; c.fillRect(0, 0, w, h); c.strokeStyle = "#fff"; c.lineWidth = 8; c.strokeRect(10, 10, w - 20, h - 20);
          c.fillStyle = "#fff"; c.textAlign = "center"; c.font = "bold 110px Arial"; c.fillText(ar, w / 2, 130); c.font = "bold 90px Arial"; c.fillText(txt, w / 2, 260);
          c.font = "bold 80px Arial"; c.fillText(x < 0 ? "↓" : "↓", w / 2, 340);
        });
        for (const sd of [1, -1]) { const s = new THREE.Mesh(new THREE.PlaneGeometry(7, 2.6), m); s.position.set(x, 6.4, z + sd * 0.32); if (sd < 0) s.rotation.y = Math.PI; this.group.add(s); }
      }
    }
    // Jarbaib sign at turn-off and at camp entrance
    for (const [x, z, rot] of [[-20, CAMP.z - 9, 0], [-150, CAMP.z - 7, 0]] as [number, number, number][]) {
      const m = mk(6, 2.4, (c, w, h) => {
        c.fillStyle = "#6a3b1b"; c.fillRect(0, 0, w, h); c.strokeStyle = "#f2d48a"; c.lineWidth = 8; c.strokeRect(10, 10, w - 20, h - 20);
        c.fillStyle = "#ffe9b0"; c.textAlign = "center"; c.font = "bold 74px Arial"; c.fillText("جربيب السعادة", w / 2, 115); c.font = "bold 66px Arial"; c.fillText("JARBAIB AL SAADA", w / 2, 215); c.font = "50px Arial"; c.fillText("Desert camping  →", w / 2, 280);
      });
      const board = new THREE.Mesh(new THREE.PlaneGeometry(6, 2.4), m); board.position.set(x, 3.2, z); board.rotation.y = rot; this.group.add(board);
      const back = new THREE.Mesh(new THREE.BoxGeometry(6.2, 2.6, 0.12), new THREE.MeshStandardMaterial({ color: 0x3b2a1d })); back.position.set(x, 3.2, z - 0.07); this.group.add(back);
      for (const dx of [-2.6, 2.6]) { const p = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 3.2, 8), steel); p.position.set(x + dx, 1.6, z - 0.1); p.castShadow = true; this.group.add(p); }
    }
  }

  // ------------------------------------------------------------- update (time-of-day dependent emissives)
  update(night: number, t: number) {
    this.litWin.emissiveIntensity = 0.05 + night * 2.4;
    this.lampMat.emissiveIntensity = night * 6;
    this.stringMat.emissiveIntensity = 0.3 + night * 3 + Math.sin(t * 3) * 0.05;
    for (const m of this.signMats) m.emissiveIntensity = 0.04 + night * 1.2;
    for (const m of this.lanternMats) m.emissiveIntensity = 0.3 + night * 3;
    const l = (this as unknown as { kukhLight: THREE.PointLight }).kukhLight;
    if (l) l.intensity = night * 28;
  }
}
