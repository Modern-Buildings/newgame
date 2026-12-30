import { clamp, fbm } from "./util";

/**
 * Arcade-sim vehicle dynamics for the hero car.
 *  - planar bicycle model with slip-angle tyres (Pacejka-style magic curve) + friction circle
 *  - longitudinal weight transfer (squat / dive), lateral load transfer (roll)
 *  - automatic gearbox with torque curve, rev limiter, engine braking, FWD wheel-spin
 *  - handbrake that unloads rear grip (drift), surface friction (asphalt / dirt / sand / wet)
 *  - 4-corner spring/damper suspension driven by road bumps (heave, pitch, roll)
 */
export interface Surface { mu: number; rr: number; kind: "asphalt" | "track" | "sand" }
export interface DynInput { thr: number; brk: number; hb: boolean; steer: number; locked: boolean }
export interface CarGeom { L: number; axF: number; axR: number; track: number; wr: number }

const G = 9.81;
const RATIOS = [0, 3.55, 2.05, 1.42, 1.07, 0.84];
const REV = 3.4, FINAL = 3.9;

/** deterministic road roughness (metres). Small on asphalt, big on sand; expansion joints on the highway. */
export function roadBump(x: number, z: number, kind: Surface["kind"]): number {
  if (kind === "asphalt") {
    const joint = Math.exp(-Math.pow(((z % 24) + 24) % 24 / 0.22, 2)) * 0.014 * (Math.abs(x) < 14 ? 1 : 0);
    const patch = (fbm(x * 0.55 + 7, z * 0.55, 3) - 0.5) * 0.02;
    // sparse speed humps on the side streets
    const hump = Math.abs(x) > 14 ? Math.max(0, 1 - Math.abs(((z + 37) % 90) - 45) / 1.6) * 0.05 * (fbm(Math.floor((z + 37) / 90), 3.3, 1) > 0.55 ? 1 : 0) : 0;
    return joint + patch + hump;
  }
  if (kind === "track") return (fbm(x * 0.8 + 3, z * 0.8, 3) - 0.5) * 0.14 + Math.sin(z * 2.3) * 0.015;
  return (fbm(x * 0.5, z * 0.5, 3) - 0.5) * 0.2 + (fbm(x * 2.2, z * 2.2, 2) - 0.5) * 0.05;
}

export class CarDyn {
  // body-frame state
  u = 0; v = 0; r = 0;
  gear = 1; engRpm = 900; shiftT = 0;
  ax = 0; ay = 0;
  // outputs for fx / audio
  slipF = 0; slipR = 0; spin = 0; lock = 0; skid = 0; load = 0; surface: Surface = { mu: 1, rr: 0.015, kind: "asphalt" };
  omegaF = 0; omegaR = 0; // wheel angular speeds rad/s
  // suspension (nose-up pitch positive, left-up roll positive)
  heave = 0; heaveV = 0; pitch = 0; pitchV = 0; roll = 0; rollV = 0;
  s = [0, 0, 0, 0]; // per-corner compression (FL FR RL RR)
  private prevGround = [0, 0, 0, 0];
  bumpEvent = 0;
  private thrS = 0; private brkS = 0;
  readonly mass = 1150; readonly Iz = 1950; readonly hcg = 0.52;
  gearStr = "N";
  /** current steering lock (rad) – used by the visual wheels so they match the physics */
  maxSteer = 0.5;

  step(dt: number, g: CarGeom, inp: DynInput, surf: Surface, wet: number, slopePitch: number, bumps: (x: number, z: number) => number, wx: number, wz: number, yaw: number) {
    this.surface = surf;
    const n = Math.max(1, Math.ceil(dt / 0.0125));
    const h = dt / n;
    for (let i = 0; i < n; i++) this.sub(h, g, inp, surf, wet, slopePitch);
    this.suspension(dt, g, bumps, wx, wz, yaw);
  }

