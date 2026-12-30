/**
 * Procedural game audio (separate bus from the radio):
 *  engine (4-cyl firing harmonics + intake + load), tyre rumble / squeal / gravel, wind, rain, brake squeal,
 *  suspension thumps, layered crashes, doors, horn, UI blips, radio button clicks + tuning static,
 *  and positional (HRTF + distance + Doppler) engines for nearby traffic.
 */
interface TrafficVoice { o1: OscillatorNode; o2: OscillatorNode; f: BiquadFilterNode; g: GainNode; p: PannerNode; n: AudioBufferSourceNode; ng: GainNode }

export class Sfx {
  ctx: AudioContext | null = null;
  master!: GainNode;
  eng!: OscillatorNode; eng2!: OscillatorNode; eng3!: OscillatorNode; engGain!: GainNode; engFilter!: BiquadFilterNode; intakeGain!: GainNode; intakeF!: BiquadFilterNode; shaper!: WaveShaperNode;
  windGain!: GainNode; windFilter!: BiquadFilterNode;
  roadGain!: GainNode; roadFilter!: BiquadFilterNode; gravelGain!: GainNode; gravelFilter!: BiquadFilterNode;
  squealGain!: GainNode; sq1!: OscillatorNode; sq2!: OscillatorNode; sqNoiseGain!: GainNode; sqFilter!: BiquadFilterNode;
  rainGain!: GainNode; brkGain!: GainNode; brkOsc!: OscillatorNode;
  noiseBuf!: AudioBuffer;
  muted = false;
  private voices: TrafficVoice[] = [];
  private lastBump = 0;
  /** 0..1 : how "open" the cabin is (window/door) – changes how much exterior sound leaks in */
  cabinOpen = 0;

