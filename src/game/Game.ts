import * as THREE from "three";
import { World } from "./world";
import { Vehicle, lampShared } from "./vehicle";
import { Human } from "./human";
import { Atmosphere, Post } from "./fx";
import { Flock, makeDust } from "./props";
import { Story } from "./story";
import { Sfx } from "./audio";
import { CarDyn, roadBump, Surface } from "./physics";
import { SmokeSystem, Sparks, Rain, SkidMarks, LightCones } from "./effects";
import { Radio, RadioState } from "./radio";
import { CAMP, HOME, KUKH, angDiff, clamp, damp, lerp, rng, rr, pick, smooth, terrainH } from "./util";

const V = THREE.Vector3;
export type Mode = "foot" | "enter" | "drive" | "exit" | "seated";

export interface HudState {
  objective: string; sub: string; prompt: string; promptKey: string; speed: number; gear: string; mode: Mode; time: string; hourF: number;
  toast: { who: string; text: string } | null; letterbox: boolean; menuOpen: boolean; items: number; itemsTotal: number; carrying: string;
  headlights: boolean; locked: boolean; fps: number; night: number; dist: number; phase: number; orderStatus: string; viewMode: string; finger: number;
  started: boolean; camMode: number;
  radio: RadioState; radioPanel: boolean; rain: number; rpm: number; surface: string; wet: number;
}
export interface Settings { quality: "high" | "medium" | "low"; motionBlur: boolean; godRays: boolean; bloom: boolean; shadows: boolean; timeScale: number; particles: boolean; rain: boolean; grade: boolean }

export interface CutCam { pos: THREE.Vector3; look: THREE.Vector3; fov: number }

const TRAFFIC: [string, number[]][] = [
  ["lc", [0xf2f2ee, 0xd8cdb4, 0x1a1a1c, 0xb8bcc2, 0xf2f2ee]],
  ["patrol", [0xf4f4f0, 0xc8b27a, 0xb0b4ba, 0x2a2a2d]],
  ["modern", [0xa81e22, 0x1e3a6b, 0xf1f1f1, 0x3b3f45, 0x6b0f1a, 0x7d8085]],
  ["crossover", [0xe9e9e6, 0x5d6b78, 0x1f2a36, 0xa4772f]],
  ["old", [0xbfb28f, 0x8a9a8c, 0x9c8b6d, 0xa24b3a, 0xe6e0cf]],
  ["pickup", [0xf0f0ee, 0xb9bcc0, 0x7a2b22]],
  ["lc", [0xf2f2ee, 0xd8cdb4]],
];
interface Lane { axis: "x" | "z"; c: number; dir: 1 | -1; v: number; min: number; max: number }
interface TCar { veh: Vehicle; lane: Lane; v: number; vt: number }

export class Game {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(60, 1.6, 0.1, 5000);
  post: Post;
  atmo: Atmosphere;
  world: World;
  hero: Vehicle;
  player: Human;
  story: Story;
  sfx = new Sfx();
  radio = new Radio();
  smoke = new SmokeSystem(900); sparks = new Sparks(); rainFx = new Rain(); skids = new SkidMarks();
  cones!: LightCones;
  rainTarget = 0; rainAmt = 0; wet = 0; radioPanel = false;
  private lean = { f: 0, s: 0, yaw: 0, nod: 0 };
  private lastDt = 1 / 60;
  private camVel = new V(); private prevCamPos = new V();
  private acc = { smoke: 0, dust: 0, exh: 0, spray: 0 };
  private cabinOpenS = 1; private radioT = 0; private thrAudio = 0;
  private partLight = new THREE.Color(1, 1, 1);
  flock: Flock;
  dust: THREE.Points;
  settings: Settings = { quality: "high", motionBlur: true, godRays: true, bloom: true, shadows: true, timeScale: 1, particles: true, rain: true, grade: true };
  keys: Record<string, boolean> = {};
  mode: Mode = "foot";
  hud: HudState;
  onHud: (h: HudState) => void = () => {};
  // time
  hour = 15.75;
  clock = 0;
  // player
  pPos = new V(); pYaw = 0; camYaw = Math.PI * 0.5; camPitch = 0.28; camDist = 3.6;
  lookYaw = 0; lookPitch = 0; lastMouse = 0;
  camMode = 0; // 0 cockpit, 1 chase
  cut: CutCam | null = null;
  vehicles: Vehicle[] = [];
  traffic: TCar[] = [];
  lanes: Lane[] = [];
  seqT = 0;
  seqKind = "";
  prompt = ""; promptKey = "E";
  toastObj: { who: string; text: string; until: number } | null = null;
  fingers = 0;
  started = false;
  locked = false;
  private dragging = false;
  private hudT = 0;
  private frames = 0; private fpsT = 0; fps = 60;
  private prevCamQ = new THREE.Quaternion();
  private panX = 0; private panY = 0;
  private lampLights: THREE.PointLight[] = [];
  private lampT = 0;
  private minimap: HTMLCanvasElement | null = null;
  private mmT = 0;
  private shake = 0;
  private raf = 0;
  private last = 0;
  private fov = 60;
  paused = false;

