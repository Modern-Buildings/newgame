import * as THREE from "three";
import type { Game, CutCam } from "./Game";
import { Human } from "./human";
import { Vehicle, Motorbike } from "./vehicle";
import { CAMP_ITEMS, CampItem, MENU, Steam, makeBag, makeFood, makeGlassCup, makeTray } from "./props";
import { CAMP, KUKH, angDiff, clamp, lerp, terrainH } from "./util";

const V = THREE.Vector3;
const UP = new V(0, 1, 0);

class PathDriver {
  curve: THREE.CatmullRomCurve3; len: number; s = 0; v = 0; done = false;
  pos = new V(); tan = new V();
  constructor(pts: [number, number][], public vmax: number, public accel = 3.5) {
    this.curve = new THREE.CatmullRomCurve3(pts.map(([x, z]) => new V(x, 0, z)), false, "centripetal");
    this.len = this.curve.getLength();
    this.sample();
  }
  sample() { const t = clamp(this.s / this.len, 0, 1); this.curve.getPointAt(t, this.pos); this.curve.getTangentAt(t, this.tan); }
  step(dt: number) {
    const rem = this.len - this.s;
    const slow = this.s > this.len - 120 ? Math.min(this.vmax, 9) : this.vmax;
    const vt = Math.min(slow, Math.sqrt(2 * 3.2 * Math.max(rem, 0)));
    this.v += clamp(vt - this.v, -7 * dt, this.accel * dt);
    if (rem < 0.35) { this.v = 0; this.done = true; }
    this.s = Math.min(this.len, this.s + this.v * dt);
    this.sample();
  }
}

type WorkerState = "idle" | "toWindow" | "serve" | "return";

export class Story {
  phase = 0; objective = ""; sub = "";
  carrying: CampItem | null = null;
  itemsPlaced = 0; itemsTotal = CAMP_ITEMS.length;
  menuOpen = false; orderStatus = "";
  private g: Game;
  private marker = new THREE.Group();
  private markerBeam: THREE.Mesh; private markerRing: THREE.Mesh;
  // kukh
  private worker: Human; private patrons: Human[] = [];
  private wState: WorkerState = "idle"; private wPath: THREE.Vector3[] = []; private tray: THREE.Group | null = null;
  private signalN = 0; private signalT = -1; private cupObj: THREE.Group | null = null; private sipT = -1; private cupsN = 0; private extraCup: THREE.Object3D | null = null;
  private cutT = 0;
  // camp
  private campGroup = new THREE.Group();
  private trunkModels: THREE.Group[] = [];
  private nextItem = 0;
  private carryObj: THREE.Group | null = null;
  private ghost: THREE.Group | null = null;
  private placedObjs: Record<string, THREE.Group> = {};
  private flights: { obj: THREE.Group; from: THREE.Vector3; to: THREE.Vector3; t: number; item: CampItem }[] = [];
  private steam: Steam | null = null; private flameMat: THREE.MeshStandardMaterial | null = null; private brewT = -1;
  private lanternGlow: THREE.MeshStandardMaterial | null = null; private lanternLight: THREE.PointLight | null = null;
  private ghostMat = new THREE.MeshBasicMaterial({ color: 0x6fe3ff, transparent: true, opacity: 0.35, depthWrite: false });
  // friend
  private friend: Human; private friendCar: Vehicle | null = null; private fDrive: PathDriver | null = null; private fState = "none"; private fSeatT = 0; private fSipT = 5; private fSip = -1; private fCup: THREE.Group;
  // player seated
  private seatBlend = 0; private seatTarget = 0; private pSip = -1; private pCup: THREE.Group;
  // delivery
  private rider: Human; private bike: Motorbike; private bDrive: PathDriver | null = null; private dState = "none"; private dT = 0; private orderIds: string[] = []; private bag: THREE.Group | null = null; private bikeSolid: Vehicle | null = null;

