/**
 * Car radio.
 *  - Playlist is built AUTOMATICALLY from every audio file placed in  src/music/  (mp3, ogg, wav, m4a, aac, flac, opus, webm).
 *    Vite inlines them into the build, so no external URLs are ever used.
 *  - Unsupported / corrupt files are detected (canPlayType + error event) and skipped.
 *  - If the folder is empty the radio falls back to four ORIGINAL tracks synthesised locally with WebAudio (rendered to WAV on demand).
 *  - Has its own audio graph + volume: independent of engine / road / effects.
 */
const found = import.meta.glob("../music/*.{mp3,ogg,oga,wav,m4a,aac,flac,opus,webm,weba}", { eager: true, query: "?url", import: "default" }) as Record<string, string>;

export interface Track { id: string; title: string; artist: string; url?: string; synth?: SynthDef; fromFolder: boolean; bad?: boolean }
export interface RadioState { on: boolean; playing: boolean; title: string; artist: string; vol: number; pos: number; dur: number; index: number; count: number; loading: boolean }

interface SynthDef { bpm: number; bars: number; root: number; scale: number[]; style: "oud" | "chill" | "drive" | "ambient"; seed: number }

const MIME: Record<string, string> = { mp3: "audio/mpeg", ogg: "audio/ogg", oga: "audio/ogg", wav: "audio/wav", m4a: "audio/mp4", aac: "audio/aac", flac: "audio/flac", opus: "audio/ogg; codecs=opus", webm: "audio/webm", weba: "audio/webm" };
const prettify = (path: string) => decodeURIComponent((path.split("/").pop() || "").replace(/\.[^.]+$/, "")).replace(/[_]+/g, " ").replace(/\s*-\s*/, " — ").trim();

const HIJAZ = [0, 1, 4, 5, 7, 8, 10], BAYATI = [0, 1.5, 3, 5, 7, 8, 10], MINOR = [0, 2, 3, 5, 7, 8, 10], MAJOR = [0, 2, 4, 5, 7, 9, 11];
const BUILTIN: (Track & { synth: SynthDef })[] = [
  { id: "b1", title: "ليالي صلالة", artist: "استوديو السعادة · مولَّدة داخل اللعبة", fromFolder: false, synth: { bpm: 96, bars: 24, root: 50, scale: HIJAZ, style: "oud", seed: 7 } },
  { id: "b2", title: "نسيم الخريف", artist: "استوديو السعادة · مولَّدة داخل اللعبة", fromFolder: false, synth: { bpm: 84, bars: 20, root: 57, scale: MAJOR, style: "chill", seed: 21 } },
  { id: "b3", title: "طريق الكثبان", artist: "استوديو السعادة · مولَّدة داخل اللعبة", fromFolder: false, synth: { bpm: 112, bars: 28, root: 45, scale: BAYATI, style: "drive", seed: 3 } },
  { id: "b4", title: "غروب جربيب", artist: "استوديو السعادة · مولَّدة داخل اللعبة", fromFolder: false, synth: { bpm: 66, bars: 14, root: 52, scale: MINOR, style: "ambient", seed: 11 } },
];

export class Radio {
  tracks: Track[] = [];
  index = 0; on = false; playing = false; volume = 0.7; loading = false;
  audio = new Audio();
  onChange: () => void = () => {};
  onNotice: (msg: string) => void = () => {};
  onClick: (kind: "button" | "knob" | "static") => void = () => {};
  private ctx: AudioContext | null = null; private lp: BiquadFilterNode | null = null; private gain: GainNode | null = null;
  private cache = new Map<string, string>();
  private token = 0;
  private cabin = 1;
  private autoNext = true;