  constructor(public canvas: HTMLCanvasElement) {
    const r = (this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance", preserveDrawingBuffer: true }));
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 0.7;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap; // soft penumbra via shadow.radius (Vogel-disk PCF)
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    r.setSize(window.innerWidth, window.innerHeight, false);
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.atmo = new Atmosphere(this.scene, r);
    this.world = new World();
    this.scene.add(this.world.group);
    this.post = new Post(r, this.scene, this.camera, window.innerWidth * r.getPixelRatio(), window.innerHeight * r.getPixelRatio());

    // hero car
    this.hero = new Vehicle("sunny", 0xc3c7cd, true);
    this.hero.addSpots();
    this.hero.dyn = new CarDyn();
    this.cones = new LightCones(0.6, 0.78, this.hero.spec.L / 2 - 0.05); this.hero.body.add(this.cones.group);
    this.scene.add(this.smoke.points, this.sparks.points, this.rainFx.mesh, this.skids.mesh);
    this.radio.onClick = (k) => this.sfx.radioClick(k);
    this.radio.onNotice = (m) => this.toast("الراديو", m, 3500);
    this.hero.yaw = Math.PI / 2;
    this.hero.root.position.copy(HOME);
    this.hero.place(0, true);
    this.scene.add(this.hero.root);
    this.vehicles.push(this.hero);
    // player
    this.player = new Human({ skin: 0xc29a78, robe: 0xf7f4ec, hat: "kumma", beard: true, shoes: 0x2b2118 });
    this.scene.add(this.player.root);
    this.pPos.set(HOME.x - 5.5, 0, HOME.z - 4.2);
    this.pYaw = Math.PI * 0.4;
    this.camYaw = Math.PI * 0.45;
    this.setupParked();
    this.setupTraffic();
    this.flock = new Flock(14, CAMP.x + 20, CAMP.z);
    this.scene.add(this.flock.group);
    this.dust = makeDust(500);
    this.scene.add(this.dust);
    for (let i = 0; i < 6; i++) { const l = new THREE.PointLight(0xffc880, 0, 26, 1.7); this.scene.add(l); this.lampLights.push(l); }
    this.story = new Story(this);
    this.hud = this.makeHud();
    this.applySettings();
    this.atmo.setTime(this.hour, this.pPos, 0, true);
    this.bind();
    this.camera.position.set(this.pPos.x + 4, 2, this.pPos.z + 4);
    this.last = performance.now();
    const loop = (t: number) => { this.raf = requestAnimationFrame(loop); this.frame(t); };
    this.raf = requestAnimationFrame(loop);
  }

  // ------------------------------------------------------------------ setup helpers
  groundY(x: number, z: number) { return terrainH(x, z); }
  private setupParked() {
    const spots: [string, number, number, number, number][] = [
      ["modern", 44, 62.2, Math.PI / 2, 0x1e3a6b], ["old", 86, 62.2, Math.PI / 2, 0xbfb28f], ["lc", 120, 57.8, -Math.PI / 2, 0xf2f2ee],
      ["crossover", 52, 57.8, -Math.PI / 2, 0xe9e9e6], ["patrol", 38.8, -76, 0, 0xf4f4f0], ["old", 35.5, -84, Math.PI, 0x9c8b6d],
      ["pickup", 20.5, -120, 0, 0xf0f0ee], ["modern", -60, 161.8, Math.PI / 2, 0x7d8085], ["lc", 70, 157.8, -Math.PI / 2, 0x1a1a1c], ["old", 100, -37.8, -Math.PI / 2, 0xa24b3a],
    ];
    for (const [k, x, z, yaw, col] of spots) {
      const v = new Vehicle(k, col);
      v.yaw = yaw; v.root.position.set(x, 0, z); v.place(0, true);
      this.scene.add(v.root);
      const ax = Math.abs(Math.sin(yaw)) > 0.5;
      const hx = ax ? v.spec.L / 2 : v.spec.W / 2, hz = ax ? v.spec.W / 2 : v.spec.L / 2;
      this.world.addCollider({ x0: x - hx, x1: x + hx, z0: z - hz, z1: z + hz });
    }
  }
  private setupTraffic() {
    const mk = (axis: "x" | "z", c: number, dir: 1 | -1, v: number, min: number, max: number, n: number) => {
      const lane: Lane = { axis, c, dir, v, min, max };
      this.lanes.push(lane);
      for (let i = 0; i < n; i++) {
        const [kind, cols] = pick(TRAFFIC);
        const veh = new Vehicle(kind, pick(cols));
        const p = lerp(min, max, (i + rng() * 0.6) / n);
        veh.root.position.set(axis === "z" ? c : p, 0, axis === "z" ? p : c);
        veh.yaw = axis === "z" ? (dir > 0 ? 0 : Math.PI) : (dir > 0 ? Math.PI / 2 : -Math.PI / 2);
        veh.place(0, true);
        this.scene.add(veh.root);
        const vt = v * (0.88 + rng() * 0.25);
        veh.speed = vt;
        this.traffic.push({ veh, lane, v: vt, vt });
      }
    };
    mk("z", -11, 1, 21, -550, 650, 6); mk("z", -7, 1, 27, -550, 650, 6); mk("z", 7, -1, 27, -650, 550, 6); mk("z", 11, -1, 21, -650, 550, 6);
    mk("z", 28.5, 1, 9, -330, 250, 2); mk("z", 27, -1, 9, -330, 250, 2);
    mk("x", 62, 1, 8, 40, 300, 2);
  }
  makeHud(): HudState {
    return { objective: "", sub: "", prompt: "", promptKey: "E", speed: 0, gear: "P", mode: "foot", time: "", hourF: 0, toast: null, letterbox: false, menuOpen: false, items: 0, itemsTotal: 11, carrying: "", headlights: false, locked: false, fps: 60, night: 0, dist: -1, phase: 0, orderStatus: "", viewMode: "داخل السيارة", finger: 0, started: false, camMode: 0, radio: this.radio.state(), radioPanel: false, rain: 0, rpm: 0, surface: "asphalt", wet: 0 };
  }
  toast(who: string, text: string, ms = 4500) { this.toastObj = { who, text, until: this.clock + ms / 1000 }; }
  attachMinimap(c: HTMLCanvasElement | null) { this.minimap = c; }

  applySettings() {
    const s = this.settings, r = this.renderer;
    const pr = { high: 1.5, medium: 1.0, low: 0.7 }[s.quality];
    r.setPixelRatio(Math.min(window.devicePixelRatio, pr));
    r.shadowMap.enabled = s.shadows;
    const sm = s.quality === "low" ? 1536 : s.quality === "medium" ? 2048 : 4096;
    this.atmo.sun.shadow.mapSize.set(sm, sm);
    this.atmo.sun.shadow.radius = s.quality === "low" ? 1.6 : 3.2;
    this.smoke.enabled = s.particles; this.skids.mesh.visible = s.particles && s.quality !== "low";
    const u = this.post.cine.uniforms; u.uGrade.value = s.grade ? 1 : 0;
    this.atmo.sun.shadow.map?.dispose(); (this.atmo.sun.shadow as THREE.LightShadow).map = null;
    this.post.bloom.enabled = s.bloom;
    this.resize();
  }
  resize = () => {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    const pr = this.renderer.getPixelRatio();
    this.post.resize(w * pr, h * pr);
  };

  // ------------------------------------------------------------------ input
  private bind() {
    window.addEventListener("resize", this.resize);
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", (e) => { this.keys[e.code] = false; });
    window.addEventListener("blur", () => { this.keys = {}; });
    document.addEventListener("pointerlockchange", () => { this.locked = document.pointerLockElement === this.canvas; });
    window.addEventListener("mousemove", this.onMouse);
    this.canvas.addEventListener("mousedown", (e) => { this.dragging = true; this.sfx.init(); if (!this.locked && this.started && !this.story.menuOpen && !this.paused && !this.radioPanel) this.canvas.requestPointerLock?.(); e.preventDefault(); });
    window.addEventListener("mouseup", () => { this.dragging = false; });
    this.canvas.addEventListener("wheel", (e) => { this.camDist = clamp(this.camDist + e.deltaY * 0.003, 2, 9); });
  }
  private onMouse = (e: MouseEvent) => {
    if (!this.started || this.paused) return;
    if (!this.locked && !this.dragging) return;
    const dx = e.movementX || 0, dy = e.movementY || 0;
    this.lastMouse = this.clock;
    if (this.mode === "drive" && this.camMode === 0) {
      this.lookYaw = clamp(this.lookYaw - dx * 0.0026, -2.2, 2.2);
      this.lookPitch = clamp(this.lookPitch - dy * 0.0026, -0.9, 0.8);
    } else {
      this.camYaw -= dx * 0.0026;
      this.camPitch = clamp(this.camPitch + dy * 0.0026, -0.35, 1.2);
      if (this.mode === "drive") { /* chase */ }
    }
  };
  private onKeyDown = (e: KeyboardEvent) => {
    if (e.repeat) return;
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab"].includes(e.code)) e.preventDefault();
    this.keys[e.code] = true;
    this.sfx.init();
    if (!this.started) return;
    if (e.code === "Escape" && this.radioPanel) { this.toggleRadioPanel(false); return; }
    if (e.code === "KeyP" || e.code === "Escape") { this.paused = !this.paused; if (this.paused) document.exitPointerLock?.(); return; }
    if (this.paused) return;
    switch (e.code) {
      case "KeyC": if (this.mode === "drive") { this.camMode = 1 - this.camMode; this.lookYaw = 0; this.lookPitch = 0; } break;
      case "KeyL": if (this.hero) { this.hero.setHeadlights(!this.hero.headlights); this.userLights = true; } break;
      case "KeyH": this.sfx.horn(); break;
      case "KeyR": this.radio.togglePower(); this.hero.pressRadioButton(0); break;
      case "KeyU": this.radio.playPause(); this.hero.pressRadioButton(2); break;
      case "KeyN": this.radio.next(); this.hero.pressRadioButton(3); break;
      case "KeyB": this.radio.prev(); this.hero.pressRadioButton(1); break;
      case "Equal": case "NumpadAdd": this.radio.setVolume(this.radio.volume + 0.08); break;
      case "Minus": case "NumpadSubtract": this.radio.setVolume(this.radio.volume - 0.08); break;
      case "KeyJ": this.rainTarget = this.rainTarget > 0.5 ? 0 : 1; this.toast("", this.rainTarget ? "بدأ المطر — الطريق أصبح زلقاً" : "توقف المطر"); break;
      case "KeyQ": this.toggleRadioPanel(); break;
      case "BracketLeft": this.hour -= 0.25; this.atmo.setTime(this.hour, this.pPos, this.clock, true); break;
      case "BracketRight": this.hour += 0.25; this.atmo.setTime(this.hour, this.pPos, this.clock, true); break;
      case "KeyF": if (this.mode === "drive") this.exitCar(); else if (this.mode === "seated") this.story.standUp(); break;
    }
    this.story.onKey(e.code);
  };
  userLights = false;
  toggleRadioPanel(force?: boolean) {
    this.radioPanel = force ?? !this.radioPanel;
    if (this.radioPanel) document.exitPointerLock?.(); else if (this.started && !this.paused) this.canvas.requestPointerLock?.();
  }

  // ------------------------------------------------------------------ anchors
  heroDoorOut(out = new V()) { return this.hero.root.localToWorld(out.set(1.5, 0, 0.3)); }
  heroWindow(out = new V()) { return this.hero.body.localToWorld(out.set(0.86, 1.02, 0.15)); }
  heroTrunk(out = new V()) { return this.hero.body.localToWorld(out.set(0, 0, -2.75)); }

  // ------------------------------------------------------------------ enter / exit car
  enterCar() {
    if (this.mode !== "foot") return;
    this.mode = "enter"; this.seqT = 0; this.seqKind = "enter";
    this.hero.doorTarget = 1;
    this.sfx.door();
    this.enterFrom = this.pPos.clone();
  }
  exitCar() {
    if (this.mode !== "drive" || Math.abs(this.hero.speed) > 1.5) { if (this.mode === "drive") this.toast("", "أوقف السيارة أولاً."); return; }
    this.mode = "exit"; this.seqT = 0; this.seqKind = "exit";
    this.hero.doorTarget = 1; this.sfx.door();
    this.story.onExitCar();
  }
  private enterFrom = new V();
  readonly seatLocal = new V(0.37, -0.43, -0.16);
  private tmp = new V(); private tmp2 = new V(); private tmpQ = new THREE.Quaternion();

  seatDriver(h: Human, blend = 1, throttle = 0) {
    // h.root is child of hero.body
    const car = this.hero, d = car.dyn, dt = this.lastDt;
    h.root.position.copy(this.seatLocal).setY(lerp(0, -0.43, blend));
    h.root.rotation.set(0, 0, 0);
    // body reacts to the car: pushed back by acceleration, forward under braking, sideways in corners; head counter-steers and looks into the turn
    const ax = d ? d.ax : 0, ay = d ? d.ay : 0, L = this.lean;
    L.f = damp(L.f, clamp(-ax * 0.016, -0.2, 0.2), 4.5, dt);
    L.s = damp(L.s, clamp(ay * 0.011, -0.2, 0.2), 4.5, dt);
    L.yaw = damp(L.yaw, clamp(car.steer * 0.55 + (d ? clamp(d.v * 0.05, -0.3, 0.3) : 0), -0.7, 0.7), 3.2, dt);
    L.nod = damp(L.nod, clamp(ax * 0.012 + (d ? d.bumpEvent * 0.05 : 0), -0.2, 0.2), 7, dt);
    h.spine.rotation.x = -0.12 * blend + L.f * blend;
    h.spine.rotation.z = L.s * blend;
    h.spine.rotation.y = -L.yaw * 0.12 * blend;
    h.neck.rotation.set(L.nod * 0.5, L.yaw * 0.6 * blend, -L.s * 0.45 * blend);
    h.head.rotation.set(L.nod * 0.5, L.yaw * 0.3 * blend, -L.s * 0.3 * blend);
    h.hips.position.y = 0.94 + (d ? d.heave * 0.5 : 0);
    const rf = new V(0.46, 0.5 - throttle * 0.02, 0.58 - throttle * 0.03), lf = new V(0.62, 0.4, 0.42);
    if (car.pedalBrake && car.pedalBrake.rotation.x < -0.1) { rf.set(0.3, 0.48, 0.58); }
    const stand = (sx: number) => new V(sx, 0.04, 0.0).add(h.root.position);
    const tf = car.body.localToWorld(rf), tl = car.body.localToWorld(lf);
    const sr = car.body.localToWorld(stand(0.28)), sl = car.body.localToWorld(stand(0.46));
    h.stepLeg(1, sr.lerp(tf, blend), 0.05); h.stepLeg(0, sl.lerp(tl, blend), 0.05);
    this.alignFoot(h, 1, car.body, -0.25 * blend); this.alignFoot(h, 0, car.body, -0.05 * blend);
  }
  alignFoot(h: Human, legIdx: number, ref: THREE.Object3D, pitch: number) {
    const l = h.legs[legIdx];
    l.shin.updateWorldMatrix(true, false);
    const sq = new THREE.Quaternion(); l.shin.getWorldQuaternion(sq);
    const rq = new THREE.Quaternion(); ref.getWorldQuaternion(rq);
    const pq = new THREE.Quaternion().setFromAxisAngle(new V(1, 0, 0), pitch);
    l.foot.quaternion.copy(sq.invert()).multiply(rq).multiply(pq);
  }
  /**
   * Hands grip the rim: palms wrap the ring (fingers curled, thumb along it), they ride with the wheel for small
   * inputs and slide hand-over-hand around the rim at big lock – never freezing or teleporting. Eased by Human.reach blending.
   */
  handsOnWheel(h: Human) {
    const car = this.hero, spin = car.steerWheel!;
    spin.updateWorldMatrix(true, true);
    const th = spin.rotation.z, R = 0.178;
    const qS = new THREE.Quaternion(); spin.getWorldQuaternion(qS);
    const zFwd = new V(0, 0, -1).applyQuaternion(qS); // away from the driver
    for (let i = 0; i < 2; i++) {
      const base = i === 0 ? 0 : Math.PI;
      const ride = 0.95 * Math.tanh((th * 0.8) / 0.95); // how far the hand travels with the wheel
      const jitter = Math.sin(this.clock * 1.7 + i * 2.1) * 0.025 * (1 - Math.abs(car.steer)); // tiny micro-corrections
      const aw = base + ride + jitter - th; // angle in wheel-local space
      const rimLocal = new V(Math.cos(aw) * R, Math.sin(aw) * R, 0);
      const rim = spin.localToWorld(rimLocal.clone());
      const rW = new V(Math.cos(aw), Math.sin(aw), 0).applyQuaternion(qS);
      const tW = new V(-Math.sin(aw), Math.cos(aw), 0).applyQuaternion(qS);
      const f = tW.multiplyScalar(tW.y >= 0 ? 1 : -1).add(zFwd.clone().multiplyScalar(0.18)).normalize(); // finger direction
      const Y = f.clone().negate();
      const p = zFwd.clone().multiplyScalar(0.85).addScaledVector(rW, -0.5);
      const Z = p.addScaledVector(Y, -p.dot(Y)).normalize();
      const X = new V().crossVectors(Y, Z).normalize();
      const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(X, Y, Z));
      const wrist = rim.clone().addScaledVector(Z, -0.03).addScaledVector(f, -0.04);
      h.reach(i, wrist, q, 0.55);
      h.gripArm(i, 0.66 + 0.1 * Math.abs(car.steer) + (this.mode === "drive" ? 0 : 0));
    }
  }

