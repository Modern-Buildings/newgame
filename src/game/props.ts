import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { canvasTex, noiseCanvas, terrainH } from "./util";

const V = THREE.Vector3;
const rb = (w: number, h: number, d: number, r = 0.01) => new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2 - 0.001, h / 2 - 0.001, d / 2 - 0.001));
const steel = new THREE.MeshStandardMaterial({ color: 0xcfd2d6, metalness: 1, roughness: 0.25 });
const alu = new THREE.MeshStandardMaterial({ color: 0xa9adb3, metalness: 0.9, roughness: 0.4 });
const black = new THREE.MeshStandardMaterial({ color: 0x151517, roughness: 0.6 });
const brass = new THREE.MeshStandardMaterial({ color: 0xd2a24a, metalness: 1, roughness: 0.28 });
const glassM = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.02, transparent: true, opacity: 0.35, envMapIntensity: 1.5 });
const teaM = new THREE.MeshStandardMaterial({ color: 0xa5601f, roughness: 0.25, emissive: 0x3a1a05, emissiveIntensity: 0.3 });
const mesh = (g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0) => { const o = new THREE.Mesh(g, m); o.position.set(x, y, z); o.castShadow = true; o.receiveShadow = true; return o; };
const put = (g: THREE.Group, o: THREE.Object3D, rx = 0, ry = 0, rz = 0) => { o.rotation.set(rx, ry, rz); g.add(o); return o; };
const fabric = (c: number) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.95 });

export function makeGlassCup(tea = true) {
  const g = new THREE.Group();
  const prof: THREE.Vector2[] = [new THREE.Vector2(0.001, 0), new THREE.Vector2(0.026, 0), new THREE.Vector2(0.032, 0.02), new THREE.Vector2(0.036, 0.07), new THREE.Vector2(0.037, 0.085)];
  g.add(mesh(new THREE.LatheGeometry(prof, 16), glassM));
  if (tea) g.add(mesh(new THREE.CylinderGeometry(0.034, 0.028, 0.065, 14), teaM, 0, 0.04, 0));
  return g;
}
export function makeTray(n: number) {
  const g = new THREE.Group();
  g.add(mesh(new THREE.CylinderGeometry(0.22, 0.2, 0.025, 28), steel, 0, 0, 0));
  const rim = mesh(new THREE.TorusGeometry(0.22, 0.01, 6, 28), steel, 0, 0.012, 0); rim.rotation.x = Math.PI / 2; g.add(rim);
  const pos = n === 1 ? [[0, 0]] : [[-0.07, 0], [0.07, 0]];
  for (const [x, z] of pos) { const c = makeGlassCup(); c.position.set(x, 0.013, z); g.add(c); }
  g.add(mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.015, 12), new THREE.MeshStandardMaterial({ color: 0xf2f2ee, roughness: 0.5 }), 0.0, 0.02, 0.13)); // sugar saucer
  return g;
}

function rugTexture() {
  return canvasTex(512, 340, (c, w, h) => {
    c.fillStyle = "#7d1f1d"; c.fillRect(0, 0, w, h);
    c.strokeStyle = "#e8d3a0"; c.lineWidth = 10; c.strokeRect(14, 14, w - 28, h - 28);
    c.strokeStyle = "#1f2f4a"; c.lineWidth = 16; c.strokeRect(36, 36, w - 72, h - 72);
    c.fillStyle = "#1f2f4a";
    c.save(); c.translate(w / 2, h / 2);
    for (let i = 0; i < 3; i++) { c.fillStyle = ["#c9973a", "#e8d3a0", "#1f2f4a"][i]; c.rotate(Math.PI / 4); c.fillRect(-(110 - i * 28), -(110 - i * 28), (110 - i * 28) * 2, (110 - i * 28) * 2); c.rotate(-Math.PI / 4); }
    c.restore();
    for (let i = 0; i < 20; i++) { c.fillStyle = i % 2 ? "#c9973a" : "#e8d3a0"; c.fillRect(60 + i * 20, 52, 10, 10); c.fillRect(60 + i * 20, h - 62, 10, 10); }
    c.globalAlpha = 0.25; for (let i = 0; i < 1500; i++) { c.fillStyle = Math.random() > 0.5 ? "#000" : "#fff"; c.fillRect(Math.random() * w, Math.random() * h, 2, 1); } c.globalAlpha = 1;
  });
}
const rugTex = rugTexture();