  constructor() {
    const probe = document.createElement("audio");
    for (const [path, url] of Object.entries(found).sort((a, b) => a[0].localeCompare(b[0], "ar"))) {
      const ext = (path.split(".").pop() || "").toLowerCase();
      const ok = probe.canPlayType(MIME[ext] || "") !== "";
      if (!ok) { console.warn("[radio] unsupported audio format skipped:", path); continue; }
      this.tracks.push({ id: path, title: prettify(path), artist: "من مجلد الموسيقى", url, fromFolder: true });
    }
    if (this.tracks.length === 0) this.tracks.push(...BUILTIN);
    this.audio.preload = "auto";
    this.audio.addEventListener("ended", () => { if (this.autoNext) this.next(true); });
    this.audio.addEventListener("error", () => {
      const t = this.tracks[this.index];
      if (!t || !this.on || this.loading) return;
      t.bad = true; this.onNotice(`تعذّر تشغيل الملف «${t.title}» — تم تخطّيه`);
      if (this.tracks.some((x) => !x.bad)) this.next(true); else { this.playing = false; this.emit(); }
    });
    this.audio.addEventListener("timeupdate", () => this.emit());
    this.audio.addEventListener("pause", () => this.emit());
    this.audio.addEventListener("play", () => this.emit());
  }
  private emit() { this.onChange(); }
  private ensureGraph() {
    if (this.ctx) { if (this.ctx.state === "suspended") this.ctx.resume(); return; }
    try {
      const ctx = (this.ctx = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)());
      const src = ctx.createMediaElementSource(this.audio);
      this.lp = ctx.createBiquadFilter(); this.lp.type = "lowpass"; this.lp.frequency.value = 18000;
      this.gain = ctx.createGain(); this.gain.gain.value = this.volume;
      src.connect(this.lp); this.lp.connect(this.gain); this.gain.connect(ctx.destination);
    } catch { this.ctx = null; }
  }
  /** 1 = inside the car with the door closed … 0 = far away / outside. Muffles and lowers the radio like real life. */
  setCabin(openness: number, distance: number) {
    const k = Math.max(0, Math.min(1, 1 - distance / 28)) * (1 - 0.55 * openness);
    this.cabin += (k - this.cabin) * 0.12;
    if (this.lp && this.ctx) { this.lp.frequency.setTargetAtTime(500 + 17500 * Math.pow(this.cabin, 1.6), this.ctx.currentTime, 0.1); }
    this.applyVolume();
  }
  private applyVolume() {
    const v = this.volume * (0.12 + 0.88 * this.cabin);
    if (this.gain && this.ctx) this.gain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.08); else this.audio.volume = Math.max(0, Math.min(1, v));
  }

  state(): RadioState {
    const t = this.tracks[this.index];
    return { on: this.on, playing: this.playing && !this.audio.paused, title: t?.title ?? "", artist: t?.artist ?? "", vol: this.volume, pos: this.audio.currentTime || 0, dur: isFinite(this.audio.duration) ? this.audio.duration : 0, index: this.index, count: this.tracks.length, loading: this.loading };
  }

  async load(i: number) {
    const t = this.tracks[i]; if (!t) return;
    const my = ++this.token;
    this.index = i; this.autoNext = true;
    this.ensureGraph();
    let url = t.url;
    if (!url && t.synth) {
      url = this.cache.get(t.id);
      if (!url) {
        this.loading = true; this.audio.pause(); this.emit();
        try { url = URL.createObjectURL(await renderSynth(t.synth)); this.cache.set(t.id, url); } catch { t.bad = true; }
        this.loading = false;
      }
    }
    if (my !== this.token || !url) { this.emit(); return; }
    this.audio.src = url; this.applyVolume();
    try { await this.audio.play(); this.playing = true; } catch { this.playing = false; }
    this.emit();
  }
  togglePower() {
    this.on = !this.on; this.onClick("button");
    if (this.on) { this.onClick("static"); this.load(this.index); }
    else { this.token++; this.audio.pause(); this.playing = false; this.emit(); }
    this.emit();
  }
  playPause() {
    this.onClick("button");
    if (!this.on) { this.on = true; this.load(this.index); return; }
    if (this.audio.paused) { this.ensureGraph(); this.audio.play().then(() => { this.playing = true; this.emit(); }).catch(() => {}); }
    else { this.audio.pause(); this.playing = false; }
    this.emit();
  }
  next(auto = false) { if (!auto) this.onClick("button"); this.step(1); }
  prev() {
    this.onClick("button");
    if (this.audio.currentTime > 4) { this.audio.currentTime = 0; return; }
    this.step(-1);
  }
  private step(d: number) {
    const n = this.tracks.length; if (!n) return;
    let i = this.index;
    for (let k = 0; k < n; k++) { i = (i + d + n) % n; if (!this.tracks[i].bad) break; }
    this.on = true; this.onClick("static"); this.load(i);
  }
  select(i: number) { this.onClick("button"); this.on = true; this.load(i); }
  setVolume(v: number, sound = true) { this.volume = Math.max(0, Math.min(1, v)); if (sound) this.onClick("knob"); this.applyVolume(); this.emit(); }
  seek(frac: number) { if (isFinite(this.audio.duration)) this.audio.currentTime = this.audio.duration * Math.max(0, Math.min(1, frac)); }
  /** user-supplied files at runtime (drag/browse) – unsupported formats are rejected with a message */
  addFiles(list: FileList | File[]) {
    let added = 0;
    for (const f of Array.from(list)) {
      const ext = (f.name.split(".").pop() || "").toLowerCase();
      if (!(f.type.startsWith("audio/") || MIME[ext]) || !document.createElement("audio").canPlayType(f.type || MIME[ext] || "")) { this.onNotice(`صيغة غير مدعومة: ${f.name}`); continue; }
      if (this.tracks.every((t) => !t.fromFolder)) this.tracks = [];
      this.tracks.push({ id: f.name + f.size, title: prettify(f.name), artist: "ملف أضفته", url: URL.createObjectURL(f), fromFolder: true }); added++;
    }
    if (added) { this.onNotice(`تمت إضافة ${added} أغنية إلى القائمة`); this.emit(); }
  }
}