  private updateSequence(dt: number) {
    const h = this.player, car = this.hero;
    this.seqT += dt;
    const t = this.seqT;
    if (this.seqKind === "enter") {
      const out = this.heroDoorOut();
      if (t < 0.8) {
        // walk to the door, left hand reaches for handle
        const k = clamp(t / 0.6, 0, 1);
        this.pPos.lerpVectors(this.enterFrom, out, k * k * (3 - 2 * k));
        const face = Math.atan2(car.left().x * -1, car.left().z * -1);
        this.pYaw += angDiff(this.pYaw, face) * Math.min(1, dt * 10);
        h.root.position.set(this.pPos.x, terrainH(this.pPos.x, this.pPos.z), this.pPos.z);
        h.root.rotation.y = this.pYaw;
        h.relax(); h.walk(dt, k < 1 ? 1.5 : 0);
        const handle = car.body.localToWorld(new V(0.9, 0.86, -0.4));
        h.reach(0, handle, undefined, 0.6);
        return;
      }
      if (t < 2.0 && h.root.parent !== car.body) { car.body.attach(h.root); }
      const k = clamp((t - 0.8) / 1.2, 0, 1), e = k * k * (3 - 2 * k);
      h.root.parent === car.body || car.body.attach(h.root);
      const startLocal = new V(1.55, 0, 0.3);
      const p = startLocal.clone().lerp(this.seatLocal.clone().setY(0), e);
      p.y = lerp(0, -0.43, Math.pow(e, 1.6)) + Math.sin(e * Math.PI) * 0.18;
      h.root.position.copy(p);
      h.root.rotation.y = lerp(-Math.PI / 2, 0, e);
      h.relax();
      h.spine.rotation.x = -0.12 * e + Math.sin(e * Math.PI) * 0.25;
      // legs: blend from standing to pedals
      const stand = (sx: number) => car.body.localToWorld(new V(sx, 0.03, 0).add(p.clone().setY(p.y + 0.43 * (1 - e)).multiplyScalar(1)));
      const rf = car.body.localToWorld(new V(0.46, 0.5, 0.58)), lf = car.body.localToWorld(new V(0.62, 0.4, 0.42));
      const sr = stand(p.x - 0.09), sl = stand(p.x + 0.09);
      h.stepLeg(1, sr.lerp(rf, e), 0.05); h.stepLeg(0, sl.lerp(lf, e), 0.05);
      const wheel = car.handMarks[1].getWorldPosition(new V());
      h.reach(0, e > 0.6 ? wheel : car.body.localToWorld(new V(0.9, 0.86, -0.4)), undefined, 0.6);
      if (t >= 2.0) { this.mode = "drive"; this.seqKind = ""; car.doorTarget = 0; this.sfx.door(true); this.story.onEnterCar(); this.camMode = 0; this.lookYaw = 0; this.lookPitch = 0; }
      return;
    }
    if (this.seqKind === "exit") {
      const e = clamp(t / 1.3, 0, 1), s = e * e * (3 - 2 * e);
      const p = this.seatLocal.clone().setY(0).lerp(new V(1.5, 0, 0.3), s);
      p.y = lerp(-0.43, 0, Math.min(1, s * 1.5)) + Math.sin(s * Math.PI) * 0.15;
      h.root.position.copy(p);
      h.root.rotation.y = lerp(0, -Math.PI / 2, s);
      h.relax();
      h.spine.rotation.x = -0.12 * (1 - s) + Math.sin(s * Math.PI) * 0.2;
      const rf = car.body.localToWorld(new V(0.46, 0.5, 0.58)), lf = car.body.localToWorld(new V(0.62, 0.4, 0.42));
      const gr = car.body.localToWorld(new V(p.x - 0.09, 0.03, p.z)), gl = car.body.localToWorld(new V(p.x + 0.09, 0.03, p.z));
      h.stepLeg(1, rf.lerp(gr, s), 0.05); h.stepLeg(0, lf.lerp(gl, s), 0.05);
      h.reach(0, car.body.localToWorld(new V(0.9, 0.86, -0.4)), undefined, 0.6);
      if (t >= 1.4) {
        const w = h.root.getWorldPosition(new V());
        this.scene.attach(h.root);
        this.pPos.set(w.x, 0, w.z);
        this.pYaw = car.yaw - Math.PI / 2;
        this.camYaw = this.pYaw + Math.PI;
        this.camYaw = car.yaw + Math.PI / 2 + Math.PI;
        h.head.visible = true;
        this.mode = "foot"; this.seqKind = "";
        h.root.rotation.set(0, this.pYaw, 0);
      }
    }
  }