export interface CampItem {
  id: string; label: string;
  carry: () => THREE.Group; placed: () => THREE.Group;
  slot: { x: number; y: number; z: number; rot: number };
  hold: "two" | "one";
  trunk: { x: number; y: number; z: number; rot: number };
}

function chair(): THREE.Group {
  const g = new THREE.Group();
  const f = fabric(0x1f4f6b), f2 = fabric(0x15384d);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const l = mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.5, 8), alu, sx * 0.26, 0.25, sz * 0.22); l.rotation.z = sx * 0.12; g.add(l);
  }
  g.add(mesh(rb(0.54, 0.04, 0.48, 0.02), f, 0, 0.44, 0));
  const back = mesh(rb(0.54, 0.46, 0.04, 0.02), f, 0, 0.7, -0.24); back.rotation.x = -0.16; g.add(back);
  for (const sx of [-1, 1]) {
    g.add(mesh(rb(0.05, 0.03, 0.4, 0.01), black, sx * 0.29, 0.62, 0.02));
    g.add(mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.2, 8), alu, sx * 0.29, 0.52, 0.2));
  }
  g.add(mesh(new THREE.CylinderGeometry(0.04, 0.032, 0.09, 12), f2, 0.34, 0.6, 0.12));
  return g;
}
function chairFolded(): THREE.Group {
  const g = new THREE.Group();
  const bag = mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.85, 14), fabric(0x20262c)); bag.rotation.z = Math.PI / 2; g.add(bag);
  g.add(mesh(new THREE.SphereGeometry(0.075, 12, 8), fabric(0x20262c), 0.425, 0, 0)); g.add(mesh(new THREE.SphereGeometry(0.075, 12, 8), fabric(0x20262c), -0.425, 0, 0));
  const strap = mesh(new THREE.TorusGeometry(0.078, 0.008, 6, 14), fabric(0x1f4f6b), 0, 0, 0); strap.rotation.y = Math.PI / 2; g.add(strap);
  return g;
}
function table(): THREE.Group {
  const g = new THREE.Group();
  g.add(mesh(rb(1.0, 0.035, 0.62, 0.015), new THREE.MeshStandardMaterial({ color: 0xd9bf94, roughness: 0.6 }), 0, 0.62, 0));
  g.add(mesh(rb(1.04, 0.03, 0.66, 0.012), alu, 0, 0.598, 0));
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) { const l = mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.6, 8), alu, sx * 0.44, 0.3, sz * 0.26); l.rotation.z = -sx * 0.06; g.add(l); }
  return g;
}
function tableFolded(): THREE.Group {
  const g = new THREE.Group();
  g.add(mesh(rb(0.95, 0.07, 0.6, 0.02), alu, 0, 0, 0));
  g.add(mesh(rb(0.96, 0.025, 0.4, 0.01), new THREE.MeshStandardMaterial({ color: 0xd9bf94 }), 0, 0.045, 0));
  return g;
}
function stove(): THREE.Group {
  const g = new THREE.Group();
  g.add(mesh(rb(0.36, 0.11, 0.28, 0.025), new THREE.MeshStandardMaterial({ color: 0x2f6fb0, metalness: 0.5, roughness: 0.4 }), 0, 0.055, 0));
  g.add(mesh(new THREE.CylinderGeometry(0.075, 0.09, 0.02, 20), black, 0.03, 0.12, 0));
  const flame = mesh(new THREE.TorusGeometry(0.045, 0.01, 6, 16), new THREE.MeshStandardMaterial({ color: 0x1e4aff, emissive: 0x3a8cff, emissiveIntensity: 0.0, transparent: true, opacity: 0.9 }), 0.03, 0.135, 0);
  flame.rotation.x = Math.PI / 2; flame.name = "flame"; g.add(flame);
  put(g, mesh(new THREE.CylinderGeometry(0.052, 0.052, 0.2, 14), new THREE.MeshStandardMaterial({ color: 0xd8a02a, roughness: 0.4, metalness: 0.5 }), -0.1, 0.05, 0.18), 0, 0, Math.PI / 2);
  g.add(mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.03, 10), black, -0.15, 0.06, 0.0));
  return g;
}
function kettle(): THREE.Group {
  const g = new THREE.Group();
  const prof = [[0.001, 0], [0.095, 0], [0.105, 0.02], [0.11, 0.09], [0.1, 0.17], [0.07, 0.2], [0.045, 0.215], [0.001, 0.222]].map(([x, y]) => new THREE.Vector2(x, y));
  g.add(mesh(new THREE.LatheGeometry(prof, 20), steel));
  g.add(mesh(new THREE.SphereGeometry(0.018, 8, 8), black, 0, 0.23, 0));
  const sp = mesh(new THREE.CylinderGeometry(0.012, 0.025, 0.16, 8), steel, 0.14, 0.15, 0); sp.rotation.z = -0.9; g.add(sp);
  const h = mesh(new THREE.TorusGeometry(0.09, 0.01, 6, 16, Math.PI), black, 0, 0.17, 0); h.rotation.y = Math.PI / 2; g.add(h);
  const hh = mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.12, 6), black, -0.1, 0.2, 0); hh.rotation.z = Math.PI / 2 - 0.3; g.add(hh);
  return g;
}
function dallah(): THREE.Group {
  const g = new THREE.Group();
  const prof = [[0.001, 0], [0.07, 0], [0.08, 0.02], [0.07, 0.08], [0.045, 0.14], [0.035, 0.18], [0.04, 0.21], [0.03, 0.24], [0.001, 0.25]].map(([x, y]) => new THREE.Vector2(x, y));
  g.add(mesh(new THREE.LatheGeometry(prof, 20), brass));
  const sp = mesh(new THREE.CylinderGeometry(0.008, 0.028, 0.22, 8), brass, 0.12, 0.17, 0); sp.rotation.z = -0.95; g.add(sp);
  const bird = mesh(new THREE.ConeGeometry(0.012, 0.06, 6), brass, 0.205, 0.255, 0); bird.rotation.z = -1.2; g.add(bird);
  const h = mesh(new THREE.TorusGeometry(0.07, 0.009, 6, 14, Math.PI * 1.1), brass, -0.1, 0.14, 0); h.rotation.set(0, 0, 0.9); g.add(h);
  g.add(mesh(new THREE.SphereGeometry(0.014, 8, 8), brass, 0, 0.26, 0));
  return g;
}
function teaSupplies(): THREE.Group {
  const g = new THREE.Group();
  g.add(mesh(new THREE.CylinderGeometry(0.19, 0.17, 0.02, 24), steel, 0, 0.01, 0));
  for (let i = 0; i < 4; i++) { const c = makeGlassCup(false); c.position.set(Math.cos(i * 1.57 + 0.5) * 0.1, 0.02, Math.sin(i * 1.57 + 0.5) * 0.1); g.add(c); }
  g.add(mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.1, 14), new THREE.MeshStandardMaterial({ color: 0xaa1d1d, metalness: 0.5, roughness: 0.4 }), 0.0, 0.07, 0.0)); // tea tin
  g.add(mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.09, 14), new THREE.MeshStandardMaterial({ color: 0xf2f2f0, roughness: 0.5 }), 0.07, 0.065, -0.07)); // sugar jar
  g.add(mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.12, 12), new THREE.MeshStandardMaterial({ color: 0x2b6dc4, roughness: 0.4, metalness: 0.4 }), -0.08, 0.08, -0.07)); // milk can
  return g;
}
function dates(): THREE.Group {
  const g = new THREE.Group();
  g.add(mesh(new THREE.CylinderGeometry(0.15, 0.12, 0.03, 22), new THREE.MeshStandardMaterial({ color: 0xeee6d6, roughness: 0.3 }), 0, 0.015, 0));
  const dm = new THREE.MeshStandardMaterial({ color: 0x3a1f0f, roughness: 0.4 });
  for (let i = 0; i < 16; i++) { const d = mesh(new THREE.CapsuleGeometry(0.014, 0.025, 4, 8), dm, Math.cos(i * 2.4) * (0.02 + (i % 5) * 0.02), 0.045 + Math.floor(i / 7) * 0.02, Math.sin(i * 2.4) * (0.02 + (i % 5) * 0.02)); d.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3); g.add(d); }
  g.add(mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.05, 14), new THREE.MeshStandardMaterial({ color: 0x8a3b12, roughness: 0.35 }), 0.06, 0.05, -0.1)); // halwa
  return g;
}
function cooler(): THREE.Group {
  const g = new THREE.Group();
  g.add(mesh(rb(0.62, 0.34, 0.38, 0.03), new THREE.MeshStandardMaterial({ color: 0xc92b2b, roughness: 0.45 }), 0, 0.17, 0));
  g.add(mesh(rb(0.64, 0.07, 0.4, 0.03), new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.45 }), 0, 0.37, 0));
  g.add(mesh(rb(0.18, 0.03, 0.03, 0.01), black, 0, 0.42, 0.14));
  return g;
}
function lantern(): THREE.Group {
  const g = new THREE.Group();
  g.add(mesh(new THREE.CylinderGeometry(0.07, 0.08, 0.03, 14), black, 0, 0.015, 0));
  const glow = mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.2, 14), new THREE.MeshStandardMaterial({ color: 0xffe2a8, emissive: 0xffa84a, emissiveIntensity: 0.4, transparent: true, opacity: 0.92 }), 0, 0.13, 0);
  glow.name = "lanternGlow"; g.add(glow);
  g.add(mesh(new THREE.CylinderGeometry(0.075, 0.06, 0.04, 14), black, 0, 0.25, 0));
  const h = mesh(new THREE.TorusGeometry(0.055, 0.006, 6, 14, Math.PI), black, 0, 0.27, 0); g.add(h);
  const pl = new THREE.PointLight(0xffb060, 0, 14, 1.8); pl.position.y = 0.15; pl.name = "lanternLight"; g.add(pl);
  return g;
}
function rugFlat(): THREE.Group {
  const g = new THREE.Group();
  const m = mesh(rb(5.0, 0.03, 3.3, 0.012), new THREE.MeshStandardMaterial({ map: rugTex, roughness: 1, bumpMap: rugTex, bumpScale: 1.5 }));
  m.position.y = 0.016; m.castShadow = false; g.add(m);
  return g;
}
function rugRolled(): THREE.Group {
  const g = new THREE.Group();
  const m = mesh(new THREE.CylinderGeometry(0.12, 0.12, 1.4, 16), new THREE.MeshStandardMaterial({ map: rugTex, roughness: 1 })); m.rotation.z = Math.PI / 2; g.add(m);
  for (const s of [-1, 1]) put(g, mesh(new THREE.TorusGeometry(0.075, 0.012, 6, 14), new THREE.MeshStandardMaterial({ color: 0xe2d4b1 }), s * 0.01 + s * 0.7, 0, 0), 0, Math.PI / 2, 0);
  return g;
}