  private sub(dt: number, g: CarGeom, inp: DynInput, surf: Surface, wet: number, slopePitch: number) {
    const m = this.mass, L = g.axF - g.axR;
    const bArm = 0.54 * L, aArm = L - bArm; // CG distance to front / rear axle (front-heavy FWD)
    const mu0 = surf.mu * (1 - 0.32 * wet * (surf.kind === "asphalt" ? 1 : 0.4));
    const u = this.u, v = this.v, r = this.r;
    // W/S semantic: W drives (or brakes while rolling backwards), S brakes (or reverses once nearly stopped)
    let thr = inp.thr, brk = inp.brk;
    if (!inp.locked) {
      if (brk > 0.02 && thr < 0.02 && u < 0.5) { thr = brk; brk = 0; this.gear = 0; }
      else if (thr > 0.02 && u < -0.5) { brk = thr; thr = 0; }
      else if (thr > 0.02 && this.gear === 0) this.gear = 1;
    }
    // pedals (smoothed so the car doesn't jerk)
    this.thrS += (thr - this.thrS) * Math.min(1, dt * 7);
    this.brkS += (brk - this.brkS) * Math.min(1, dt * 12);
    const au = Math.abs(u);
    // ---- steering geometry
    // steering lock shrinks with speed so that full lock ~ the tyre grip limit (keyboard friendly), but never below a safe minimum
    const maxSteer = clamp((1.05 * mu0 * G * L) / (au * au + 6), 0.05, 0.58);
    this.maxSteer = maxSteer;
    const delta = inp.steer * maxSteer;
    // ---- vertical loads with weight transfer from last step's acceleration
    const dLong = clamp(this.ax, -9, 9) * this.hcg * m / L;
    const down = 0.5 * 1.2 * 0.3 * au * au; // small downforce
    const Fzf = Math.max(900, m * G * bArm / L - dLong + down * 0.4);
    const Fzr = Math.max(900, m * G * aArm / L + dLong + down * 0.6);
    this.load = Fzf / (Fzf + Fzr);
    // ---- longitudinal demand
    const reverse = this.gear === 0;
    let driveF = 0, brakeF = 0;
    if (!inp.locked) {
      const ratio = (reverse ? REV : RATIOS[this.gear]) * FINAL;
      const wheelRpm = (au / g.wr) * ratio * 60 / (2 * Math.PI);
      const idle = 950;
      const launch = idle + this.thrS * 3800;
      const target = Math.max(wheelRpm, au < 7 ? launch : idle);
      this.engRpm += (target - this.engRpm) * Math.min(1, dt * 9);
      const x = clamp((this.engRpm - 900) / 5800, 0, 1);
      const torque = 128 * (0.55 + 0.45 * Math.sin(Math.PI * Math.pow(x, 0.85))) * (this.engRpm > 6700 ? 0 : 1);
      driveF = (torque * this.thrS * ratio * 0.88) / g.wr * (reverse ? -1 : 1);
      if (reverse && u < -6.5) driveF = 0; // reverse gear speed limit (~23 km/h)
      if (this.thrS < 0.05) driveF = -Math.sign(u) * clamp(this.engRpm / 6500, 0, 1) * ratio * 22 / g.wr * 0.16; // engine braking
      brakeF = this.brkS * 9400;
      // automatic gearbox
      this.shiftT -= dt;
      if (!reverse && this.shiftT <= 0) {
        if (this.engRpm > 5700 && this.gear < 5 && this.thrS > 0.3) { this.gear++; this.shiftT = 0.35; this.engRpm *= 0.72; }
        else if (this.engRpm < 1900 && this.gear > 1 && au > 2) { this.gear--; this.shiftT = 0.35; }
      }
      if (this.shiftT > 0.15) driveF *= 0.2; // torque interruption
    } else {
      this.engRpm += (900 - this.engRpm) * Math.min(1, dt * 3);
      brakeF = 3200;
    }
    // ---- axle forces
    const hbOn = inp.hb && !inp.locked;
    const sgn = Math.tanh(u * 5);
    let FxF = driveF; // FWD
    let FxR = 0;
    const brkF = -sgn * brakeF * 0.66, brkR = -sgn * brakeF * 0.34;
    FxF += brkF; FxR += brkR;
    if (hbOn) FxR += -sgn * 5200;
    const capF = mu0 * Fzf, capR = mu0 * Fzr * (hbOn && au > 1.5 ? 0.5 : 1);
    this.spin = Math.max(0, (Math.abs(driveF) - capF) / capF);
    const lockF = Math.max(0, (Math.abs(brkF) - capF) / capF), lockR = Math.max(0, (Math.abs(FxR) - capR) / capR);
    this.lock = Math.max(lockF, lockR);
    FxF = clamp(FxF, -capF, capF); FxR = clamp(FxR, -capR, capR);
    // ---- slip angles
    const ue = Math.max(au, 1.6);
    const dEff = delta * (u >= 0 ? 1 : -1);
    const alphaF = Math.atan2(v + aArm * r, ue) - dEff;
    const alphaR = Math.atan2(v - bArm * r, ue);
    this.slipF = alphaF; this.slipR = alphaR;
    const B = 11, C = 1.38;
    const cF = Math.sqrt(Math.max(0.02, 1 - Math.pow(FxF / capF, 2)));
    const cR = Math.sqrt(Math.max(0.02, 1 - Math.pow(FxR / capR, 2)));
    // beyond the peak the tyre slides: force falls to ~85 %
    const FyF = -capF * cF * Math.sin(C * Math.atan(B * alphaF)) * (1 - 0.15 * clamp((Math.abs(alphaF) - 0.25) / 0.4, 0, 1));
    const FyR = -capR * cR * Math.sin(C * Math.atan(B * alphaR)) * (1 - 0.15 * clamp((Math.abs(alphaR) - 0.25) / 0.4, 0, 1));
    this.skid = Math.max(clamp(Math.abs(alphaF) / 0.2 - 0.5, 0, 1) * cF * 0 + clamp(Math.abs(alphaF) / 0.22 - 0.55, 0, 1) * (au > 4 ? 1 : 0), clamp(Math.abs(alphaR) / 0.2 - 0.5, 0, 1) * (au > 3 ? 1 : 0), clamp(this.lock, 0, 1) * (au > 3 ? 1 : 0), clamp(this.spin, 0, 1) * 0.8);
    // ---- resistances
    const rr = surf.rr * m * G * sgn * (1 + 0.5 * wet * (surf.kind === "sand" ? 0 : 0));
    const drag = 0.39 * u * au;
    const slope = -m * G * Math.sin(slopePitch) * 0.9;
    const sinD = Math.sin(delta), cosD = Math.cos(delta);
    const Fx = FxF * cosD - FyF * sinD + FxR - rr - drag + slope;
    const Fy = FyF * cosD + FxF * sinD + FyR;
    const Mz = aArm * (FyF * cosD + FxF * sinD) - bArm * FyR;
    // low-speed stabilisation (blend to kinematic bicycle so the car doesn't wobble when crawling)
    const low = 1 - clamp(au / 4.5, 0, 1);
    const rTarget = (u * Math.tan(delta)) / L;
    const dv = (Fy / m) - u * r - v * low * 6.5;
    const dr = Mz / this.Iz + low * 7 * (rTarget - r);
    const du = Fx / m + v * r;
    this.ax += ((Fx - 0) / m - this.ax) * Math.min(1, dt * 6);
    this.ay += ((Fy / m + 0) - this.ay) * Math.min(1, dt * 8);
    // yaw rate damping from tyre scrub at very high rates
    this.u += du * dt; this.v += dv * dt; this.r += (dr - this.r * Math.abs(this.r) * 0.45) * dt;
    // standstill hold
    const wantsMove = thr > 0.02 || brk > 0.02;
    if (Math.abs(this.u) < 0.12 && !wantsMove && !slopeSteep(slopePitch)) { this.u = 0; this.v *= 0.9; this.r *= 0.8; }
    // brakes / resistance can never flip the direction of travel
    if (u * this.u < 0 && (thr < 0.05 || Math.sign(driveF) === Math.sign(u))) this.u = 0;
    if (!inp.locked && this.u > 1.2 && this.gear === 0) this.gear = 1;
    const au2 = Math.abs(this.u);
    this.gearStr = this.gear === 0 && au2 > 0.3 ? "R" : au2 * 3.6 < 1 ? "N" : String(this.gear);
    // wheel speeds
    const free = au2 / g.wr;
    this.omegaF = Math.sign(this.u || 1) * free * (1 + clamp(this.spin, 0, 1.6) * 0.9) * (lockF > 0.05 ? 0.15 : 1) * (this.brkS > 0.9 && lockF > 0.3 ? 0.1 : 1);
    this.omegaR = this.u / g.wr * (lockR > 0.1 ? 0.05 : 1);
  }