  // ------------------------------------------------------------------ foot
  private solids(): Vehicle[] { return [this.hero, ...this.story.extraSolids()]; }
  private updateFoot(dt: number) {
    const k = this.keys, h = this.player;
    const locked = this.story.movementLocked();
    let ix = (k.KeyD ? 1 : 0) - (k.KeyA ? 1 : 0), iz = (k.KeyW ? 1 : 0) - (k.KeyS ? 1 : 0);
    if (locked) { ix = 0; iz = 0; }
    if (k.ArrowLeft) this.camYaw += dt * 1.8; if (k.ArrowRight) this.camYaw -= dt * 1.8;
    const f = this.tmp.set(Math.sin(this.camYaw), 0, Math.cos(this.camYaw)), l = this.tmp2.set(Math.cos(this.camYaw), 0, -Math.sin(this.camYaw));
    const dir = new V().addScaledVector(f, iz).addScaledVector(l, -ix);
    const run = k.ShiftLeft || k.ShiftRight;
    let sp = 0;
    if (dir.lengthSq() > 0.01) {
      dir.normalize();
      sp = (run ? 4.8 : 1.9) * (this.story.carrying ? 0.8 : 1);
      this.pPos.addScaledVector(dir, sp * dt);
      const target = Math.atan2(dir.x, dir.z);
      this.pYaw += angDiff(this.pYaw, target) * Math.min(1, dt * 11);
    }
    // collisions
    this.world.resolve(this.pPos, 0.36);
    for (const v of this.solids()) {
      const R = v.spec.W / 2 + 0.34;
      for (const oz of [-1.4, 0, 1.4]) {
        const c = this.tmp.set(0, 0, oz); v.root.localToWorld(c);
        const dx = this.pPos.x - c.x, dz = this.pPos.z - c.z, d = Math.hypot(dx, dz);
        if (d < R && d > 0.001 && Math.abs(this.pPos.y - c.y) < 3) { this.pPos.x += (dx / d) * (R - d); this.pPos.z += (dz / d) * (R - d); }
      }
    }
    h.root.position.set(this.pPos.x, terrainH(this.pPos.x, this.pPos.z), this.pPos.z);
    this.tmpQ.setFromAxisAngle(new V(0, 1, 0), this.pYaw);
    h.root.quaternion.slerp(this.tmpQ, 1 - Math.exp(-14 * dt));
    h.relax();
    h.walk(dt, sp);
    h.standPose();
    if (this.hero.doorOpen > 0.5 && this.hero.doorTarget === 1 && this.pPos.distanceTo(this.hero.pos) > 4.5) { this.hero.doorTarget = 0; this.sfx.door(true); }
  }