// ======================================================================= original synthesised music
async function renderSynth(def: SynthDef): Promise<Blob> {
  const sr = 32000, beat = 60 / def.bpm, dur = def.bars * 4 * beat + 3;
  const ctx = new OfflineAudioContext(2, Math.floor(sr * dur), sr);
  let s = def.seed * 7919 + 13; const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const master = ctx.createGain(); master.gain.value = 0.8; master.connect(ctx.destination);
  const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -16; comp.ratio.value = 3; comp.connect(master);
  // reverb (synthetic impulse)
  const irLen = Math.floor(sr * 1.9), ir = ctx.createBuffer(2, irLen, sr);
  for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); for (let i = 0; i < irLen; i++) d[i] = (rnd() * 2 - 1) * Math.pow(1 - i / irLen, 2.6); }
  const verb = ctx.createConvolver(); verb.buffer = ir; const verbG = ctx.createGain(); verbG.gain.value = def.style === "ambient" ? 0.7 : 0.32; verb.connect(verbG); verbG.connect(comp);
  const dry = ctx.createGain(); dry.gain.value = 0.9; dry.connect(comp);
  const send = (n: AudioNode, wet = 0.4) => { n.connect(dry); const g = ctx.createGain(); g.gain.value = wet; n.connect(g); g.connect(verb); };
  const nb = ctx.createBuffer(1, sr, sr); { const d = nb.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = rnd() * 2 - 1; }
  const hz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
  const note = (t: number, m: number, len: number, vol: number, type: OscillatorType, cutoff: number, attack = 0.005, pan = 0, wet = 0.4, pitchDrop = 0) => {
    const o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(hz(m) * (1 + pitchDrop), t); if (pitchDrop) o.frequency.exponentialRampToValueAtTime(hz(m), t + 0.05);
    const f = ctx.createBiquadFilter(); f.type = "lowpass"; f.frequency.setValueAtTime(cutoff, t); f.frequency.exponentialRampToValueAtTime(Math.max(200, cutoff * 0.2), t + len);
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + attack); g.gain.exponentialRampToValueAtTime(0.0008, t + len);
    const p = ctx.createStereoPanner(); p.pan.value = pan;
    o.connect(f); f.connect(g); g.connect(p); send(p, wet); o.start(t); o.stop(t + len + 0.05);
  };
  const noise = (t: number, len: number, vol: number, type: BiquadFilterType, freq: number, q = 1) => {
    const n = ctx.createBufferSource(); n.buffer = nb; const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0008, t + len);
    n.connect(f); f.connect(g); g.connect(dry); n.start(t, rnd()); n.stop(t + len + 0.02);
  };
  const kick = (t: number, v = 0.9) => { const o = ctx.createOscillator(); o.frequency.setValueAtTime(140, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.13); const g = ctx.createGain(); g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.32); o.connect(g); g.connect(dry); o.start(t); o.stop(t + 0.35); };
  const dumm = (t: number, v = 0.7) => { const o = ctx.createOscillator(); o.type = "sine"; o.frequency.setValueAtTime(110, t); o.frequency.exponentialRampToValueAtTime(68, t + 0.12); const g = ctx.createGain(); g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.28); o.connect(g); g.connect(dry); o.start(t); o.stop(t + 0.3); };
  const tak = (t: number, v = 0.35) => noise(t, 0.07, v, "bandpass", 3200, 1.4);
  const deg = (d: number, oct = 0) => { const n = def.scale.length; const o = Math.floor(d / n); const k = ((d % n) + n) % n; return def.root + def.scale[k] + 12 * (o + oct); };
  const bars = def.bars;
  const prog = def.style === "oud" ? [0, 0, 3, 4] : def.style === "chill" ? [0, 5, 3, 4] : def.style === "drive" ? [0, 0, 5, 3] : [0, 3, 5, 4];
  // --- harmonic bed & bass
  for (let b = 0; b < bars; b++) {
    const t0 = b * 4 * beat, root = prog[b % 4];
    const chord = [root, root + 2, root + 4];
    if (def.style === "ambient" || def.style === "chill") for (const d of chord) {
      for (const det of [-6, 6]) { const o = ctx.createOscillator(); o.type = "sawtooth"; o.frequency.value = hz(deg(d, -1)); o.detune.value = det; const f = ctx.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = 900; const g = ctx.createGain(); g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(def.style === "ambient" ? 0.05 : 0.035, t0 + beat * 1.2); g.gain.linearRampToValueAtTime(0.0, t0 + 4 * beat); o.connect(f); f.connect(g); send(g, 0.6); o.start(t0); o.stop(t0 + 4 * beat + 0.05); }
    }
    if (def.style === "oud") { // drone + bass pulses
      note(t0, deg(root, -2), beat * 1.8, 0.28, "triangle", 500, 0.01, 0, 0.1); note(t0 + beat * 2, deg(root, -2), beat * 1.6, 0.22, "triangle", 500, 0.01, 0, 0.1);
    } else if (def.style === "drive") {
      for (let i = 0; i < 8; i++) note(t0 + i * beat * 0.5, deg(root, -2) + (i % 4 === 3 ? 12 : 0), beat * 0.45, 0.24, "sawtooth", 420 + (i % 2) * 300, 0.005, 0, 0.05);
    } else if (def.style === "chill") {
      note(t0, deg(root, -2), beat * 2.2, 0.3, "sine", 600, 0.02, 0, 0.1); note(t0 + beat * 2.5, deg(root, -2) + 7, beat * 1.2, 0.22, "sine", 600, 0.02, 0, 0.1);
      for (let i = 0; i < 8; i++) note(t0 + i * beat * 0.5, deg(chord[i % 3], 0), beat * 0.9, 0.07, "triangle", 2600, 0.004, ((i % 3) - 1) * 0.5, 0.5);
    } else { note(t0, deg(root, -1), beat * 3.9, 0.15, "sine", 500, 0.5, 0, 0.5); }
  }
  // --- rhythm
  for (let b = 0; b < bars; b++) {
    const t0 = b * 4 * beat; if (b < 2 && def.style !== "ambient" && def.style !== "oud") continue;
    if (def.style === "oud") { // maqsum: dum tak . tak dum . tak .
      const p: [number, string][] = [[0, "d"], [1, "t"], [2, "t"], [2.5, "d"], [3.5, "t"], [4, "d"], [5, "t"], [6, "t"], [6.5, "d"], [7.5, "t"]];
      for (const [pp, k] of p) { const tt = t0 + (pp * beat) / 2; if (k === "d") dumm(tt, 0.7); else tak(tt, 0.3); }
      for (let i = 0; i < 8; i++) noise(t0 + (i * beat) / 2 + beat / 4, 0.03, 0.05, "highpass", 8000);
    } else if (def.style === "drive") {
      for (let i = 0; i < 4; i++) kick(t0 + i * beat, 0.85);
      noise(t0 + beat, 0.14, 0.28, "bandpass", 1800, 0.8); noise(t0 + 3 * beat, 0.14, 0.28, "bandpass", 1800, 0.8);
      for (let i = 0; i < 8; i++) noise(t0 + i * beat * 0.5 + beat * 0.25, 0.04, i % 2 ? 0.09 : 0.06, "highpass", 9000);
    } else if (def.style === "chill") {
      kick(t0, 0.55); kick(t0 + beat * 2.5, 0.4); noise(t0 + beat, 0.12, 0.16, "bandpass", 1500, 0.8); noise(t0 + 3 * beat, 0.12, 0.16, "bandpass", 1500, 0.8);
      for (let i = 0; i < 8; i++) noise(t0 + i * beat * 0.5, 0.03, 0.04, "highpass", 9500);
    }
  }
  // --- melody
  let d = 4;
  const phrase = (t0: number, n: number, oct: number, vol: number) => {
    let t = t0;
    for (let i = 0; i < n; i++) {
      const step = [-2, -1, -1, 0, 1, 1, 2, 3, -3][Math.floor(rnd() * 9)]; d = Math.max(0, Math.min(11, d + step));
      const len = [0.5, 0.5, 1, 0.25, 0.75, 1.5][Math.floor(rnd() * 6)] * beat;
      if (def.style === "oud") { // plucked oud: bright attack, fast decay, double-stroke ornaments
        note(t, deg(d, oct), 0.9, vol, "sawtooth", 3200, 0.002, 0.15, 0.35, 0.004);
        if (rnd() > 0.7) note(t + len * 0.5, deg(d + 1, oct), 0.5, vol * 0.6, "sawtooth", 2800, 0.002, 0.15, 0.35);
      } else if (def.style === "drive") { note(t, deg(d, oct), len * 0.95, vol * 0.8, "square", 2400, 0.004, -0.1, 0.3); }
      else if (def.style === "chill") { note(t, deg(d, oct), len * 1.8, vol * 0.8, "triangle", 3000, 0.01, 0.1, 0.5); }
      else { note(t, deg(d, oct), 2.4, vol * 0.6, "sine", 2600, 0.12, ((i % 2) - 0.5) * 0.8, 0.8); }
      t += def.style === "ambient" ? beat * (1.5 + rnd()) : len;
      if (t - t0 > 4 * beat * 2) break;
    }
  };
  for (let b = 0; b < bars; b += 2) {
    const t0 = b * 4 * beat;
    if (b < 2 && def.style !== "ambient") continue;
    const rest = (b / 2) % 4 === 3;
    if (!rest) phrase(t0, def.style === "ambient" ? 4 : 8, def.style === "oud" ? 0 : 1, def.style === "oud" ? 0.2 : 0.12);
    if (def.style === "oud" && b % 4 === 0 && b > 8) phrase(t0 + beat * 4, 5, 1, 0.1); // answer phrase an octave up
  }
  const out = await ctx.startRendering();
  return encodeWav(out);
}

function encodeWav(buf: AudioBuffer): Blob {
  const n = buf.length, ch = buf.numberOfChannels, sr = buf.sampleRate;
  const data = new DataView(new ArrayBuffer(44 + n * ch * 2));
  const wr = (o: number, s: string) => { for (let i = 0; i < s.length; i++) data.setUint8(o + i, s.charCodeAt(i)); };
  wr(0, "RIFF"); data.setUint32(4, 36 + n * ch * 2, true); wr(8, "WAVE"); wr(12, "fmt "); data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, ch, true);
  data.setUint32(24, sr, true); data.setUint32(28, sr * ch * 2, true); data.setUint16(32, ch * 2, true); data.setUint16(34, 16, true); wr(36, "data"); data.setUint32(40, n * ch * 2, true);
  const chans = Array.from({ length: ch }, (_, c) => buf.getChannelData(c));
  let peak = 0; for (const c of chans) for (let i = 0; i < n; i += 7) peak = Math.max(peak, Math.abs(c[i]));
  const g = peak > 0 ? 0.92 / peak : 1;
  let o = 44; for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) { const v = Math.max(-1, Math.min(1, chans[c][i] * g)); data.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true); o += 2; }
  return new Blob([data], { type: "audio/wav" });
}