  private suspension(dt: number, g: CarGeom, bumps: (x: number, z: number) => number, wx: number, wz: number, yaw: number) {
    const sn = Math.sin(yaw), cs = Math.cos(yaw);
    const hw = g.track / 2;
    const corners: [number, number][] = [[hw, g.axF], [-hw, g.axF], [hw, g.axR], [-hw, g.axR]];
    const ms = 1000, Ip = 1650, Ir = 480;
    const k = 19500, c = 1900, arbR = 42000, arbP = 15000;
    const n = Math.max(1, Math.ceil(dt / 0.01)); const h = dt / n;
    const gnd = corners.map(([x, z]) => bumps(wx + cs * x + sn * z, wz - sn * x + cs * z));
    const gv = gnd.map((gh, i) => (gh - this.prevGround[i]) / Math.max(dt, 1e-3));
    for (let i = 0; i < 4; i++) this.prevGround[i] = gnd[i];
    let maxDv = 0;
    for (let it = 0; it < n; it++) {
      let F = 0, Mp = 0, Mr = 0;
      for (let i = 0; i < 4; i++) {
        const [x, z] = corners[i];
        const body = this.heave + this.pitch * z + this.roll * x;
        const bodyV = this.heaveV + this.pitchV * z + this.rollV * x;
        const s = body - gnd[i];
        const sv = bodyV - gv[i];
        maxDv = Math.max(maxDv, Math.abs(sv));
        // progressive bump-stop
        const stop = Math.abs(s) > 0.09 ? Math.sign(s) * (Math.abs(s) - 0.09) * 90000 : 0;
        const f = -k * s - c * sv - stop;
        this.s[i] = s;
        F += f; Mp += f * z; Mr += f * x;
      }
      Mp += this.mass * this.ax * this.hcg * 0.85 - arbP * this.pitch;
      Mr += this.mass * this.ay * this.hcg * 0.85 - arbR * this.roll;
      this.heaveV += (F / ms) * h; this.heave += this.heaveV * h;
      this.pitchV += (Mp / Ip) * h; this.pitch += this.pitchV * h;
      this.rollV += (Mr / Ir) * h; this.roll += this.rollV * h;
    }
    this.bumpEvent = maxDv;
    this.heave = clamp(this.heave, -0.15, 0.15); this.pitch = clamp(this.pitch, -0.09, 0.09); this.roll = clamp(this.roll, -0.12, 0.12);
  }
}
function slopeSteep(p: number) { return Math.abs(p) > 0.12; }