  // ------------------------------------------------------------------ driving
  /** what the tyres are rolling on: grip (mu) and rolling resistance */
  surfaceAt(x: number, z: number): Surface {
    for (const r of this.world.roads) if (x > r.x0 && x < r.x1 && z > r.z0 && z < r.z1) {
      if (r.kind === "track") return { mu: 0.74, rr: 0.04, kind: "track" };
      return { mu: 1.08, rr: 0.015, kind: "asphalt" };
    }
    return { mu: 0.6, rr: 0.085, kind: "sand" };
  }
  private surf: Surface = { mu: 1, rr: 0.015, kind: "asphalt" };
  private driveHero(dt: number, active: boolean) {
    const c = this.hero, k = this.keys, d = c.dyn!;
    const locked = !active || this.story.movementLocked();
    const thr = !locked && (k.KeyW || k.ArrowUp) ? 1 : 0, brk = !locked && (k.KeyS || k.ArrowDown) ? 1 : 0;
    const hb = !!(!locked && k.Space);
    const st = locked ? 0 : (k.KeyA || k.ArrowLeft ? 1 : 0) - (k.KeyD || k.ArrowRight ? 1 : 0);
    // steering rate drops with speed (heavier at speed) and self-centres faster when released
    const rate = st === 0 ? 6 + Math.min(5, Math.abs(d.u) * 0.15) : 4.6 / (1 + Math.abs(d.u) / 40);
    c.steer = damp(c.steer, st, rate, dt);
    const surf = this.surf = this.surfaceAt(c.pos.x, c.pos.z);
    const sp0 = d.u;
    d.step(dt, { L: c.spec.L, axF: c.spec.axF, axR: c.spec.axR, track: c.spec.track, wr: c.spec.wr }, { thr, brk, hb, steer: c.steer, locked }, surf, this.wet, c.lastPitch,
      (x, z) => roadBump(x, z, this.surfaceAt(x, z).kind), c.pos.x, c.pos.z, c.yaw);
    // integrate pose from the body-frame velocity
    c.yaw += d.r * dt;
    const fwd = c.forward(this.tmp), lf = c.left(this.tmp2);
    c.pos.x += (fwd.x * d.u + lf.x * d.v) * dt; c.pos.z += (fwd.z * d.u + lf.z * d.v) * dt;
    // ---- collisions with the world (walls, poles, parked cars): impulse with restitution + yaw kick from the contact point
    const hit = (n: THREE.Vector3, oz: number, other?: { vx: number; vz: number }) => {
      const f2 = c.forward(new V()), l2 = c.left(new V());
      const ox = other?.vx ?? 0, oz2 = other?.vz ?? 0;
      const vx = f2.x * d.u + l2.x * d.v - ox, vz = f2.z * d.u + l2.z * d.v - oz2;
      const vn = vx * n.x + vz * n.z;
      if (vn >= 0) return false;
      const e = 0.2, imp = -(1 + e) * vn * (other ? 0.7 : 1);
      let nvx = vx + imp * n.x, nvz = vz + imp * n.z;
      const tn = nvx * n.x + nvz * n.z; // keep tangent (scrape) but lose some to friction
      nvx = tn * n.x + (nvx - tn * n.x) * 0.9; nvz = tn * n.z + (nvz - tn * n.z) * 0.9;
      nvx += ox; nvz += oz2;
      d.u = nvx * f2.x + nvz * f2.z; d.v = nvx * l2.x + nvz * l2.z;
      d.r += oz * (n.x * l2.x + n.z * l2.z) * -vn * 0.1;
      const power = -vn;
      if (power > 2.5) {
        this.sfx.crash(power / 14); this.shake = Math.max(this.shake, Math.min(1, power / 12));
        const cp = c.root.localToWorld(new V(0, 0.5, oz)); this.sparks.burst(cp, Math.min(40, Math.floor(power * 3)), 4 + power * 0.4);
        for (let q = 0; q < 6; q++) this.smoke.emit(cp, new V((Math.random() - 0.5) * 2, Math.random() * 1.5, (Math.random() - 0.5) * 2), 0.4, 1.6, 0.35, 1.8, [0.65, 0.62, 0.56], 0.3);
      } else if (power > 0.6) this.sfx.scrape(power);
      return true;
    };
    for (const oz of [-1.4, 0, 1.4]) {
      const wp = c.root.localToWorld(new V(0, 0, oz));
      const before = wp.clone();
      const n = new V();
      if (this.world.resolve(wp, c.spec.W / 2 + 0.08, n)) {
        c.pos.x += wp.x - before.x; c.pos.z += wp.z - before.z;
        hit(n, oz);
      }
    }
    const others = [...this.traffic.map((t) => t.veh), ...this.story.extraSolids().filter((v) => v !== c)];
    for (const o of others) {
      const dd0 = o.pos.distanceTo(c.pos);
      if (dd0 > 7) continue;
      const of = o.forward(new V());
      for (const oz of [-1.3, 0, 1.3]) for (const oz2 of [-1.3, 0, 1.3]) {
        const p1 = c.root.localToWorld(new V(0, 0, oz)), p2 = o.root.localToWorld(new V(0, 0, oz2));
        const dx = p1.x - p2.x, dz = p1.z - p2.z, dd = Math.hypot(dx, dz), R = c.spec.W / 2 + o.spec.W / 2 + 0.05;
        if (dd < R && dd > 0.001) {
          c.pos.x += (dx / dd) * (R - dd) * 0.5; c.pos.z += (dz / dd) * (R - dd) * 0.5;
          hit(new V(dx / dd, 0, dz / dd), oz, { vx: of.x * o.speed, vz: of.z * o.speed });
        }
      }
    }
    // ---- outputs used by the rest of the game (HUD, camera, story, audio)
    c.speed = d.u; c.accel = d.ax; c.latAcc = d.ay;
    c.rpm = d.engRpm / 8000;
    this.gearStr = d.gearStr;
    c.braking = brk > 0 && sp0 > 0.5;
    c.place(dt);
    // pedals, dashboard
    if (c.pedalGas) c.pedalGas.rotation.x = -thr * 0.25;
    if (c.pedalBrake) c.pedalBrake.rotation.x = -(brk || hb ? 1 : 0) * 0.25;
    if (c.windowTarget === 1 && Math.abs(c.speed) > 5 && this.story.windowAutoUp()) c.windowTarget = 0;
    this.thrAudio = damp(this.thrAudio, thr, 8, dt);
    if (active) this.sfx.engine(c.rpm, this.thrAudio, Math.abs(c.speed) * 3.6 / 1.0 * 0.28);
    else this.sfx.engineOff();
    this.driveBrake = brk > 0.5 || hb;
  }
  private driveBrake = false;
  gearStr = "N";

  // ------------------------------------------------------------------ traffic
  private updateTraffic(dt: number) {
    const hero = this.hero;
    for (const t of this.traffic) {
      const L = t.lane, v = t.veh;
      const p = L.axis === "z" ? v.pos.z : v.pos.x;
      let gap = 1e9;
      for (const o of this.traffic) {
        if (o === t || o.lane !== L) continue;
        const po = L.axis === "z" ? o.veh.pos.z : o.veh.pos.x;
        const d = (po - p) * L.dir; if (d > 0 && d < gap) gap = d;
      }
      // hero in lane?
      for (const o of [hero, ...this.story.extraSolids()]) {
        const lat = L.axis === "z" ? Math.abs(o.pos.x - L.c) : Math.abs(o.pos.z - L.c);
        const po = L.axis === "z" ? o.pos.z : o.pos.x;
        const d = (po - p) * L.dir;
        if (lat < 2.1 && d > 0 && d < gap) gap = d;
      }
      const target = Math.min(t.vt, Math.max(0, (gap - 9) * 1.2));
      const acc = target > t.v ? 3 : 9;
      t.v += clamp(target - t.v, -acc * dt, acc * dt);
      v.speed = t.v;
      const np = p + t.v * dt * L.dir;
      let q = np;
      const pl = L.axis === "z" ? this.pPos.z : this.pPos.x;
      const ref = this.mode === "drive" ? (L.axis === "z" ? hero.pos.z : hero.pos.x) : pl;
      if (L.c === -11 || L.c === -7 || L.c === 7 || L.c === 11) {
        if ((np - ref) * L.dir > 560) q = ref - L.dir * (540 + rng() * 80);
      } else if (np > L.max || np < L.min) q = L.dir > 0 ? L.min : L.max;
      if (L.axis === "z") v.root.position.set(L.c, 0, q); else v.root.position.set(q, 0, L.c);
      v.accel = target - t.v; v.steer = 0;
      v.place(dt, q !== np);
      v.animate(dt);
      v.body.rotation.x = clamp(-(target - t.v) * 0.004, -0.04, 0.04);
      // cull heavy animation work far away
      v.root.visible = Math.abs(v.pos.x - this.camera.position.x) < 900 && Math.abs(v.pos.z - this.camera.position.z) < 900;
    }
  }