export const CAMP_ITEMS: CampItem[] = [
  { id: "rug", label: "سجادة الصلاة والرحلات", carry: rugRolled, placed: rugFlat, slot: { x: 0, y: 0.0, z: 0, rot: 0 }, hold: "two", trunk: { x: 0, y: 0.13, z: 0.0, rot: 1.57 } },
  { id: "table", label: "طاولة قابلة للطي", carry: tableFolded, placed: table, slot: { x: 0, y: 0.0, z: -0.1, rot: 0 }, hold: "two", trunk: { x: 0, y: 0.2, z: 0.15, rot: 0 } },
  { id: "chair1", label: "كرسي المخيم (كرسيك)", carry: chairFolded, placed: chair, slot: { x: 1.55, y: 0.0, z: -0.1, rot: -Math.PI / 2 }, hold: "two", trunk: { x: 0.0, y: 0.34, z: -0.25, rot: 0 } },
  { id: "chair2", label: "كرسي المخيم (كرسي صديقك)", carry: chairFolded, placed: chair, slot: { x: -1.55, y: 0.0, z: -0.1, rot: Math.PI / 2 }, hold: "two", trunk: { x: 0.0, y: 0.34, z: 0.0, rot: 0 } },
  { id: "stove", label: "موقد الغاز", carry: stove, placed: stove, slot: { x: -0.22, y: 0.64, z: -0.2, rot: 0.2 }, hold: "two", trunk: { x: -0.4, y: 0.06, z: -0.28, rot: 0 } },
  { id: "kettle", label: "غلاية شاي الكرك", carry: kettle, placed: kettle, slot: { x: -0.2, y: 0.77, z: -0.2, rot: 0 }, hold: "one", trunk: { x: 0.35, y: 0.0, z: 0.28, rot: 0 } },
  { id: "dallah", label: "دلّة القهوة", carry: dallah, placed: dallah, slot: { x: 0.3, y: 0.64, z: 0.05, rot: 0.6 }, hold: "one", trunk: { x: 0.45, y: 0.0, z: -0.2, rot: 0 } },
  { id: "tea", label: "مستلزمات الشاي والقهوة", carry: teaSupplies, placed: teaSupplies, slot: { x: 0.2, y: 0.64, z: -0.3, rot: 0 }, hold: "one", trunk: { x: -0.45, y: 0.0, z: 0.28, rot: 0 } },
  { id: "dates", label: "تمر وحلوى", carry: dates, placed: dates, slot: { x: -0.05, y: 0.64, z: 0.1, rot: 0 }, hold: "one", trunk: { x: 0.0, y: 0.0, z: 0.3, rot: 0 } },
  { id: "cooler", label: "صندوق التبريد", carry: cooler, placed: cooler, slot: { x: -0.95, y: 0.0, z: -1.3, rot: 0 }, hold: "two", trunk: { x: -0.35, y: 0.0, z: 0.0, rot: 0 } },
  { id: "lantern", label: "فانوس المخيم", carry: lantern, placed: lantern, slot: { x: 1.05, y: 0.0, z: -1.25, rot: 0 }, hold: "one", trunk: { x: 0.4, y: 0.0, z: 0.0, rot: 0 } },
];