  constructor(g: Game) {
    this.g = g;
    // marker
    this.markerBeam = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 80, 20, 1, true), new THREE.MeshBasicMaterial({ color: 0xffc94a, transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false }));
    this.markerBeam.position.y = 40;
    this.markerRing = new THREE.Mesh(new THREE.RingGeometry(2.2, 2.7, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffc94a, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    this.markerRing.position.y = 0.15;
    this.marker.add(this.markerBeam, this.markerRing);
    this.marker.visible = false;
    g.scene.add(this.marker, this.campGroup);

    // Kukh staff and patrons
    const k = g.world.kukh;
    this.worker = new Human({ skin: 0xa9754f, shirt: 0x1f6e57, pants: 0x232a33, apron: 0xf0ede4, hat: "cap", hatColor: 0x1f6e57, shoes: 0x222222 });
    this.worker.root.position.copy(k.worker); this.worker.root.rotation.y = -Math.PI / 2;
    g.scene.add(this.worker.root);
    const pat = [
      { skin: 0xc29a78, robe: 0xe9e2d0, hat: "masar" as const, beard: true, x: 0, side: 1 },
      { skin: 0xb3855e, robe: 0xf3f1ea, hat: "kumma" as const, beard: false, x: 1, side: -1 },
      { skin: 0xc29a78, robe: 0xd8cfb8, hat: "kumma" as const, beard: true, x: 2, side: 1 },
    ];
    for (const p of pat) {
      const h = new Human({ skin: p.skin, robe: p.robe, hat: p.hat, beard: p.beard, hatColor: p.hat === "kumma" ? 0xf2efe6 : undefined });
      g.scene.add(h.root);
      this.patrons.push(h);
      (h as unknown as { _t: number })._t = p.x;
      (h as unknown as { _s: number })._s = p.side;
    }
    // friend
    this.friend = new Human({ skin: 0xb98a63, robe: 0xcfc6b0, hat: "masar", beard: true, shoes: 0x3a2a1e });
    this.friend.root.visible = false; g.scene.add(this.friend.root);
    this.fCup = makeGlassCup(); this.friend.arms[1].hand.add(this.fCup); this.fCup.position.set(0, -0.07, 0.04); this.fCup.visible = false;
    this.pCup = makeGlassCup(); this.pCup.visible = false;
    g.player.arms[1].hand.add(this.pCup); this.pCup.position.set(0, -0.07, 0.04);
    // rider
    this.rider = new Human({ skin: 0x9a6a45, shirt: 0x222831, pants: 0x1c2026, hat: "helmet", hatColor: 0xff5a1f, vest: 0xff5a1f, shoes: 0x111111 });
    this.rider.root.visible = false; g.scene.add(this.rider.root);
    this.bike = new Motorbike(); this.bike.root.visible = false; g.scene.add(this.bike.root);
    // camp trunk cargo
    CAMP_ITEMS.forEach((it) => {
      const m = it.carry();
      m.position.set(it.trunk.x, it.trunk.y, it.trunk.z);
      m.rotation.y = it.id === "rug" ? 0 : it.trunk.rot;
      m.traverse((o) => { o.castShadow = true; });
      g.hero.trunkItems.add(m);
      this.trunkModels.push(m);
    });
  }

  // ------------------------------------------------------------------ flow
  begin() {
    this.setObjective("اركب سيارتك نيسان صني الفضية", "اذهب إلى باب السائق واضغط E");
    this.g.toast("", "السعادة، صلالة. الساعة 3:45 عصراً. ضوء العصر مثالي لكوب كرك ولرحلة إلى الصحراء.", 6500);
    this.g.sfx.ding();
  }
  setObjective(o: string, s = "") { this.objective = o; this.sub = s; }
  waypoint(): THREE.Vector3 | null {
    if (this.phase === 1) return KUKH.bay;
    if (this.phase === 5) return new V(CAMP.x + 12, 0, CAMP.z + 4);
    if (this.phase === 6) return CAMP;
    return null;
  }
  extraSolids(): Vehicle[] { const a: Vehicle[] = []; if (this.friendCar) a.push(this.friendCar); if (this.bikeSolid) a.push(this.bikeSolid); return a; }
  movementLocked() { return this.menuOpen || this.signalT >= 0 && this.signalT < 3.2; }
  windowAutoUp() { return this.phase !== 3 && this.signalT < 0 && this.sipT < 0 && this.phase !== 2; }
  cockpitFree() { return this.sipT >= 0 || this.signalT >= 0; }
  cutCam(): CutCam | null {
    const g = this.g;
    if (this.phase === 3 && (this.signalT >= 0 || this.wState === "toWindow" || this.wState === "serve" || this.cutT > 0)) {
      const w = g.heroWindow(), l = g.hero.left(), f = g.hero.forward();
      return { pos: w.clone().addScaledVector(l, 3.1).addScaledVector(f, 1.9).add(new V(0, 0.4, 0)), look: w.clone().addScaledVector(l, 0.5).add(new V(0, 0.05, 0)), fov: 46 };
    }
    return null;
  }
  onEnterCar() {
    if (this.phase === 0) { this.phase = 1; this.setObjective("قُد إلى مقهى كوخ الشاي", "اتبع الطريق المزدوج شمالاً ثم اسلك الطريق الجانبي. W A S D للقيادة، مسافة = فرامل اليد، C = الكاميرا، L = الأضواء"); this.g.toast("", "كوخ الشاي — الكوخ الصغير على الطريق الخدمي. هيا نشرب كرك.", 5500); }
  }
  onExitCar() { /* hook */ }
  standUp() { this.seatTarget = 0; }

  // ------------------------------------------------------------------ key handling
  onKey(code: string) {
    const g = this.g;
    if (this.menuOpen) { if (code === "Escape" || code === "KeyO") this.closeMenu(); return; }
    if (code === "KeyE") this.interact();
    if ((code === "Digit1" || code === "Digit2") && this.phase === 2 && g.mode === "drive") this.signal(code === "Digit1" ? 1 : 2);
    if (code === "KeyT") this.callFriend();
    if (code === "KeyO") this.openMenu();
    if (code === "KeyG" && g.mode === "seated") this.standUp();
    if (code === "KeyM") g.sfx.toggleMute();
  }
  private trunkAnchor() { return this.g.heroTrunk(); }
  private nearTrunk() { const t = this.trunkAnchor(), p = this.g.pPos; return Math.hypot(t.x - p.x, t.z - p.z) < 2.5; }
  private slotWorld(it: CampItem) { return new V(CAMP.x + it.slot.x, terrainH(CAMP.x, CAMP.z) + it.slot.y, CAMP.z + it.slot.z); }
  private chairWorld(id: string) { const it = CAMP_ITEMS.find((c) => c.id === id)!; return this.slotWorld(it); }

  private interact() {
    const g = this.g, h = g.hero;
    if (g.mode === "drive") {
      if (this.phase === 3 && this.wState === "serve") return this.takeTea();
      if (this.phase === 4 && this.sipT < 0 && this.cupObj) return this.sipTea();
      return;
    }
    if (g.mode === "seated") { if (this.seatBlend > 0.95) this.sipSeated(); return; }
    if (g.mode !== "foot") return;
    if (this.carrying) {
      const it = this.carrying, slot = this.slotWorld(it);
      if (Math.hypot(slot.x - g.pPos.x, slot.z - g.pPos.z) < 3.8) this.placeItem(it);
      return;
    }
    if (this.nearTrunk() && this.phase >= 6) {
      if (h.trunkTarget === 0) { h.trunkTarget = 1; g.sfx.door(); return; }
      if (this.nextItem < CAMP_ITEMS.length) { this.takeItem(); return; }
      h.trunkTarget = 0; g.sfx.door(true); return;
    }
    const d = g.heroDoorOut();
    if (Math.hypot(d.x - g.pPos.x, d.z - g.pPos.z) < 2.4 && Math.abs(h.speed) < 0.5) { g.enterCar(); return; }
    if (this.placedObjs["chair1"] && this.chairWorld("chair1").distanceTo(new V(g.pPos.x, 0, g.pPos.z)) < 2.2) this.sitPlayer();
  }

  // ------------------------------------------------------------------ Kukh Al Shay
  private signal(n: number) {
    const g = this.g;
    this.signalN = n; this.signalT = 0; g.fingers = n; this.phase = 3; this.cupsN = n;
    g.hero.windowTarget = 1; g.sfx.ding();
    this.setObjective(n === 1 ? "أشرت بإصبع واحد — كرك واحد!" : "أشرت بإصبعين — كركان!", "العامل يحضر الصينية إلى نافذتك");
    this.wState = "toWindow";
    const kk = g.world.kukh;
    const win = g.heroWindow(), l = g.hero.left();
    const stop = win.clone().addScaledVector(l, 1.25); stop.y = 0;
    this.wPath = [new V(kk.worker.x, 0, kk.counter.z + 7.2), new V(kk.counter.x - 2.2, 0, kk.counter.z + 7.2), stop];
    // note: first point is outside the counter on the south end
    this.wPath.unshift(new V(kk.worker.x, 0, kk.counter.z + 6.4));
    this.tray = makeTray(n);
    g.scene.add(this.tray);
    g.toast("أنت", n === 1 ? "☝️ كرك واحد من فضلك!" : "✌️ كركان من فضلك!", 3200);
  }
  private takeTea() {
    const g = this.g;
    if (!this.tray) return;
    g.scene.remove(this.tray); this.tray = null;
    this.cupObj = makeGlassCup(); this.cupObj.position.set(0, -0.07, 0.04);
    g.player.arms[1].hand.add(this.cupObj);
    if (this.cupsN > 1) {
      this.extraCup = makeGlassCup(); this.extraCup.position.set(0, 0.67, 0.45); g.hero.body.add(this.extraCup);
    }
    this.wState = "return"; this.wPath = [this.g.world.kukh.worker.clone()]; this.wPath.unshift(new V(this.g.world.kukh.counter.x - 2.2, 0, this.g.world.kukh.counter.z + 7.2), new V(this.g.world.kukh.worker.x, 0, this.g.world.kukh.counter.z + 6.4));
    this.cutT = 1.4;
    this.phase = 4; this.signalT = -1;
    g.sfx.ding();
    g.toast("العامل", "شاي كرك — حار وحلو! شكراً، في أمان الله.", 3800);
    this.setObjective("استمتع بكوب الكرك", "اضغط E لتشرب الشاي — أو واصل القيادة");
  }
  private sipTea() {
    this.sipT = 0; this.g.sfx.sip();
  }
  private finishSip() {
    const g = this.g;
    this.sipT = -1;
    if (this.cupObj) { this.cupObj.parent?.remove(this.cupObj); this.cupObj = null; }
    g.toast("أنت", "ممم… هيل وزنجبيل. لا شيء يضاهي كرك كوخ الشاي. (دفعت 0.500 ر.ع)", 5200);
    this.afterTea();
  }
  private afterTea() {
    this.phase = 5;
    this.setObjective("قُد إلى صحراء جربيب السعادة", "اسلك الطريق الجانبي عند لوحة جربيب (غرب الطريق السريع) واتبع المسار الرملي حتى العلامة المضيئة");
    this.g.hero.windowTarget = 0;
  }
  driverArms(h: Human) {
    const g = this.g, car = g.hero;
    g.handsOnWheel(h);
    // finger signal
    if (this.signalT >= 0) {
      const l = car.left(), up = UP;
      const t = Math.min(1, this.signalT / 0.7);
      const target = g.heroWindow().clone().addScaledVector(l, 0.18).addScaledVector(up, lerp(-0.2, 0.16, t));
      const qCar = new THREE.Quaternion(); car.body.getWorldQuaternion(qCar);
      const q = qCar.multiply(new THREE.Quaternion().setFromAxisAngle(UP, Math.PI / 2)).multiply(new THREE.Quaternion().setFromAxisAngle(new V(0, 0, 1), Math.PI));
      h.reach(0, target, q, 0.7);
      h.setFingersOne(0, [true, this.signalN === 2, false, false, false]);
    } else h.setFingersOne(0, [false, false, false, false, false]);
    // cup in right hand
    if (this.cupObj) {
      const head = h.worldHead();
      const fwd = new V(0, 0, 1).applyQuaternion(car.body.getWorldQuaternion(new THREE.Quaternion()));
      const rest = car.body.localToWorld(new V(0.2, 1.0, 0.2));
      let tgt = rest;
      if (this.sipT >= 0) {
        const k = Math.sin(clamp(this.sipT / 1.8, 0, 1) * Math.PI);
        const mouth = head.clone().addScaledVector(fwd, 0.15).add(new V(0, -0.06, 0));
        tgt = rest.clone().lerp(mouth, k);
      }
      h.reach(1, tgt, undefined, 0.6);
      h.gripArm(1, 0.35);
      this.cupObj.rotation.x = this.sipT >= 0 ? -Math.sin(clamp(this.sipT / 1.8, 0, 1) * Math.PI) * 0.9 : 0;
    }
  }

  // ------------------------------------------------------------------ camp
  private takeItem() {
    const g = this.g, it = CAMP_ITEMS[this.nextItem], model = this.trunkModels[this.nextItem];
    if (!model) return;
    model.parent?.remove(model);
    this.carryObj = it.carry();
    this.carryObj.traverse((o) => { o.castShadow = true; });
    g.player.carry.add(this.carryObj);
    this.carrying = it; this.nextItem++;
    g.sfx.place();
    this.setObjective(`احمل ${it.label} إلى موقع المخيم`, "اتبع الإطار المضيء على الرمل ثم اضغط E لوضع الغرض");
    this.showGhost(it);
  }
  private showGhost(it: CampItem | null) {
    if (this.ghost) { this.campGroup.remove(this.ghost); this.ghost = null; }
    if (!it) return;
    const gh = it.placed();
    gh.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.material = this.ghostMat; m.castShadow = false; } if ((o as THREE.PointLight).isLight) o.visible = false; });
    const p = this.slotWorld(it); gh.position.copy(p); gh.rotation.y = it.slot.rot;
    this.ghost = gh; this.campGroup.add(gh);
  }
  private placeItem(it: CampItem) {
    const g = this.g;
    if (!this.carryObj) return;
    const from = this.carryObj.getWorldPosition(new V());
    const obj = this.carryObj;
    g.player.carry.remove(obj); g.scene.add(obj);
    obj.position.copy(from);
    this.flights.push({ obj, from, to: this.slotWorld(it).add(new V(0, 0.2, 0)), t: 0, item: it });
    this.carrying = null; this.carryObj = null;
    this.showGhost(null);
    if (this.nextItem >= CAMP_ITEMS.length) this.sub = "جارٍ وضع آخر غرض…";
  }
  private landed(f: { obj: THREE.Group; item: CampItem }) {
    const g = this.g, it = f.item;
    g.scene.remove(f.obj);
    const placed = it.placed();
    placed.position.copy(this.slotWorld(it)); placed.rotation.y = it.slot.rot;
    placed.traverse((o) => { if ((o as THREE.Mesh).isMesh) { o.castShadow = o.name !== "rug"; o.receiveShadow = true; } });
    placed.scale.setScalar(0.92);
    this.campGroup.add(placed);
    this.placedObjs[it.id] = placed;
    this.itemsPlaced++;
    g.sfx.place();
    if (it.id === "kettle") {
      this.steam = new Steam(placed, 22, 0.04, 0.4); this.steam.pts.position.set(0.17, 0.2, 0);
      this.steam.active = true; this.brewT = g.clock;
      const st = this.placedObjs["stove"];
      st?.traverse((o) => { if (o.name === "flame") { this.flameMat = (o as THREE.Mesh).material as THREE.MeshStandardMaterial; } });
      g.toast("", "الكرك على الموقد — سيكون جاهزاً قريباً.", 4000);
    }
    if (it.id === "lantern") {
      placed.traverse((o) => { if (o.name === "lanternGlow") this.lanternGlow = (o as THREE.Mesh).material as THREE.MeshStandardMaterial; if (o.name === "lanternLight") this.lanternLight = o as THREE.PointLight; });
    }
    if (it.id === "chair1") { g.toast("", "كرسيك جاهز — يمكنك الجلوس عليه بالضغط على E بعد تجهيز المخيم.", 3000); }
    if (this.itemsPlaced === this.itemsTotal) {
      this.phase = 7;
      this.setObjective("المخيم جاهز — اتصل بصديقك", "اضغط T للاتصال بسالم. اجلس على كرسيك بـ E. اضغط O لطلب الطعام");
      g.toast("", "اكتمل المخيم: سجادة وكراسي وطاولة وموقد وكرك ودلّة وتمر وفانوس. ما شاء الله!", 6000);
      g.sfx.ding();
      g.hero.trunkTarget = 0;
    } else {
      this.setObjective(`أنزل الأغراض من السيارة — ${this.itemsPlaced}/${this.itemsTotal} تم تجهيزها`, "ارجع إلى الصندوق (E) للغرض التالي");
    }
  }

  // ------------------------------------------------------------------ friend
  private callFriend() {
    const g = this.g;
    if (this.phase < 7) { g.toast("", "أكمل تجهيز المخيم أولاً ثم اتصل بسالم."); return; }
    if (this.phase >= 8) { g.toast("سالم", "أنا هنا بالفعل يا حبيبي!"); return; }
    this.phase = 8; g.sfx.phone();
    g.toast("سالم", "مرحبا! أنا في الطريق الآن بسيارتي الجديدة. احجز لي كرسياً!", 5500);
    this.setObjective("سالم في الطريق", "سيصل بسيارته السيدان الرمادية الداكنة موديل 2023. اضغط O لطلب الطعام في الأثناء");
    const v = new Vehicle("modern", 0x2b2e33);
    this.friendCar = v;
    const near = g.hero.pos.distanceTo(new V(CAMP.x + 14, 0, CAMP.z - 8)) < 8;
    const last: [number, number][] = near ? [[CAMP.x + 40, CAMP.z - 1.8], [CAMP.x + 18, CAMP.z - 1.5], [CAMP.x + 5, CAMP.z + 10], [CAMP.x + 1, CAMP.z + 14]]
      : [[CAMP.x + 40, CAMP.z - 1.8], [CAMP.x + 20, CAMP.z - 3], [CAMP.x + 14, CAMP.z - 9], [CAMP.x + 11, CAMP.z - 13]];
    this.fDrive = new PathDriver([[-11.2, -160], [-11.2, 60], [-11.3, 200], [-11.6, 246], [-15, 256.5], [-24, 258.2], [-60, 258.4], [-108, 258.6], [-200, 258.8], ...last], 22);
    v.setHeadlights(true); v.setTail(false, true);
    g.scene.add(v.root);
    v.root.position.set(-11.2, 0, -160); v.yaw = 0; v.place(0, true);
    this.fState = "drive";
  }

  // ------------------------------------------------------------------ seat poses
  seatPose(h: Human, base: THREE.Vector3, yaw: number, blend: number, seatH = 0.45) {
    h.relax();
    const fwd = new V(Math.sin(yaw), 0, Math.cos(yaw)), left = new V(Math.cos(yaw), 0, -Math.sin(yaw));
    const hipDrop = (seatH + 0.07) - 0.94;
    h.root.position.set(base.x - fwd.x * 0.03, base.y + hipDrop * blend, base.z - fwd.z * 0.03);
    h.root.rotation.set(0, yaw, 0);
    h.spine.rotation.x = -0.1 * blend;
    h.sitPose();
    if (blend < 0.05) h.standPose();
    for (let i = 0; i < 2; i++) {
      const s = i === 0 ? 1 : -1;
      const seated = base.clone().addScaledVector(fwd, 0.42).addScaledVector(left, s * 0.11); seated.y = base.y + 0.06;
      const stand = h.root.position.clone().addScaledVector(left, s * 0.09); stand.y = base.y + 0.04;
      h.stepLeg(i, stand.lerp(seated, blend), 0.1);
    }
    h.root.updateWorldMatrix(true, true);
  }
  private restHands(h: Human, hold = false) {
    for (let i = 0; i < 2; i++) {
      const s = i === 0 ? 1 : -1;
      const p = h.root.localToWorld(new V(s * 0.2, 1.0, 0.28));
      h.reach(i, p, undefined, 0.5);
      if (!(hold && i === 1)) h.gripArm(i, 0.2);
    }
  }
  private sitPlayer() {
    const g = this.g;
    g.mode = "seated"; this.seatTarget = 1; this.seatBlend = 0;
    g.player.head.visible = true;
    g.camYaw = -Math.PI / 2 + 0.5; g.camPitch = 0.2;
    this.setObjective(this.phase >= 7 ? "استرح على كرسي المخيم" : "جالس عند المخيم", "E ارتشف الكرك · O اطلب الطعام · T اتصل بسالم · F قف");
  }
  private sipSeated() {
    const g = this.g;
    if (this.pSip >= 0) return;
    if (this.brewT < 0) { g.toast("", "لا يوجد ما يُشرب بعد — ضع الغلاية على الموقد أولاً."); return; }
    if (g.clock - this.brewT < 18) { g.toast("", "الكرك ما زال يغلي — انتظر قليلاً…", 2500); return; }
    this.pSip = 0; g.sfx.sip();
  }
  updateSeated(dt: number) {
    const g = this.g, h = g.player;
    this.seatBlend = clamp(this.seatBlend + (this.seatTarget ? 1 : -1) * dt * 1.6, 0, 1);
    const it = CAMP_ITEMS.find((c) => c.id === "chair1")!;
    const base = this.slotWorld(it);
    const e = this.seatBlend * this.seatBlend * (3 - 2 * this.seatBlend);
    // while rising keep the player facing the chair direction
    this.seatPose(h, base, it.slot.rot, e);
    this.restHands(h, this.pSip >= 0 || this.pCup.visible);
    this.pCup.visible = this.pSip >= 0;
    if (this.pSip >= 0) {
      this.pSip += dt;
      const k = Math.sin(clamp(this.pSip / 2.4, 0, 1) * Math.PI);
      const mouth = h.worldHead().add(new V(Math.sin(it.slot.rot) * 0.14, -0.06, Math.cos(it.slot.rot) * 0.14));
      const rest = h.root.localToWorld(new V(-0.2, 1.05, 0.3));
      h.reach(1, rest.lerp(mouth, k), undefined, 0.6); h.gripArm(1, 0.35);
      this.pCup.rotation.x = -k * 0.9;
      if (this.pSip > 2.4) { this.pSip = -1; g.toast(["أنت", "سالم"][Math.random() > 0.6 ? 1 : 0] === "أنت" ? "أنت" : "سالم", ["آه، الكرك له طعم آخر وقت الغروب.", "انظر إلى هذه السماء فوق الكثبان…", "كوب آخر؟ أنا أسكب.", "الصحراء هادئة الليلة والله."][Math.floor(Math.random() * 4)], 4500); }
    }
    if (this.seatTarget === 0 && this.seatBlend <= 0) {
      g.mode = "foot"; g.pPos.set(base.x + 1.0, 0, base.z); g.pYaw = it.slot.rot; this.carrying = this.carrying; g.player.root.rotation.set(0, g.pYaw, 0);
      h.standPose();
    }
  }

  // ------------------------------------------------------------------ delivery
  openMenu() {
    if (this.phase < 7) { this.g.toast("", "جهّز المخيم أولاً — ثم اطلب طعامك."); return; }
    if (this.dState !== "none") { this.g.toast("", "طلبك في الطريق بالفعل."); return; }
    this.menuOpen = true; document.exitPointerLock?.();
  }
  closeMenu() { this.menuOpen = false; }
  order(ids: string[]) {
    const g = this.g;
    this.menuOpen = false;
    if (!ids.length) return;
    this.orderIds = ids; this.dState = "prep"; this.dT = 0;
    const total = ids.reduce((s, id) => s + (MENU.find((m) => m.id === id)?.price ?? 0), 0);
    this.orderStatus = "تم الطلب — المطبخ يجهّزه…";
    g.sfx.ding();
    g.toast("ظفار إيتس", `تم تأكيد الطلب: ${total.toFixed(3)} ر.ع. سيصلك المندوب قريباً.`, 4500);
  }
  private startRider() {
    const g = this.g;
    this.rider.root.visible = true; this.bike.root.visible = true;
    this.bDrive = new PathDriver([[-11.4, -60], [-11.4, 120], [-11.5, 230], [-12.5, 250], [-17, 257], [-26, 258], [-70, 258.2], [-130, 258.5], [-210, 258.6], [CAMP.x + 28, CAMP.z - 1.2], [CAMP.x + 12, CAMP.z + 4.5], [CAMP.x + 8, CAMP.z + 5.5]], 17, 4);
    this.bike.root.position.set(-11.4, 0, -60); this.bike.yaw = 0;
    this.dState = "ride"; this.orderStatus = "المندوب في الطريق — ابحث عن الدراجة البرتقالية";
    g.scene.attach(this.bike.root);
    this.bikeSolid = null;
    const dummy = new Vehicle("old", 0xff5a1f); dummy.root.visible = false; // collision proxy (small)
    dummy.spec = { ...dummy.spec, W: 0.7, L: 1.6 };
    this.bikeSolid = dummy; g.scene.add(dummy.root);
  }
  private riderPose(h: Human, bk: Motorbike) {
    h.relax();
    bk.root.add(h.root);
    h.root.position.set(0, -0.01, -0.12); h.root.rotation.set(0, 0, 0);
    h.spine.rotation.x = 0.55;
    h.sitPose();
    h.stepLeg(0, bk.root.localToWorld(new V(0.2, 0.34, 0.12)), 0.35); h.stepLeg(1, bk.root.localToWorld(new V(-0.2, 0.34, 0.12)), 0.35);
    h.reach(0, bk.root.localToWorld(new V(0.33, 1.04, 0.52)), undefined, 0.6); h.reach(1, bk.root.localToWorld(new V(-0.33, 1.04, 0.52)), undefined, 0.6);
    h.gripArm(0, 0.7); h.gripArm(1, 0.7);
  }

  // ------------------------------------------------------------------ per-frame
  prompt(): { text: string; key: string } {
    const g = this.g, none = { text: "", key: "E" };
    if (this.menuOpen) return none;
    if (g.mode === "drive") {
      if (this.cutT > 0.2 && this.phase !== 3) return none;
      if (this.phase === 2) return { text: "ارفع أصابعك للعامل — 1 أو 2 شاي", key: "1 / 2" };
      if (this.phase === 3 && this.wState === "serve") return { text: "خذ الكرك من الصينية", key: "E" };
      if (this.phase === 4 && this.sipT < 0 && this.cupObj) return { text: "ارتشف الكرك", key: "E" };
      if (Math.abs(g.hero.speed) < 1) return { text: "انزل من السيارة", key: "F" };
      return none;
    }
    if (g.mode === "seated") return { text: this.pSip >= 0 ? "" : "ارتشف الكرك · O اطلب الطعام · F قف", key: "E" };
    if (g.mode !== "foot") return none;
    if (this.carrying) {
      const slot = this.slotWorld(this.carrying);
      return Math.hypot(slot.x - g.pPos.x, slot.z - g.pPos.z) < 3.8 ? { text: `ضع ${this.carrying.label}`, key: "E" } : { text: `احمله إلى البقعة المضيئة على الرمل`, key: "•" };
    }
    if (this.nearTrunk() && this.phase >= 6) {
      if (g.hero.trunkTarget === 0) return { text: "افتح الصندوق", key: "E" };
      if (this.nextItem < CAMP_ITEMS.length) return { text: `خذ: ${CAMP_ITEMS[this.nextItem].label}`, key: "E" };
      return { text: "أغلق الصندوق", key: "E" };
    }
    const d = g.heroDoorOut();
    if (Math.hypot(d.x - g.pPos.x, d.z - g.pPos.z) < 2.4 && Math.abs(g.hero.speed) < 0.5) return { text: "افتح الباب واركب", key: "E" };
    if (this.placedObjs["chair1"] && this.chairWorld("chair1").distanceTo(new V(g.pPos.x, 0, g.pPos.z)) < 2.2) return { text: "اجلس على كرسي المخيم", key: "E" };
    if (this.phase === 6 && this.nextItem === 0 && g.hero.pos.distanceTo(new V(CAMP.x, 0, CAMP.z)) < 40) return { text: "اذهب إلى الصندوق (مؤخرة السيارة)", key: "•" };
    return none;
  }

  update(dt: number) {
    const g = this.g, hero = g.hero, clock = g.clock;
    // marker
    const wp = this.waypoint();
    this.marker.visible = !!wp && !(g.mode === "drive" && wp.distanceTo(hero.pos) < 5 && this.phase === 1);
    if (wp) {
      this.marker.position.set(wp.x, terrainH(wp.x, wp.z), wp.z);
      this.markerRing.scale.setScalar(1 + Math.sin(clock * 3) * 0.08);
      (this.markerBeam.material as THREE.MeshBasicMaterial).opacity = 0.16 + 0.08 * Math.sin(clock * 2);
    }
    // phase transitions
    if (this.phase === 1 && hero.pos.distanceTo(KUKH.bay) < 9 && Math.abs(hero.speed) < 3) {
      this.phase = 2;
      this.setObjective("أشر للعامل", "اضغط 1 (شاي واحد) أو 2 (شايان) لرفع أصابعك");
      g.toast("", "أوقف السيارة بحيث تواجه نافذتك منضدة المقهى ثم أشر بأصابعك.", 5000);
    }
    if (this.phase === 2 && hero.pos.distanceTo(KUKH.bay) > 30) this.phase = 1;
    if (this.phase === 5 && hero.pos.distanceTo(CAMP) < 28 && Math.abs(hero.speed) < 3 && g.mode === "drive") {
      this.phase = 6;
      this.setObjective("أوقف السيارة وانزل وافتح الصندوق", "اذهب إلى مؤخرة السيارة واضغط E. جهّز رحلتك حول البقعة المضيئة");
      g.toast("", "جربيب السعادة. كثبان هادئة وضوء ذهبي. حان وقت إنزال الأغراض.", 5000);
    }
    if (this.phase === 5 && hero.pos.distanceTo(CAMP) < 28 && g.mode === "foot") this.phase = 6;
    if (this.phase === 4 && this.cupObj && Math.abs(hero.speed) > 7 && this.sipT < 0) { this.finishSip(); }
    // signal
    if (this.signalT >= 0) { this.signalT += dt; if (this.signalT > 3.4) { this.signalT = -1; g.fingers = 0; } }
    if (this.cutT > 0) this.cutT -= dt;
    if (this.sipT >= 0) { this.sipT += dt; if (this.sipT > 1.8) this.finishSip(); }
    // carry IK
    if (g.mode === "foot" && this.carrying) this.carryPose();
    // ghost pulse
    if (this.ghost) { this.ghostMat.opacity = 0.28 + 0.14 * Math.sin(clock * 4); }
    // flights
    for (let i = this.flights.length - 1; i >= 0; i--) {
      const f = this.flights[i]; f.t += dt / 0.6;
      const k = clamp(f.t, 0, 1), e = k * k * (3 - 2 * k);
      f.obj.position.lerpVectors(f.from, f.to, e); f.obj.position.y += Math.sin(k * Math.PI) * 0.6;
      f.obj.rotation.y = lerp(0, f.item.slot.rot, e);
      if (f.t >= 1) { this.flights.splice(i, 1); this.landed(f); }
    }
    // brewing visuals
    if (this.flameMat) this.flameMat.emissiveIntensity = 4 + Math.sin(clock * 20) * 1.2;
    this.steam?.update(dt);
    const night = g.atmo.night;
    if (this.lanternGlow) this.lanternGlow.emissiveIntensity = 0.5 + night * 5;
    if (this.lanternLight) this.lanternLight.intensity = night * 40;
  }

  private carryPose() {
    const g = this.g, h = g.player, c = this.carrying!;
    const one = c.hold === "one";
    h.carry.position.set(one ? 0.18 : 0, one ? 0.42 : 0.38, one ? 0.36 : 0.4);
    h.spine.rotation.x = -0.05;
    const lp = h.carry.localToWorld(new V(one ? 0 : 0.24, 0, 0)), rp = h.carry.localToWorld(new V(one ? 0 : -0.24, 0, 0));
    if (!one) { h.reach(0, lp, undefined, 0.5); h.gripArm(0, 0.5); }
    h.reach(1, rp, undefined, 0.5); h.gripArm(1, 0.5);
  }

  updateNPCs(dt: number) {
    const g = this.g, clock = g.clock, k = g.world.kukh;
    // patrons
    this.patrons.forEach((h, i) => {
      const t = k.tables[i === 0 ? 0 : i === 1 ? 1 : 3] ?? k.tables[0];
      const side = i === 2 ? -1 : (h as unknown as { _s: number })._s;
      if (i === 2) {
        h.root.position.set(t.x + 1.7, terrainH(t.x, t.z), t.z + 0.3); h.root.rotation.y = Math.PI / 2 + Math.sin(clock * 0.3) * 0.1; h.relax();
        h.arms[1].upper.rotation.x = -0.6 + Math.sin(clock * 0.8) * 0.05; h.arms[1].fore.rotation.x = -1.2;
        return;
      }
      this.seatPose(h, new V(t.x + side * 0.95, 0, t.z), -side * Math.PI / 2, 1, 0.45);
      this.restHands(h);
      h.head.rotation.y = Math.sin(clock * 0.4 + i) * 0.4;
    });
    // worker
    const w = this.worker;
    const speed = 1.5;
    if (this.wState === "idle") {
      w.root.position.copy(k.worker); w.root.rotation.y = -Math.PI / 2; w.relax();
      w.arms[0].upper.rotation.x = -0.5; w.arms[0].fore.rotation.x = -1.0 + Math.sin(clock * 1.5) * 0.1;
      w.head.rotation.y = Math.sin(clock * 0.5) * 0.3;
    } else if (this.wState === "toWindow" || this.wState === "return") {
      const tgt = this.wPath[0];
      if (!tgt) { this.wState = this.wState === "toWindow" ? "serve" : "idle"; }
      else {
        const arrived = this.walkTo(w, tgt, 2.2 + (this.wState === "toWindow" ? 0.6 : 0), dt);
        if (arrived) this.wPath.shift();
        if (this.wState === "toWindow") this.holdTray(w);
      }
      void speed;
    } else if (this.wState === "serve") {
      const win = g.heroWindow(), l = g.hero.left();
      const stand = win.clone().addScaledVector(l, 1.25); stand.y = terrainH(stand.x, stand.z);
      w.root.position.lerp(stand, 1 - Math.exp(-6 * dt));
      const face = Math.atan2(-l.x, -l.z);
      w.root.rotation.y += angDiff(w.root.rotation.y, face) * Math.min(1, dt * 8);
      w.relax(); w.walk(dt, 0);
      this.holdTray(w, true);
    }
    // after return: reset at post
    if (this.wState === "return" && this.wPath.length === 0) this.wState = "idle";
    if (this.wState === "toWindow" && this.wPath.length === 0) this.wState = "serve";

    // friend
    this.updateFriend(dt);
    this.updateDelivery(dt);
  }

  private walkTo(h: Human, target: THREE.Vector3, speed: number, dt: number) {
    const p = h.root.position, dx = target.x - p.x, dz = target.z - p.z, d = Math.hypot(dx, dz);
    h.relax();
    if (d < 0.2) { h.walk(dt, 0); return true; }
    const step = Math.min(d, speed * dt);
    p.x += (dx / d) * step; p.z += (dz / d) * step; p.y = terrainH(p.x, p.z);
    h.root.rotation.y += angDiff(h.root.rotation.y, Math.atan2(dx, dz)) * Math.min(1, dt * 9);
    h.walk(dt, speed);
    return false;
  }
  private holdTray(w: Human, atWindow = false) {
    if (!this.tray) return;
    const win = this.g.heroWindow(), l = this.g.hero.left();
    let pos: THREE.Vector3;
    if (atWindow) pos = win.clone().addScaledVector(l, 0.42).add(new V(0, -0.1, 0.0));
    else pos = w.root.localToWorld(new V(0, 1.12, 0.42));
    this.tray.position.lerp(pos, atWindow ? 0.25 : 1);
    this.tray.rotation.y = w.root.rotation.y;
    this.tray.updateWorldMatrix(true, true);
    w.reach(0, this.tray.localToWorld(new V(-0.2, 0.03, 0)), undefined, 0.5);
    w.reach(1, this.tray.localToWorld(new V(0.2, 0.03, 0)), undefined, 0.5);
    w.gripArm(0, 0.4); w.gripArm(1, 0.4);
    if (atWindow) w.spine.rotation.x = 0.1;
  }

  private updateFriend(dt: number) {
    const g = this.g, v = this.friendCar, f = this.friend;
    if (this.fState === "drive" && v && this.fDrive) {
      const d = this.fDrive, oldYaw = v.yaw;
      d.step(dt);
      const ny = Math.atan2(d.tan.x, d.tan.z);
      v.yaw += angDiff(v.yaw, ny) * Math.min(1, dt * 6);
      v.root.position.set(d.pos.x, 0, d.pos.z);
      v.speed = d.v; v.steer = clamp(angDiff(oldYaw, v.yaw) / Math.max(dt, 0.001) * 0.25, -1, 1);
      v.place(dt, false); v.animate(dt);
      if (d.done) {
        this.fState = "exit"; v.speed = 0;
        const out = v.root.localToWorld(new V(1.6, 0, 0.2));
        f.root.visible = true; f.root.position.set(out.x, terrainH(out.x, out.z), out.z);
        f.root.rotation.y = v.yaw + Math.PI / 2 * 0 - Math.PI / 2;
        g.sfx.door(); g.toast("سالم", "مرحبا يا حبيبي! الله، يا لها من إطلالة. هل الكرك جاهز؟", 5500);
        this.setObjective("وصل سالم", "اجلس على كرسيك (E) واستمتع بالغروب · O: اطلب الطعام");
        this.phase = 9;
        v.setTail(false, true);
      }
    } else if (v) { v.speed = 0; v.steer = 0; v.place(dt, false); v.animate(dt); }
    if (this.fState === "exit") {
      const chair = CAMP_ITEMS.find((c) => c.id === "chair2")!, base = this.slotWorld(chair);
      const target = base.clone().addScaledVector(new V(Math.sin(chair.slot.rot), 0, Math.cos(chair.slot.rot)), -1.1).add(new V(0, 0, 0.0));
      const near = this.walkTo(f, new V(base.x - 1.2, 0, base.z + 1.3), 1.7, dt);
      void target;
      if (near && this.walkTo(f, new V(base.x - 0.3, 0, base.z), 1.2, dt)) { this.fState = "sit"; this.fSeatT = 0; }
    } else if (this.fState === "sit") {
      this.fSeatT = Math.min(1, this.fSeatT + dt * 1.4);
      const chair = CAMP_ITEMS.find((c) => c.id === "chair2")!, base = this.slotWorld(chair);
      const e = this.fSeatT * this.fSeatT * (3 - 2 * this.fSeatT);
      this.seatPose(f, base, chair.slot.rot, e);
      this.restHands(f, true);
      this.fCup.visible = this.fSeatT > 0.9;
      f.head.rotation.y = Math.sin(g.clock * 0.35) * 0.35 - 0.1;
      if (this.fSeatT >= 1) {
        this.fSipT -= dt;
        if (this.fSipT <= 0 && this.fSip < 0) { this.fSip = 0; this.fSipT = 9 + Math.random() * 7; }
        if (this.fSip >= 0) {
          this.fSip += dt;
          const k = Math.sin(clamp(this.fSip / 2.4, 0, 1) * Math.PI);
          const mouth = f.worldHead().add(new V(Math.sin(chair.slot.rot) * 0.14, -0.06, Math.cos(chair.slot.rot) * 0.14));
          const rest = f.root.localToWorld(new V(-0.2, 1.05, 0.3));
          f.reach(1, rest.lerp(mouth, k), undefined, 0.6); f.gripArm(1, 0.35);
          this.fCup.rotation.x = -k * 0.9;
          if (this.fSip > 2.4) this.fSip = -1;
        }
      }
    }
  }

  private updateDelivery(dt: number) {
    const g = this.g;
    if (this.dState === "none") return;
    this.dT += dt;
    const bk = this.bike;
    if (this.dState === "prep") {
      if (this.dT > 7) { this.startRider(); this.dT = 0; }
      return;
    }
    const setBike = (d: PathDriver) => {
      const old = bk.yaw; const ny = Math.atan2(d.tan.x, d.tan.z);
      bk.yaw += angDiff(bk.yaw, ny) * Math.min(1, dt * 7);
      bk.root.position.set(d.pos.x, terrainH(d.pos.x, d.pos.z), d.pos.z);
      bk.root.rotation.set(0, bk.yaw, -clamp(angDiff(old, bk.yaw) / Math.max(dt, 0.001) * 0.18 * Math.min(1, d.v / 12), -0.4, 0.4), "YXZ");
      for (const w of bk.wheels) w.rotation.x += d.v / 0.3 * dt;
      if (this.bikeSolid) { this.bikeSolid.root.position.copy(bk.root.position); this.bikeSolid.yaw = bk.yaw; this.bikeSolid.root.rotation.y = bk.yaw; }
    };
    if (this.dState === "ride" && this.bDrive) {
      this.bDrive.step(dt); setBike(this.bDrive); this.riderPose(this.rider, bk);
      const dist = Math.hypot(bk.root.position.x - g.pPos.x, bk.root.position.z - g.pPos.z);
      this.orderStatus = `المندوب في الطريق — يبعد ${Math.round(Math.max(0, this.bDrive.len - this.bDrive.s))} م`;
      void dist;
      if (this.bDrive.done) {
        this.dState = "dismount"; this.dT = 0;
        g.scene.attach(this.rider.root);
        const out = bk.root.localToWorld(new V(0.8, 0, 0));
        this.rider.root.position.set(out.x, terrainH(out.x, out.z), out.z);
        this.rider.spine.rotation.x = 0;
        this.bag = makeBag(); this.rider.arms[1].hand.add(this.bag); this.bag.position.set(0, -0.16, 0.0); this.bag.rotation.x = 0;
        this.orderStatus = "وصل المندوب!";
        g.sfx.ding();
        g.toast("المندوب", "ظفار إيتس! أين أضع الطعام؟", 4000);
      }
    } else if (this.dState === "dismount") {
      const spot = new V(CAMP.x + 0.2, 0, CAMP.z + 1.7);
      const arrived = this.walkTo(this.rider, spot, 1.9, dt);
      this.rider.reach(1, this.rider.root.localToWorld(new V(-0.17, 0.88, 0.34)), undefined, 0.5);
      this.rider.gripArm(1, 0.6);
      this.rider.root.rotation.y += angDiff(this.rider.root.rotation.y, arrived ? Math.PI : this.rider.root.rotation.y) * 0.1;
      if (arrived) { this.dState = "unpack"; this.dT = 0; }
    } else if (this.dState === "unpack") {
      const r = this.rider; r.relax(); r.spine.rotation.x = 0.5;
      r.reach(1, r.root.localToWorld(new V(-0.1, 0.4, 0.4)), undefined, 0.5);
      r.root.rotation.y = Math.PI;
      if (this.dT > 1.4 && this.bag) {
        this.bag.parent?.remove(this.bag); this.bag.position.set(CAMP.x + 0.0, 0.0, CAMP.z + 1.15); this.g.scene.add(this.bag);
        this.bag.position.y = terrainH(CAMP.x, CAMP.z) + 0.03;
        this.orderIds.forEach((id, i) => {
          const food = makeFood(id);
          const n = this.orderIds.length;
          food.position.set(CAMP.x - 0.9 + (i + 0.5) * (1.8 / n) + 0.1, 0.03, CAMP.z + 0.85 + (i % 2) * 0.12);
          food.rotation.y = i * 1.3; this.g.scene.add(food);
          const stm = new Steam(food, 10, 0.03, 0.3); stm.pts.position.y = 0.16; stm.active = id !== "juice"; this.foodSteam.push(stm);
        });
        this.bag.scale.setScalar(0.0001); // bag emptied
        this.dState = "leave"; this.dT = 0;
        g.sfx.place(); g.sfx.ding();
        g.toast("المندوب", "بالهناء والعافية!", 4200);
        this.orderStatus = "تم التوصيل — بالعافية!";
        this.setObjective("العشاء جاهز", "تناول طعامك واشرب الكرك وشاهد الكثبان تظلم. اضغط O لطلب المزيد");
      }
    } else if (this.dState === "leave") {
      const r = this.rider;
      if (this.dT < 0.3) return;
      const spot = bk.root.localToWorld(new V(0.8, 0, 0)); spot.y = 0;
      const back = this.walkTo(r, spot, 1.9, dt);
      if (back && this.dT > 1) {
        // mount and ride away along the reversed path
        this.riderPose(r, bk);
        this.dState = "away"; this.dT = 0;
        const pts = this.bDrive!.curve.getPoints(60).reverse().map((p) => [p.x, p.z] as [number, number]);
        this.bDrive = new PathDriver(pts.slice(0, 40), 18, 3.5);
        // turn around instantly
        bk.yaw += Math.PI;
        this.bDrive.s = 0; this.bDrive.done = false;
        const p0 = pts[0]; bk.root.position.set(p0[0], 0, p0[1]);
        this.bDrive.pos.set(p0[0], 0, p0[1]);
        bk.root.position.set(bk.root.position.x, bk.root.position.y, bk.root.position.z);
      }
    } else if (this.dState === "away" && this.bDrive) {
      this.bDrive.step(dt); setBike(this.bDrive); this.riderPose(this.rider, bk);
      if (this.bDrive.done || this.dT > 25) {
        bk.root.visible = false; this.rider.root.visible = false;
        if (this.bikeSolid) { this.bikeSolid.root.visible = false; this.g.scene.remove(this.bikeSolid.root); this.bikeSolid = null; }
        this.dState = "none"; this.orderStatus = "";
      }
    }
    for (const s of this.foodSteam) s.update(dt);
  }
  private foodSteam: Steam[] = [];
}