  // ------------------------------------------------------------------ particles, skids, rain, light shafts, audio mix
  private tmpC = new THREE.Color();
  private updateEffects(dt: number) {
    const c = this.hero, d = c.dyn!, S = this.settings, sp = Math.abs(d.u), night = this.atmo.night;
    const q = S.quality === "low" ? 0.45 : S.quality === "medium" ? 0.75 : 1;
    // weather: rain fades in/out, road gets wet slowly and dries slowly
    this.rainAmt = damp(this.rainAmt, this.rainTarget, 0.35, dt);
    this.wet = clamp(this.wet + (this.rainAmt > 0.15 ? dt * 0.05 * this.rainAmt : -dt * 0.012), 0, 1);
    this.atmo.rain = this.rainAmt * (S.rain ? 1 : 0);
    this.world.setWet(this.wet * (S.rain ? 1 : 0.0));
    // particle ambient light colour (sun-lit by day, dark at night)
    const dayK = clamp(this.atmo.elev * 3 + 0.3, 0.1, 1);
    this.partLight.copy(this.atmo.sunColor).multiplyScalar(0.55 * dayK).addScalar(0.28 * dayK + 0.05);
    this.rainFx.amount = this.rainAmt * (S.rain ? 1 : 0);
    this.rainFx.update(this.clock, this.camera.position, this.tmpC.copy(this.partLight).multiplyScalar(1.2));
    // wheel contact points
    const sp2 = c.spec, wl: [number, number][] = [[sp2.track / 2, sp2.axF], [-sp2.track / 2, sp2.axF], [sp2.track / 2, sp2.axR], [-sp2.track / 2, sp2.axR]];
    const W = wl.map(([x, z]) => { const p = c.body.localToWorld(new V(x, 0, z)); p.y = terrainH(p.x, p.z) + 0.04; return p; });
    const kind = this.surf.kind, asph = kind === "asphalt";
    const sF = Math.max(clamp(Math.abs(d.slipF) / 0.22 - 0.6, 0, 1) * (sp > 5 ? 1 : 0), clamp(d.lock, 0, 1) * (sp > 3 ? 1 : 0), clamp(d.spin, 0, 1));
    const sR = Math.max(clamp(Math.abs(d.slipR) / 0.2 - 0.5, 0, 1) * (sp > 4 ? 1 : 0), clamp(d.lock, 0, 1) * (sp > 3 ? 1 : 0));
    const per = [sF, sF, sR, sR];
    const fwd = c.forward(new V()), vel = new V().copy(fwd).multiplyScalar(d.u).addScaledVector(c.left(new V()), d.v);
    for (let i = 0; i < 4; i++) {
      const sl = per[i];
      this.skids.add(i, W[i], asph && sl > 0.32, sl, 0.1);
      let rate = 0, col: number[] = [0.85, 0.85, 0.87], size = 1.5, alpha = 0.34;
      if (asph) rate = sl * 46 * q; else { rate = clamp(sp / 16, 0, 1) * (i >= 2 ? 1 : 0.55) * (kind === "sand" ? 40 : 24) * q + sl * 40 * q; col = [0.82, 0.69, 0.5]; size = 2.2; alpha = kind === "sand" ? 0.3 : 0.22; }
      this.acc.smoke += rate * dt;
      while (this.acc.smoke >= 1) {
        this.acc.smoke -= 1;
        const p = W[i].clone().add(new V((Math.random() - 0.5) * 0.3, 0.05, (Math.random() - 0.5) * 0.3));
        const v = vel.clone().multiplyScalar(0.18).add(new V((Math.random() - 0.5) * 0.8, 0.3 + Math.random() * 0.5, (Math.random() - 0.5) * 0.8));
        this.smoke.emit(p, v, 0.3, size * (0.8 + Math.random() * 0.5), alpha, 1.4 + Math.random() * 1.0, col, 0.35);
      }
      if (asph && this.wet > 0.35 && sp > 9 && i >= 2) { // tyre spray
        this.acc.spray += clamp(sp / 22, 0, 1) * this.wet * 22 * q * dt;
        while (this.acc.spray >= 1) { this.acc.spray -= 1; this.smoke.emit(W[i].clone().add(new V(0, 0.1, 0)), vel.clone().multiplyScalar(0.3).add(new V((Math.random() - 0.5) * 1.5, 0.9, (Math.random() - 0.5) * 1.5)), 0.3, 1.3, 0.14, 0.9, [0.9, 0.93, 0.97], 0.2); }
      }
    }
    // exhaust (more visible when cold / on throttle)
    if (this.hero.speed !== undefined && this.started) {
      this.acc.exh += (3 + this.thrAudio * 12) * q * dt;
      while (this.acc.exh >= 1) {
        this.acc.exh -= 1;
        const p = c.body.localToWorld(new V(0.45, 0.33, -sp2.L / 2 - 0.05));
        this.smoke.emit(p, fwd.clone().multiplyScalar(-1.4 - this.thrAudio).add(new V((Math.random() - 0.5) * 0.3, 0.25, (Math.random() - 0.5) * 0.3)), 0.07, 0.5, 0.09 + this.thrAudio * 0.12, 1.0, [0.72, 0.72, 0.74], 0.25);
      }
    }
    this.smoke.update(dt, this.camera.fov, this.renderer.domElement.height, this.partLight);
    this.sparks.update(dt); this.skids.update(dt);
    // volumetric headlight beams
    const on = this.hero.headlights && S.quality !== "low";
    this.cones.set(on ? 0.05 + 0.3 * night + 0.32 * this.rainAmt * (S.rain ? 1 : 0) + clamp(sp / 80, 0, 0.04) : 0);
    // ---- audio mix: tyres, surface, rain, positional traffic, cabin openness
    const cabinTarget = this.mode === "drive" ? Math.max(this.hero.windowDown, this.hero.doorOpen, this.camMode === 1 ? 0.7 : 0) : 1;
    this.cabinOpenS = damp(this.cabinOpenS, cabinTarget, 3, dt);
    this.sfx.cabinOpen = this.cabinOpenS;
    const skidLevel = Math.max(sF * 0.8, sR);
    const bsq = this.driveBrake && sp > 1.2 && sp < 9 ? 1 : 0;
    if (this.mode === "drive") this.sfx.road(sp, skidLevel, kind, this.wet, bsq, this.rainAmt * (S.rain ? 1 : 0));
    else this.sfx.road(0, 0, kind, 0, 0, this.rainAmt * (S.rain ? 1 : 0));
    if (d.bumpEvent > 0.3 && sp > 2.5 && this.mode === "drive") { this.sfx.bump(d.bumpEvent); this.shake = Math.max(this.shake, Math.min(0.25, d.bumpEvent * 0.12)); }
    const cam = this.camera.position;
    this.camVel.copy(cam).sub(this.prevCamPos).divideScalar(Math.max(dt, 1e-3)); this.prevCamPos.copy(cam);
    const camFwd = new V(0, 0, -1).applyQuaternion(this.camera.quaternion);
    this.sfx.listener(cam.x, cam.y, cam.z, camFwd.x, camFwd.y, camFwd.z);
    this.sfx.traffic(this.traffic.filter((t) => t.veh.root.visible).map((t) => { const f = t.veh.forward(new V()); return { x: t.veh.pos.x, y: t.veh.pos.y, z: t.veh.pos.z, vx: f.x * t.v, vz: f.z * t.v, speed: t.v }; }), { x: cam.x, y: cam.y, z: cam.z, vx: Math.min(60, Math.max(-60, this.camVel.x)), vz: Math.min(60, Math.max(-60, this.camVel.z)) });
    // ---- radio: muffled / quieter outside the cabin, dash screen + knobs follow the real state
    this.radio.setCabin(this.cabinOpenS, cam.distanceTo(this.hero.pos));
    this.radioT -= dt;
    if (this.radioT <= 0) {
      this.radioT = 0.2;
      const rs = this.radio.state();
      this.hero.drawRadio({ on: rs.on, title: rs.loading ? "جارٍ تجهيز الأغنية…" : rs.title, artist: rs.artist, vol: rs.vol, playing: rs.playing, pos: rs.pos, dur: rs.dur, index: rs.index, count: rs.count });
    }
    const hu = this.hero.headUnit;
    if (hu) { hu.knobVol.rotation.z = damp(hu.knobVol.rotation.z, (this.radio.volume - 0.5) * 5, 10, dt); hu.knobTune.rotation.z = damp(hu.knobTune.rotation.z, this.radio.index * 0.7, 4, dt); }
    // cinematic grade follows time of day & weather
    const u = this.post.cine.uniforms, gold = 1 - smooth(0.05, 0.5, this.atmo.elev), rn = this.rainAmt * (S.rain ? 1 : 0);
    u.uHighTint.value.setRGB(1.03 + 0.07 * gold - 0.07 * rn, 1.0 - 0.02 * gold, 0.9 - 0.1 * gold + 0.08 * rn);
    u.uShadowTint.value.setRGB(0.88 + 0.05 * night, 0.98, 1.07 + 0.05 * night);
    u.uSat.value = 1.14 - 0.22 * rn + 0.06 * gold; u.uCon.value = 1.04 + 0.05 * night;
  }