// ------------------------------------------------------------- food
export const MENU = [
  { id: "mandi", name: "مندي دجاج", price: 3.2, emoji: "🍗" },
  { id: "shawarma", name: "لفائف شاورما", price: 1.6, emoji: "🌯" },
  { id: "fries", name: "بطاطس مع صلصات", price: 0.9, emoji: "🍟" },
  { id: "juice", name: "ليمون بالنعناع", price: 0.8, emoji: "🥤" },
  { id: "karak", name: "ترمس كرك", price: 1.0, emoji: "☕" },
  { id: "samosa", name: "علبة سمبوسة", price: 1.2, emoji: "🥟" },
];
export function makeFood(id: string): THREE.Group {
  const g = new THREE.Group();
  const foil = new THREE.MeshStandardMaterial({ color: 0xd9dadc, metalness: 0.9, roughness: 0.35 });
  if (id === "mandi") {
    g.add(mesh(new THREE.CylinderGeometry(0.17, 0.14, 0.05, 24), foil, 0, 0.025, 0));
    const rice = mesh(new THREE.SphereGeometry(0.15, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xe7c875, roughness: 0.9 }), 0, 0.045, 0); rice.scale.set(1, 0.45, 1); g.add(rice);
    for (let i = 0; i < 3; i++) put(g, mesh(new THREE.CapsuleGeometry(0.03, 0.09, 4, 8), new THREE.MeshStandardMaterial({ color: 0x8a4a1c, roughness: 0.6 }), -0.05 + i * 0.05, 0.11, (i - 1) * 0.04), 1.2, 0.3 * i, 1.0);
  } else if (id === "shawarma") {
    for (let i = 0; i < 2; i++) { const w = mesh(new THREE.CylinderGeometry(0.03, 0.045, 0.2, 12), new THREE.MeshStandardMaterial({ color: 0xe9d3a1, roughness: 0.85 }), 0, 0.04, i * 0.09 - 0.05); w.rotation.z = Math.PI / 2 - 0.2; g.add(w); const p = mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.2, 10, 1, true), new THREE.MeshStandardMaterial({ color: 0xf2f2f2, side: THREE.DoubleSide }), 0, 0.045, i * 0.09 - 0.05); p.rotation.z = Math.PI / 2 - 0.2; g.add(p); }
  } else if (id === "fries") {
    g.add(mesh(rb(0.13, 0.12, 0.05, 0.01), new THREE.MeshStandardMaterial({ color: 0xd22a2a, roughness: 0.6 }), 0, 0.06, 0));
    for (let i = 0; i < 14; i++) { const f = mesh(new THREE.BoxGeometry(0.012, 0.09, 0.012), new THREE.MeshStandardMaterial({ color: 0xf0c254, roughness: 0.6 }), (i - 7) * 0.008, 0.13, (i % 3 - 1) * 0.008); f.rotation.z = (i - 7) * 0.05; g.add(f); }
  } else if (id === "juice") {
    g.add(mesh(new THREE.CylinderGeometry(0.04, 0.032, 0.15, 14), new THREE.MeshPhysicalMaterial({ color: 0xb9e07a, transparent: true, opacity: 0.8, roughness: 0.1 }), 0, 0.075, 0));
    g.add(mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.012, 14), black, 0, 0.155, 0));
    const st = mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.12, 6), new THREE.MeshStandardMaterial({ color: 0xffffff }), 0.01, 0.2, 0); st.rotation.z = 0.2; g.add(st);
  } else if (id === "karak") {
    g.add(mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.28, 16), new THREE.MeshStandardMaterial({ color: 0x1d4a3a, metalness: 0.6, roughness: 0.3 }), 0, 0.14, 0));
    g.add(mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.04, 16), black, 0, 0.3, 0));
  } else {
    for (let i = 0; i < 4; i++) put(g, mesh(new THREE.ConeGeometry(0.05, 0.03, 3), new THREE.MeshStandardMaterial({ color: 0xc58a3a, roughness: 0.8 }), (i % 2) * 0.07 - 0.03, 0.03 + Math.floor(i / 2) * 0.03, (i > 1 ? 0.05 : -0.05)), Math.PI / 2, 0, i);
    g.add(mesh(rb(0.2, 0.05, 0.16, 0.01), new THREE.MeshStandardMaterial({ color: 0xe8e2d2 }), 0, 0.0, 0));
  }
  return g;
}
export function makeBag(): THREE.Group {
  const g = new THREE.Group();
  g.add(mesh(rb(0.3, 0.34, 0.18, 0.02), new THREE.MeshStandardMaterial({ color: 0xff5a1f, roughness: 0.7 }), 0, 0.17, 0));
  g.add(mesh(new THREE.TorusGeometry(0.07, 0.008, 6, 12, Math.PI), black, 0, 0.34, 0));
  g.add(mesh(new THREE.PlaneGeometry(0.2, 0.1), new THREE.MeshStandardMaterial({ map: canvasTex(128, 64, (c, w, h) => { c.fillStyle = "#fff"; c.fillRect(0, 0, w, h); c.fillStyle = "#ff5a1f"; c.font = "bold 28px Arial"; c.textAlign = "center"; c.fillText("DHOFAR", w / 2, 30); c.fillText("EATS", w / 2, 58); }) }), 0, 0.2, 0.092));
  return g;
}