  init() {
    if (this.ctx) { if (this.ctx.state === "suspended") this.ctx.resume(); return; }
    try {
      const ctx = (this.ctx = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)());
      const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 4; comp.connect(ctx.destination);
      this.master = ctx.createGain(); this.master.gain.value = 0.6; this.master.connect(comp);
      this.noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      const loopNoise = (type: BiquadFilterType, freq: number, q: number, gain: number) => {
        const n = ctx.createBufferSource(); n.buffer = this.noiseBuf; n.loop = true; n.loopStart = Math.random();
        const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
        const g = ctx.createGain(); g.gain.value = gain; n.connect(f); f.connect(g); g.connect(this.master); n.start();
        return { f, g };
      };
      // ---- engine
      this.eng = ctx.createOscillator(); this.eng.type = "sawtooth";
      this.eng2 = ctx.createOscillator(); this.eng2.type = "square";
      this.eng3 = ctx.createOscillator(); this.eng3.type = "triangle";
      this.shaper = ctx.createWaveShaper();
      const curve = new Float32Array(256); for (let i = 0; i < 256; i++) { const x = (i / 127.5) - 1; curve[i] = Math.tanh(x * 2.2); } this.shaper.curve = curve;
      this.engFilter = ctx.createBiquadFilter(); this.engFilter.type = "lowpass"; this.engFilter.frequency.value = 400; this.engFilter.Q.value = 1.4;
      this.engGain = ctx.createGain(); this.engGain.gain.value = 0;
      const g2 = ctx.createGain(); g2.gain.value = 0.45; const g3 = ctx.createGain(); g3.gain.value = 0.7;
      this.eng.connect(this.shaper); this.eng2.connect(g2); g2.connect(this.shaper); this.eng3.connect(g3); g3.connect(this.shaper);
      this.shaper.connect(this.engFilter); this.engFilter.connect(this.engGain); this.engGain.connect(this.master);
      this.eng.start(); this.eng2.start(); this.eng3.start();
      const intake = loopNoise("bandpass", 700, 0.8, 0); this.intakeGain = intake.g; this.intakeF = intake.f;
      // ---- wind, road, gravel, squeal, rain
      const wind = loopNoise("bandpass", 500, 0.4, 0.03); this.windGain = wind.g; this.windFilter = wind.f;
      const road = loopNoise("lowpass", 300, 0.6, 0); this.roadGain = road.g; this.roadFilter = road.f;
      const gravel = loopNoise("bandpass", 1400, 0.5, 0); this.gravelGain = gravel.g; this.gravelFilter = gravel.f;
      const sqN = loopNoise("bandpass", 2300, 4, 0); this.sqNoiseGain = sqN.g; this.sqFilter = sqN.f;
      this.sq1 = ctx.createOscillator(); this.sq1.type = "sawtooth"; this.sq1.frequency.value = 980;
      this.sq2 = ctx.createOscillator(); this.sq2.type = "square"; this.sq2.frequency.value = 1470;
      this.squealGain = ctx.createGain(); this.squealGain.gain.value = 0;
      const sqf = ctx.createBiquadFilter(); sqf.type = "bandpass"; sqf.frequency.value = 1500; sqf.Q.value = 3;
      this.sq1.connect(sqf); this.sq2.connect(sqf); sqf.connect(this.squealGain); this.squealGain.connect(this.master); this.sq1.start(); this.sq2.start();
      const rain = loopNoise("highpass", 3500, 0.3, 0); this.rainGain = rain.g;
      this.brkOsc = ctx.createOscillator(); this.brkOsc.type = "square"; this.brkOsc.frequency.value = 3100;
      this.brkGain = ctx.createGain(); this.brkGain.gain.value = 0; const bf = ctx.createBiquadFilter(); bf.type = "bandpass"; bf.frequency.value = 3100; bf.Q.value = 8;
      this.brkOsc.connect(bf); bf.connect(this.brkGain); this.brkGain.connect(this.master); this.brkOsc.start();
      // ---- positional traffic voices
      for (let i = 0; i < 3; i++) {
        const o1 = ctx.createOscillator(); o1.type = "sawtooth"; const o2 = ctx.createOscillator(); o2.type = "triangle";
        const f = ctx.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = 500;
        const g = ctx.createGain(); g.gain.value = 0;
        const p = ctx.createPanner(); p.panningModel = "HRTF"; p.distanceModel = "inverse"; p.refDistance = 7; p.rolloffFactor = 1.7; p.maxDistance = 400;
        const n = ctx.createBufferSource(); n.buffer = this.noiseBuf; n.loop = true; const nf = ctx.createBiquadFilter(); nf.type = "bandpass"; nf.frequency.value = 900; const ng = ctx.createGain(); ng.gain.value = 0;
        o1.connect(f); o2.connect(f); f.connect(g); n.connect(nf); nf.connect(ng); ng.connect(p); g.connect(p); p.connect(this.master);
        o1.start(); o2.start(); n.start();
        this.voices.push({ o1, o2, f, g, p, n, ng });
      }
    } catch { /* audio unavailable */ }
  }

  /** place the 3-D listener at the camera */
  listener(px: number, py: number, pz: number, fx: number, fy: number, fz: number) {
    if (!this.ctx) return;
    const l = this.ctx.listener;
    if (l.positionX) {
      const t = this.ctx.currentTime;
      l.positionX.setValueAtTime(px, t); l.positionY.setValueAtTime(py, t); l.positionZ.setValueAtTime(pz, t);
      l.forwardX.setValueAtTime(fx, t); l.forwardY.setValueAtTime(fy, t); l.forwardZ.setValueAtTime(fz, t);
      l.upX.setValueAtTime(0, t); l.upY.setValueAtTime(1, t); l.upZ.setValueAtTime(0, t);
    }
  }
  /** nearby traffic: nearest 3 get a positional engine with Doppler */
  traffic(cars: { x: number; y: number; z: number; vx: number; vz: number; speed: number }[], cam: { x: number; y: number; z: number; vx: number; vz: number }) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const ranked = cars.map((c) => ({ c, d: Math.hypot(c.x - cam.x, c.z - cam.z) })).filter((e) => e.d < 120).sort((a, b) => a.d - b.d).slice(0, this.voices.length);
    this.voices.forEach((v, i) => {
      const e = ranked[i];
      if (!e) { v.g.gain.setTargetAtTime(0, t, 0.1); v.ng.gain.setTargetAtTime(0, t, 0.1); return; }
      const c = e.c, dx = c.x - cam.x, dz = c.z - cam.z, d = Math.max(1, e.d);
      const vr = ((c.vx - cam.vx) * dx + (c.vz - cam.vz) * dz) / d; // + receding
      const doppler = 343 / (343 + vr);
      const f = (30 + c.speed * 1.9 + (i * 3)) * doppler;
      v.o1.frequency.setTargetAtTime(f, t, 0.05); v.o2.frequency.setTargetAtTime(f * 0.5, t, 0.05);
      v.f.frequency.setTargetAtTime(300 + c.speed * 22, t, 0.1);
      v.p.positionX.setTargetAtTime(c.x, t, 0.03); v.p.positionY.setTargetAtTime(c.y + 0.6, t, 0.03); v.p.positionZ.setTargetAtTime(c.z, t, 0.03);
      v.g.gain.setTargetAtTime(0.16 * (0.5 + c.speed / 40), t, 0.1);
      v.ng.gain.setTargetAtTime(Math.min(0.2, c.speed / 160), t, 0.1); // tyre / wind hiss
    });
  }

  engine(rpm: number, thr: number, speed: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const f = 26 + rpm * 118;
    this.eng.frequency.setTargetAtTime(f, t, 0.04); this.eng2.frequency.setTargetAtTime(f * 2, t, 0.04); this.eng3.frequency.setTargetAtTime(f * 0.5, t, 0.04);
    const leak = 1 - 0.35 * (1 - this.cabinOpen); // cabin damping
    this.engGain.gain.setTargetAtTime((0.035 + thr * 0.05 + rpm * 0.02) * leak, t, 0.08);
    this.engFilter.frequency.setTargetAtTime(240 + rpm * 900 + thr * 520, t, 0.08);
    this.intakeGain.gain.setTargetAtTime(thr * (0.02 + rpm * 0.05) * leak, t, 0.08);
    this.intakeF.frequency.setTargetAtTime(500 + rpm * 1500, t, 0.1);
    this.windGain.gain.setTargetAtTime(0.02 + Math.min(0.22, (speed / 110) * (0.5 + 0.5 * this.cabinOpen)), t, 0.2);
    this.windFilter.frequency.setTargetAtTime(400 + speed * 25, t, 0.2);
  }
  /** tyre rumble, gravel, squeal, brake squeal, rain. skid 0..1, surface kind, wet 0..1 */
  road(speed: number, skid: number, kind: string, wet: number, brakeSq: number, rain: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime, sp = Math.min(1, speed / 30);
    const onRoad = kind === "asphalt";
    this.roadGain.gain.setTargetAtTime((onRoad ? 0.1 : 0.04) * sp * (1 + wet * 0.8), t, 0.1);
    this.roadFilter.frequency.setTargetAtTime(180 + sp * 500 + wet * 600, t, 0.2);
    this.gravelGain.gain.setTargetAtTime(onRoad ? 0 : 0.16 * sp * (kind === "track" ? 1 : 0.8), t, 0.1);
    this.gravelFilter.frequency.setTargetAtTime(900 + sp * 1500, t, 0.2);
    const sq = onRoad ? skid : 0;
    this.squealGain.gain.setTargetAtTime(sq * 0.07, t, 0.04);
    this.sq1.frequency.setTargetAtTime(850 + speed * 7 + sq * 250 + Math.sin(t * 17) * 25, t, 0.03); this.sq2.frequency.setTargetAtTime(1290 + speed * 9 + Math.sin(t * 13) * 30, t, 0.03);
    this.sqNoiseGain.gain.setTargetAtTime(skid * (onRoad ? 0.1 : 0.12), t, 0.05);
    this.sqFilter.frequency.setTargetAtTime(onRoad ? 2300 : 900, t, 0.1);
    this.brkGain.gain.setTargetAtTime(brakeSq * 0.012, t, 0.05);
    this.rainGain.gain.setTargetAtTime(rain * (0.045 + 0.03 * this.cabinOpen), t, 0.3);
  }
  bump(i: number) {
    if (!this.ctx) return; const now = performance.now(); if (now - this.lastBump < 140) return; this.lastBump = now;
    const v = Math.min(1, i * 0.8);
    this.tone(58, 0.16, 0.25 * v, "sine"); this.burst(260, 0.12, 0.2 * v);
  }
  engineOff() { if (this.ctx) { const t = this.ctx.currentTime; this.engGain.gain.setTargetAtTime(0, t, 0.2); this.intakeGain.gain.setTargetAtTime(0, t, 0.2); this.roadGain.gain.setTargetAtTime(0, t, 0.2); this.gravelGain.gain.setTargetAtTime(0, t, 0.2); this.squealGain.gain.setTargetAtTime(0, t, 0.1); this.sqNoiseGain.gain.setTargetAtTime(0, t, 0.1); this.brkGain.gain.setTargetAtTime(0, t, 0.1); } }
  private burst(freq: number, dur: number, vol: number, type: BiquadFilterType = "lowpass", q = 0.7) {
    if (!this.ctx) return;
    const ctx = this.ctx, s = ctx.createBufferSource(); s.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain(); g.gain.setValueAtTime(vol, ctx.currentTime); g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur);
    s.connect(f); f.connect(g); g.connect(this.master); s.start(0, Math.random()); s.stop(ctx.currentTime + dur);
  }
  private tone(freq: number, dur: number, vol: number, type: OscillatorType = "sine", slideTo?: number) {
    if (!this.ctx) return;
    const ctx = this.ctx, o = ctx.createOscillator(); o.type = type; o.frequency.value = freq;
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, ctx.currentTime + dur);
    const g = ctx.createGain(); g.gain.setValueAtTime(vol, ctx.currentTime); g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur);
    o.connect(g); g.connect(this.master); o.start(); o.stop(ctx.currentTime + dur);
  }
  door(close = false) { this.burst(close ? 520 : 360, 0.22, 0.5); this.tone(close ? 95 : 125, 0.14, 0.3, "triangle"); if (close) this.burst(2400, 0.05, 0.15, "bandpass", 3); }
  horn() { this.tone(420, 0.5, 0.14, "sawtooth"); this.tone(520, 0.5, 0.12, "square"); this.tone(630, 0.5, 0.05, "sawtooth"); }
  /** layered impact: body thud + metal clang + crunch (+ glass at big hits) */
  crash(i = 1) {
    const v = Math.min(1.4, 0.35 + i);
    this.burst(700 + i * 400, 0.45, Math.min(1, 0.4 + i) * 0.9); this.tone(70, 0.35, 0.5 * v, "triangle", 35);
    this.burst(1800, 0.5, 0.25 * v, "bandpass", 5); this.tone(310 + Math.random() * 80, 0.35, 0.1 * v, "square");
    if (i > 0.7) { this.burst(5200, 0.5, 0.18, "highpass"); }
  }
  scrape(i: number) { this.burst(2200, 0.18, Math.min(0.3, i * 0.25), "bandpass", 2); }
  place() { this.burst(300, 0.18, 0.45); this.tone(140, 0.1, 0.2, "triangle"); }
  ding() { this.tone(880, 0.5, 0.18); this.tone(1320, 0.7, 0.1); }
  sip() { this.burst(2500, 0.25, 0.08, "highpass"); }
  phone() { for (let i = 0; i < 3; i++) setTimeout(() => this.tone(700 + (i % 2) * 150, 0.2, 0.12, "square"), i * 260); }
  /** radio hardware sounds */
  radioClick(kind: "button" | "knob" | "static") {
    if (!this.ctx) return;
    if (kind === "button") { this.burst(3800, 0.025, 0.28, "highpass"); this.tone(1800, 0.03, 0.08, "square"); setTimeout(() => this.burst(2600, 0.02, 0.15, "highpass"), 55); }
    else if (kind === "knob") { this.burst(2200, 0.02, 0.14, "bandpass", 2); }
    else { // tuning static: noise sweeping through the dial
      const ctx = this.ctx, s = ctx.createBufferSource(); s.buffer = this.noiseBuf; const f = ctx.createBiquadFilter(); f.type = "bandpass"; f.Q.value = 1.2;
      f.frequency.setValueAtTime(600, ctx.currentTime); f.frequency.exponentialRampToValueAtTime(5200, ctx.currentTime + 0.38);
      const g = ctx.createGain(); g.gain.setValueAtTime(0.0, ctx.currentTime); g.gain.linearRampToValueAtTime(0.16, ctx.currentTime + 0.05); g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.42);
      s.connect(f); f.connect(g); g.connect(this.master); s.start(0, Math.random()); s.stop(ctx.currentTime + 0.45);
    }
  }
  toggleMute() { this.muted = !this.muted; if (this.master) this.master.gain.value = this.muted ? 0 : 0.6; return this.muted; }
}