  // ------------------------------------------------------------------ camera
  private updateCamera(dt: number) {
    const cam = this.camera, car = this.hero;
    let targetFov = 60;
    const cutCam = this.cut ?? this.story.cutCam();
    if (cutCam) {
      cam.position.lerp(cutCam.pos, 1 - Math.exp(-4 * dt));
      this.tmp.copy(cutCam.look);
      const m = new THREE.Matrix4().lookAt(cam.position, this.tmp, new V(0, 1, 0));
      this.tmpQ.setFromRotationMatrix(m);
      cam.quaternion.slerp(this.tmpQ, 1 - Math.exp(-5 * dt));
      targetFov = cutCam.fov;
    } else if (this.mode === "drive" && this.camMode === 0 || (this.mode === "enter" && this.seqT > 1.4)) {
      const eye = car.eye.getWorldPosition(this.tmp);
      const blend = this.mode === "enter" ? clamp((this.seqT - 1.4) / 0.6, 0, 1) : 1;
      if (blend < 1) { cam.position.lerp(eye, blend * blend); } else cam.position.copy(eye);
      // free-look recentre when idle & moving
      if (this.clock - this.lastMouse > 1.5 && Math.abs(car.speed) > 3 && !this.story.cockpitFree()) { this.lookYaw = damp(this.lookYaw, 0, 1.5, dt); this.lookPitch = damp(this.lookPitch, 0, 1.5, dt); }
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(this.lookPitch, this.lookYaw, 0, "YXZ"));
      car.body.getWorldQuaternion(this.tmpQ);
      this.tmpQ.multiply(new THREE.Quaternion().setFromAxisAngle(new V(0, 1, 0), Math.PI)).multiply(q);
      if (blend < 1) cam.quaternion.slerp(this.tmpQ, blend * 0.5); else cam.quaternion.copy(this.tmpQ);
      targetFov = 66 + clamp(Math.abs(car.speed) / 40, 0, 1) * 9;
    } else if (this.mode === "drive" || this.mode === "enter" || this.mode === "exit") {
      // chase
      const target = car.pos.clone().add(new V(0, 1.4, 0));
      if (this.mode === "drive" && this.clock - this.lastMouse > 1.5) this.camYaw += angDiff(this.camYaw, car.yaw + Math.PI) * Math.min(1, dt * 1.6);
      const dist = this.camDist + 3 + Math.abs(car.speed) * 0.04;
      const pos = target.clone().add(new V(Math.sin(this.camYaw) * dist * Math.cos(this.camPitch * 0.7), dist * Math.sin(0.25 + this.camPitch * 0.6), Math.cos(this.camYaw) * dist * Math.cos(this.camPitch * 0.7)));
      pos.y = Math.max(pos.y, terrainH(pos.x, pos.z) + 0.8);
      cam.position.lerp(pos, 1 - Math.exp(-9 * dt));
      const m = new THREE.Matrix4().lookAt(cam.position, target, new V(0, 1, 0));
      this.tmpQ.setFromRotationMatrix(m);
      cam.quaternion.slerp(this.tmpQ, 1 - Math.exp(-12 * dt));
      targetFov = 58 + clamp(Math.abs(car.speed) / 40, 0, 1) * 12;
    } else {
      // third person on foot / seated
      const seated = this.mode === "seated";
      const target = this.player.root.position.clone().add(new V(0, seated ? 1.15 : 1.5, 0));
      const dist = seated ? this.camDist * 0.8 : this.camDist;
      const cp = Math.cos(this.camPitch);
      const pos = target.clone().add(new V(-Math.sin(this.camYaw) * dist * cp, Math.sin(this.camPitch) * dist, -Math.cos(this.camYaw) * dist * cp));
      pos.y = Math.max(pos.y, terrainH(pos.x, pos.z) + 0.35);
      // keep camera outside of solid colliders
      this.world.resolve(pos, 0.4);
      cam.position.lerp(pos, 1 - Math.exp(-14 * dt));
      const m = new THREE.Matrix4().lookAt(cam.position, target.clone().add(new V(-Math.sin(this.camYaw) * 0.0, 0, 0)), new V(0, 1, 0));
      this.tmpQ.setFromRotationMatrix(m);
      cam.quaternion.slerp(this.tmpQ, 1 - Math.exp(-18 * dt));
      targetFov = 58;
    }
    if (this.shake > 0.01) {
      cam.position.x += (Math.random() - 0.5) * this.shake * 0.08; cam.position.y += (Math.random() - 0.5) * this.shake * 0.08;
      this.shake *= Math.exp(-6 * dt);
    }
    this.fov = damp(this.fov, targetFov, 4, dt);
    cam.fov = this.fov; cam.updateProjectionMatrix();
    // motion blur terms: radial from speed, pan from camera angular velocity (quaternion delta)
    const dq = this.prevCamQ.clone().invert().multiply(cam.quaternion);
    const ang = new V(dq.x, dq.y, dq.z).multiplyScalar(2);
    const k = 1 / Math.max(dt, 0.008) / 60;
    this.panX = damp(this.panX, clamp(ang.y * 1.2 * k, -0.06, 0.06), 20, dt);
    this.panY = damp(this.panY, clamp(-ang.x * 1.2 * k, -0.06, 0.06), 20, dt);
    this.prevCamQ.copy(cam.quaternion);
    const sp = this.mode === "drive" ? Math.abs(car.speed) : 0;
    const u = this.post.cine.uniforms;
    u.uRadial.value = this.settings.motionBlur ? clamp((sp - 8) / 40, 0, 1) * 0.07 : 0;
    u.uPan.value.set(this.settings.motionBlur ? this.panX : 0, this.settings.motionBlur ? this.panY : 0);
    u.uBlur.value = this.settings.motionBlur ? 1 : 0;
    // god rays
    const sd = this.atmo.sunDir;
    const sp3 = cam.position.clone().addScaledVector(sd, 1000).project(cam);
    const camFwd = new V(0, 0, -1).applyQuaternion(cam.quaternion);
    const vis = clamp(camFwd.dot(sd) * 3 + 0.5, 0, 1);
    u.uSun.value.set(sp3.x * 0.5 + 0.5, sp3.y * 0.5 + 0.5);
    u.uGod.value = this.settings.godRays ? vis * clamp(this.atmo.elev * 6 + 0.9, 0, 1) * 0.14 : 0;
    u.uSunColor.value.copy(this.atmo.sunColor);
    u.uTime.value = this.clock % 10;
  }

  // ------------------------------------------------------------------ minimap
  private drawMinimap() {
    const cv = this.minimap; if (!cv) return;
    const c = cv.getContext("2d")!, W = cv.width, H = cv.height, R = 170;
    const center = this.mode === "drive" ? this.hero.pos : this.pPos;
    const heading = this.mode === "drive" ? this.hero.yaw : this.camYaw;
    c.save(); c.clearRect(0, 0, W, H);
    c.beginPath(); c.arc(W / 2, H / 2, W / 2 - 2, 0, Math.PI * 2); c.clip();
    c.fillStyle = "#1c2128"; c.fillRect(0, 0, W, H);
    c.translate(W / 2, H / 2); c.rotate(Math.PI + heading); // heading-up
    const s = (W / 2) / R;
    c.scale(s, s);
    c.translate(-center.x, -center.z);
    c.fillStyle = "#2c333c";
    for (const l of this.world.lots) { if (Math.abs(l.x0 - center.x) < R * 1.5 && Math.abs(l.z0 - center.z) < R * 1.5) c.fillRect(l.x0, l.z0, l.x1 - l.x0, l.z1 - l.z0); }
    if (center.x < -120) { c.fillStyle = "#3a3326"; c.fillRect(-1200, center.z - R * 2, 1080, R * 4); }
    for (const r of this.world.roads) {
      c.fillStyle = r.kind === "main" ? "#9aa3ad" : r.kind === "track" ? "#8a7550" : r.kind === "lot" ? "#555" : "#6c7480";
      c.fillRect(r.x0, r.z0, r.x1 - r.x0, r.z1 - r.z0);
    }
    const wp = this.story.waypoint();
    if (wp) {
      c.fillStyle = "#ffcf4a"; c.strokeStyle = "#000"; c.lineWidth = 2 / s;
      let dx = wp.x - center.x, dz = wp.z - center.z; const d = Math.hypot(dx, dz), max = R * 0.9;
      if (d > max) { dx = (dx / d) * max; dz = (dz / d) * max; }
      c.beginPath(); c.arc(center.x + dx, center.z + dz, 7 / s * 1.2, 0, Math.PI * 2); c.fill(); c.stroke();
    }
    c.fillStyle = "#4aa3ff";
    c.save(); c.translate(this.hero.pos.x, this.hero.pos.z); c.rotate(-this.hero.yaw); c.beginPath(); c.moveTo(0, 5); c.lineTo(-3, -4); c.lineTo(3, -4); c.closePath(); c.fill(); c.restore();
    c.restore();
    c.save(); c.translate(W / 2, H / 2);
    c.fillStyle = "#fff"; c.strokeStyle = "#000"; c.beginPath(); c.moveTo(0, -9); c.lineTo(-6, 7); c.lineTo(6, 7); c.closePath(); c.fill(); c.stroke();
    c.restore();
  }

  // ------------------------------------------------------------------ main loop
  start() { this.started = true; this.sfx.init(); this.canvas.requestPointerLock?.(); this.story.begin(); }
  private frame(now: number) {
    let dt = clamp((now - this.last) / 1000, 0.0005, 0.05);
    this.last = now; this.lastDt = Math.max(dt, 0.001);
    this.player.dt = this.lastDt; this.player.smooth = this.mode === "drive";
    this.frames++; this.fpsT += dt; if (this.fpsT > 0.5) { this.fps = Math.round(this.frames / this.fpsT); this.frames = 0; this.fpsT = 0; }
    if (this.paused) { this.render(); this.emitHud(dt); return; }
    this.clock += dt;
    // time of day
    if (this.started) this.hour += (dt * 0.42 * this.settings.timeScale) / 60;
    if (this.hour >= 24) this.hour -= 24;
    const focus = this.mode === "drive" ? this.hero.pos : this.pPos;
    this.atmo.setTime(this.hour, this.snapFocus(focus), this.clock);
    const night = this.atmo.night;
    this.world.update(night, this.clock);
    lampShared.head.emissiveIntensity = 0.2 + night * 5; lampShared.tail.emissiveIntensity = 0.3 + night * 1.5;
    if (!this.userLights) this.hero.setHeadlights(night > 0.3);
    for (const s of this.hero.spots) s.intensity = this.hero.headlights ? 70 + night * 120 : 0;
    this.hero.tailMat.emissiveIntensity = this.hero.braking ? 7 : this.hero.headlights ? 1.8 : 0.25;

    // gameplay
    if (this.started) {
      if (this.mode === "foot") this.updateFoot(dt);
      else if (this.mode === "enter" || this.mode === "exit") this.updateSequence(dt);
      if (this.mode === "drive") {
        this.driveHero(dt, true);
        this.seatDriver(this.player, 1, this.keys.KeyW ? 1 : 0);
        this.player.head.visible = this.camMode !== 0 || !!this.cut || !!this.story.cutCam();
        this.story.driverArms(this.player);
        this.player.updateFingers();
      } else {
        this.driveHero(dt, false);
        if (this.mode === "enter" || this.mode === "exit") this.player.head.visible = true;
      }
      if (this.mode === "enter" && this.seqT > 1.4) this.player.head.visible = false;
      if (this.mode === "seated") this.story.updateSeated(dt);
      this.story.update(dt);
    } else {
      this.driveHero(dt, false);
      // title screen: slow orbit camera
      this.camYaw += dt * 0.07;
      this.player.root.position.set(this.pPos.x, 0, this.pPos.z); this.player.root.rotation.y = this.pYaw;
      this.player.relax();
    }
    this.hero.animate(dt);
    this.updateTraffic(dt);
    this.story.updateNPCs(dt);
    this.flock.update(this.clock, dt);
    // dust motes follow camera
    this.dust.position.set(this.camera.position.x, terrainH(this.camera.position.x, this.camera.position.z), this.camera.position.z);
    (this.dust.material as THREE.PointsMaterial).opacity = 0.55 * (1 - night) * clamp(this.atmo.elev * 4, 0.2, 1);
    // street lamp point lights
    this.lampT -= dt;
    if (this.lampT <= 0) {
      this.lampT = 0.4;
      const c = this.camera.position;
      const sorted = this.world.lamps.map((p: THREE.Vector3) => ({ p, d: (p.x - c.x) ** 2 + (p.z - c.z) ** 2 })).sort((a, b) => a.d - b.d).slice(0, this.lampLights.length);
      sorted.forEach((s, i) => this.lampLights[i].position.copy(s.p));
    }
    for (const l of this.lampLights) l.intensity = damp(l.intensity, night * (this.settings.quality === "low" ? 0 : 26), 3, dt);

    this.updateCamera(dt);
    this.updateEffects(dt);
    // camera shadow focus following
    if (this.mode === "drive") this.atmo.sun.position.set(0, 0, 0);
    this.render();
    this.mmT -= dt; if (this.mmT < 0) { this.mmT = 0.08; this.drawMinimap(); }
    this.emitHud(dt);
  }
  private snapFocus(p: THREE.Vector3) { return this.tmp.set(Math.round(p.x / 8) * 8, 0, Math.round(p.z / 8) * 8).clone(); }
  private render() { this.post.render(); }

  private emitHud(dt: number) {
    this.hudT -= dt;
    if (this.hudT > 0) return;
    this.hudT = 0.08;
    const h = Math.floor(this.hour), m = Math.floor((this.hour - h) * 60);
    const ampm = h >= 12 ? "م" : "ص", h12 = ((h + 11) % 12) + 1;
    const st = this.story;
    const wp = st.waypoint();
    const origin = this.mode === "drive" ? this.hero.pos : this.pPos;
    this.prompt = ""; this.promptKey = "E";
    if (this.started && !this.paused) { const p = st.prompt(); this.prompt = p.text; this.promptKey = p.key; }
    const toast = this.toastObj && this.toastObj.until > this.clock ? { who: this.toastObj.who, text: this.toastObj.text } : null;
    this.hud = {
      radio: this.radio.state(), radioPanel: this.radioPanel, rain: this.rainAmt, rpm: Math.round(this.hero.dyn?.engRpm ?? 0), surface: this.surf.kind, wet: this.wet,
      objective: st.objective, sub: st.sub, prompt: this.prompt, promptKey: this.promptKey, speed: Math.round(Math.abs(this.hero.speed) * 3.6), gear: this.gearStr, mode: this.mode,
      time: `${h12}:${String(m).padStart(2, "0")} ${ampm}`, hourF: this.hour, toast, letterbox: !!(this.cut || st.cutCam()), menuOpen: st.menuOpen, items: st.itemsPlaced, itemsTotal: st.itemsTotal,
      carrying: st.carrying ? st.carrying.label : "", headlights: this.hero.headlights, locked: this.locked, fps: this.fps, night: this.atmo.night,
      dist: wp ? Math.round(Math.hypot(wp.x - origin.x, wp.z - origin.z)) : -1, phase: st.phase, orderStatus: st.orderStatus, viewMode: this.camMode === 0 ? "داخل السيارة" : "من الخارج", finger: this.fingers,
      started: this.started, camMode: this.camMode,
    };
    this.onHud(this.hud);
  }
  dispose() { this.radio.audio.pause(); cancelAnimationFrame(this.raf); window.removeEventListener("resize", this.resize); window.removeEventListener("keydown", this.onKeyDown); window.removeEventListener("mousemove", this.onMouse); this.renderer.dispose(); }
}
export { KUKH, rr };