// ------------------------------------------------------------- steam
export class Steam {
  pts: THREE.Points;
  private pos: Float32Array; private life: Float32Array; n: number;
  active = false;
  constructor(parent: THREE.Object3D, n = 24, public spread = 0.05, public rise = 0.35) {
    this.n = n;
    this.pos = new Float32Array(n * 3); this.life = new Float32Array(n);
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(this.pos, 3));
    const tex = canvasTex(64, 64, (c, w, h) => { const gr = c.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2); gr.addColorStop(0, "rgba(255,255,255,.7)"); gr.addColorStop(1, "rgba(255,255,255,0)"); c.fillStyle = gr; c.fillRect(0, 0, w, h); });
    this.pts = new THREE.Points(g, new THREE.PointsMaterial({ map: tex, size: 0.12, transparent: true, depthWrite: false, opacity: 0.35, sizeAttenuation: true }));
    this.pts.frustumCulled = false; this.pts.visible = false;
    for (let i = 0; i < n; i++) this.life[i] = Math.random();
    parent.add(this.pts);
  }
  update(dt: number) {
    this.pts.visible = this.active;
    if (!this.active) return;
    for (let i = 0; i < this.n; i++) {
      this.life[i] += dt * 0.7;
      if (this.life[i] > 1) { this.life[i] = 0; this.pos[i * 3] = (Math.random() - 0.5) * this.spread; this.pos[i * 3 + 1] = 0; this.pos[i * 3 + 2] = (Math.random() - 0.5) * this.spread; }
      this.pos[i * 3 + 1] += dt * this.rise;
      this.pos[i * 3] += Math.sin(this.life[i] * 8 + i) * dt * 0.03 + dt * 0.04;
    }
    this.pts.geometry.attributes.position.needsUpdate = true;
  }
}

// ------------------------------------------------------------- birds with feather cards
export class Flock {
  group = new THREE.Group();
  birds: { g: THREE.Group; wingL: THREE.Group; wingR: THREE.Group; r: number; ang: number; speed: number; h: number; ph: number; cx: number; cz: number }[] = [];
  constructor(count: number, cx: number, cz: number) {
    const feather = new THREE.MeshStandardMaterial({ color: 0xcfc6b6, roughness: 0.9, side: THREE.DoubleSide });
    const dark = new THREE.MeshStandardMaterial({ color: 0x4a4540, roughness: 0.9, side: THREE.DoubleSide });
    const fg = new THREE.PlaneGeometry(0.06, 0.28, 1, 1); fg.translate(0, -0.14, 0); fg.rotateZ(Math.PI / 2); // feather points along +x
    for (let i = 0; i < count; i++) {
      const g = new THREE.Group();
      const body = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), i % 3 ? feather : dark); body.scale.set(1.9, 0.9, 1); g.add(body);
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), dark); head.position.set(0.19, 0.03, 0); g.add(head);
      const beak = new THREE.Mesh(new THREE.ConeGeometry(0.014, 0.05, 5), new THREE.MeshStandardMaterial({ color: 0xd69a2a })); beak.rotation.z = -Math.PI / 2; beak.position.set(0.25, 0.03, 0); g.add(beak);
      const tail = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.12), dark); tail.rotation.x = -Math.PI / 2; tail.position.set(-0.27, 0, 0); g.add(tail);
      const mkWing = (side: number) => {
        const w = new THREE.Group(); w.position.set(0, 0.03, side * 0.06);
        for (let k = 0; k < 7; k++) { // primary feather cards
          const f = new THREE.Mesh(fg, k > 3 ? dark : feather);
          f.scale.set(1 + k * 0.12, 1 + k * 0.1, 1);
          f.rotation.set(Math.PI / 2 * side * 0, 0, 0);
          f.rotation.y = side * (Math.PI / 2 - 0.12);
          f.position.set(-0.07 + k * 0.03, 0, side * (0.04 + k * 0.045));
          f.rotation.z = -0.2 + k * 0.07;
          f.scale.x = 1;
          w.add(f);
        }
        const arm = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.015, 0.34), feather); arm.position.z = side * 0.19; w.add(arm);
        g.add(w); return w;
      };
      const wingL = mkWing(1), wingR = mkWing(-1);
      this.group.add(g);
      this.birds.push({ g, wingL, wingR, r: 20 + Math.random() * 60, ang: Math.random() * 6.28, speed: 0.3 + Math.random() * 0.25, h: 12 + Math.random() * 22, ph: Math.random() * 6, cx, cz });
    }
  }
  update(t: number, dt: number) {
    for (const b of this.birds) {
      b.ang += b.speed * dt * (30 / b.r) * 1.2;
      const x = b.cx + Math.cos(b.ang) * b.r, z = b.cz + Math.sin(b.ang) * b.r;
      const y = terrainH(x, z) + b.h + Math.sin(t * 0.4 + b.ph) * 2;
      b.g.position.set(x, y, z);
      b.g.rotation.y = -b.ang - Math.PI;
      b.g.rotation.z = 0.25;
      const flap = Math.sin(t * 9 + b.ph) * 0.8 * (Math.sin(t * 0.7 + b.ph) > -0.4 ? 1 : 0.1);
      b.wingL.rotation.x = flap; b.wingR.rotation.x = -flap;
    }
  }
}

export function makeDust(n: number) {
  const pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { pos[i * 3] = (Math.random() - 0.5) * 60; pos[i * 3 + 1] = Math.random() * 14; pos[i * 3 + 2] = (Math.random() - 0.5) * 60; }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  const tex = canvasTex(32, 32, (c, w, h) => { const gr = c.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2); gr.addColorStop(0, "rgba(255,230,190,.9)"); gr.addColorStop(1, "rgba(255,230,190,0)"); c.fillStyle = gr; c.fillRect(0, 0, w, h); });
  const p = new THREE.Points(g, new THREE.PointsMaterial({ map: tex, size: 0.09, transparent: true, depthWrite: false, opacity: 0.5, blending: THREE.AdditiveBlending, color: 0xffd9a0 }));
  p.frustumCulled = false;
  return p;
}

export { noiseCanvas, V };
