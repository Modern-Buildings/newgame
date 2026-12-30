import * as THREE from "three";
import { clamp } from "./util";

const V = THREE.Vector3;

/** Soft billboard particle pool (smoke, dust, exhaust) – real sprites with per-particle size/alpha/colour. */
export class SmokeSystem {
  points: THREE.Points;
  private n: number;
  private pos: Float32Array; private vel: Float32Array; private life: Float32Array; private maxLife: Float32Array;
  private s0: Float32Array; private s1: Float32Array; private a0: Float32Array; private col: Float32Array; private rise: Float32Array;
  private aSize: Float32Array; private aAlpha: Float32Array;
  private head = 0;
  mat: THREE.ShaderMaterial;
  enabled = true;
  constructor(n = 900) {
    this.n = n;
    this.pos = new Float32Array(n * 3); this.vel = new Float32Array(n * 3); this.life = new Float32Array(n).fill(0); this.maxLife = new Float32Array(n).fill(1);
    this.s0 = new Float32Array(n); this.s1 = new Float32Array(n); this.a0 = new Float32Array(n); this.col = new Float32Array(n * 3); this.rise = new Float32Array(n);
    this.aSize = new Float32Array(n); this.aAlpha = new Float32Array(n);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute("aSize", new THREE.BufferAttribute(this.aSize, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute("aAlpha", new THREE.BufferAttribute(this.aAlpha, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute("aColor", new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { uScale: { value: 600 }, uLight: { value: new THREE.Color(1, 1, 1) } },
      vertexShader: `attribute float aSize; attribute float aAlpha; attribute vec3 aColor; varying float vA; varying vec3 vC;
        uniform float uScale;
        void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); gl_Position = projectionMatrix * mv; gl_PointSize = aSize * uScale / max(0.1, -mv.z); vA = aAlpha; vC = aColor; }`,
      fragmentShader: `varying float vA; varying vec3 vC; uniform vec3 uLight;
        void main(){ vec2 p = gl_PointCoord - 0.5; float r = length(p) * 2.0; if (r > 1.0) discard;
          float n = fract(sin(dot(floor(gl_PointCoord * 6.0), vec2(12.9898, 78.233))) * 43758.5453);
          float a = smoothstep(1.0, 0.15, r) * vA * (0.8 + 0.2 * n);
          gl_FragColor = vec4(vC * uLight, a); }`,
    });
    this.points = new THREE.Points(g, this.mat);
    this.points.frustumCulled = false; this.points.renderOrder = 5;
  }
  emit(p: THREE.Vector3, v: THREE.Vector3, size0: number, size1: number, alpha: number, life: number, color: THREE.Color | number[], rise = 0.3) {
    if (!this.enabled) return;
    const i = this.head; this.head = (this.head + 1) % this.n;
    this.pos[i * 3] = p.x; this.pos[i * 3 + 1] = p.y; this.pos[i * 3 + 2] = p.z;
    this.vel[i * 3] = v.x; this.vel[i * 3 + 1] = v.y; this.vel[i * 3 + 2] = v.z;
    this.life[i] = life; this.maxLife[i] = life; this.s0[i] = size0; this.s1[i] = size1; this.a0[i] = alpha; this.rise[i] = rise;
    if (Array.isArray(color)) { this.col[i * 3] = color[0]; this.col[i * 3 + 1] = color[1]; this.col[i * 3 + 2] = color[2]; } else { this.col[i * 3] = color.r; this.col[i * 3 + 1] = color.g; this.col[i * 3 + 2] = color.b; }
  }
  update(dt: number, fovDeg: number, height: number, light: THREE.Color) {
    this.mat.uniforms.uScale.value = height / (2 * Math.tan((fovDeg * Math.PI) / 360));
    this.mat.uniforms.uLight.value.copy(light);
    const damp = Math.exp(-1.6 * dt);
    for (let i = 0; i < this.n; i++) {
      if (this.life[i] <= 0) { this.aAlpha[i] = 0; this.aSize[i] = 0; continue; }
      this.life[i] -= dt;
      const t = 1 - this.life[i] / this.maxLife[i];
      this.vel[i * 3] *= damp; this.vel[i * 3 + 2] *= damp; this.vel[i * 3 + 1] = this.vel[i * 3 + 1] * damp + this.rise[i] * dt;
      this.pos[i * 3] += this.vel[i * 3] * dt; this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt; this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      this.aSize[i] = this.s0[i] + (this.s1[i] - this.s0[i]) * Math.sqrt(t);
      this.aAlpha[i] = this.a0[i] * (1 - t) * Math.min(1, t * 8);
    }
    const g = this.points.geometry;
    (g.attributes.position as THREE.BufferAttribute).needsUpdate = true; (g.attributes.aSize as THREE.BufferAttribute).needsUpdate = true;
    (g.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true; (g.attributes.aColor as THREE.BufferAttribute).needsUpdate = true;
  }
}

/** Collision sparks (additive, gravity). */
export class Sparks {
  points: THREE.Points; private n = 160; private pos = new Float32Array(160 * 3); private vel = new Float32Array(160 * 3); private life = new Float32Array(160); private head = 0;
  constructor() {
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.points = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffb060, size: 0.09, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    this.points.frustumCulled = false; this.pos.fill(-9999);
  }
  burst(p: THREE.Vector3, n: number, power: number) {
    for (let k = 0; k < n; k++) {
      const i = this.head; this.head = (this.head + 1) % this.n;
      this.pos[i * 3] = p.x; this.pos[i * 3 + 1] = p.y; this.pos[i * 3 + 2] = p.z;
      this.vel[i * 3] = (Math.random() - 0.5) * power; this.vel[i * 3 + 1] = Math.random() * power * 0.7; this.vel[i * 3 + 2] = (Math.random() - 0.5) * power; this.life[i] = 0.4 + Math.random() * 0.5;
    }
  }
  update(dt: number) {
    for (let i = 0; i < this.n; i++) {
      if (this.life[i] <= 0) { this.pos[i * 3 + 1] = -9999; continue; }
      this.life[i] -= dt; this.vel[i * 3 + 1] -= 9.8 * dt;
      this.pos[i * 3] += this.vel[i * 3] * dt; this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt; this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
    }
    (this.points.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }
}

/** GPU-animated rain streaks wrapped around the camera. */
export class Rain {
  mesh: THREE.LineSegments; mat: THREE.ShaderMaterial; amount = 0;
  constructor(n = 3200) {
    const p = new Float32Array(n * 6), e = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) { const x = Math.random(), y = Math.random(), z = Math.random(); for (let k = 0; k < 2; k++) { p[i * 6 + k * 3] = x; p[i * 6 + k * 3 + 1] = y; p[i * 6 + k * 3 + 2] = z; e[i * 2 + k] = k; } }
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(p, 3)); g.setAttribute("aEnd", new THREE.BufferAttribute(e, 1));
    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { uTime: { value: 0 }, uCam: { value: new V() }, uOpacity: { value: 0 }, uLight: { value: new THREE.Color(1, 1, 1) } },
      vertexShader: `attribute float aEnd; uniform float uTime; uniform vec3 uCam; varying float vE;
        void main(){ vec3 box = vec3(46.0, 28.0, 46.0);
          vec3 q = position * box + vec3(uTime * 2.5, -uTime * 17.0, uTime * 0.6);
          vec3 rel = mod(q - uCam, box) - box * 0.5;
          vec3 w = uCam + rel + aEnd * vec3(-0.18, 0.95, -0.03) * 0.75;
          vE = aEnd; gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0); }`,
      fragmentShader: `uniform float uOpacity; uniform vec3 uLight; varying float vE;
        void main(){ gl_FragColor = vec4(vec3(0.72, 0.78, 0.88) * uLight, uOpacity * (0.25 + 0.75 * vE)); }`,
    });
    this.mesh = new THREE.LineSegments(g, this.mat); this.mesh.frustumCulled = false; this.mesh.renderOrder = 6; this.mesh.visible = false;
  }
  update(t: number, cam: THREE.Vector3, light: THREE.Color) {
    this.mat.uniforms.uTime.value = t; this.mat.uniforms.uCam.value.copy(cam); this.mat.uniforms.uLight.value.copy(light);
    this.mat.uniforms.uOpacity.value = this.amount * 0.5; this.mesh.visible = this.amount > 0.02;
  }
}

/** Persistent skid marks (ring buffer of ribbon quads, fading with age). */
export class SkidMarks {
  mesh: THREE.Mesh; private n = 700; private pos = new Float32Array(700 * 4 * 3); private alpha = new Float32Array(700 * 4); private age = new Float32Array(700).fill(1e9); private base = new Float32Array(700);
  private head = 0; private last: (THREE.Vector3 | null)[] = [null, null, null, null]; 
  private t = 0;
  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute("aAlpha", new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    const idx: number[] = []; for (let i = 0; i < this.n; i++) idx.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 1, i * 4 + 3, i * 4 + 2);
    g.setIndex(idx);
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -8,
      vertexShader: `attribute float aAlpha; varying float vA; void main(){ vA = aAlpha; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `varying float vA; void main(){ gl_FragColor = vec4(0.02,0.02,0.02,vA); }`,
    }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 3; this.pos.fill(0);
  }
  /** call per wheel each frame. mark=false breaks the ribbon. */
  add(i: number, p: THREE.Vector3, mark: boolean, strength: number, halfW = 0.1) {
    if (!mark) { this.last[i] = null; return; }
    const prev = this.last[i];
    if (prev && prev.distanceToSquared(p) > 0.04) {
      const d = p.clone().sub(prev); d.y = 0; const len = d.length(); d.divideScalar(len || 1);
      const nx = -d.z * halfW, nz = d.x * halfW;
      const k = this.head; this.head = (this.head + 1) % this.n;
      const o = k * 12;
      this.pos[o] = prev.x + nx; this.pos[o + 1] = prev.y; this.pos[o + 2] = prev.z + nz;
      this.pos[o + 3] = prev.x - nx; this.pos[o + 4] = prev.y; this.pos[o + 5] = prev.z - nz;
      this.pos[o + 6] = p.x + nx; this.pos[o + 7] = p.y; this.pos[o + 8] = p.z + nz;
      this.pos[o + 9] = p.x - nx; this.pos[o + 10] = p.y; this.pos[o + 11] = p.z - nz;
      this.age[k] = 0; this.base[k] = clamp(strength, 0, 1) * 0.62;
      for (let q = 0; q < 4; q++) this.alpha[k * 4 + q] = this.base[k];
      (this.mesh.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (this.mesh.geometry.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
    }
    if (!prev || prev.distanceToSquared(p) > 0.04) this.last[i] = p.clone();
  }
  update(dt: number) {
    this.t -= dt; if (this.t > 0) return; this.t = 0.5;
    for (let k = 0; k < this.n; k++) {
      this.age[k] += 0.5; const a = this.base[k] * clamp(1 - this.age[k] / 90, 0, 1);
      for (let q = 0; q < 4; q++) this.alpha[k * 4 + q] = a;
    }
    (this.mesh.geometry.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
  }
}

/** Volumetric headlight beams (fresnel-faded additive cones – visible in haze, dust, rain and darkness). */
export class LightCones {
  group = new THREE.Group(); mats: THREE.ShaderMaterial[] = [];
  constructor(lampX: number, lampY: number, lampZ: number) {
    for (const sd of [1, -1]) {
      const geo = new THREE.ConeGeometry(3.4, 26, 32, 1, true); geo.translate(0, -13, 0); geo.rotateX(-Math.PI / 2 + 0.06); // apex at origin pointing +z
      const mat = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
        uniforms: { uI: { value: 0 }, uColor: { value: new THREE.Color(1.0, 0.92, 0.75) } },
        vertexShader: `varying vec3 vN; varying vec3 vV; varying float vT;
          void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); vT = clamp(position.z / 26.0, 0.0, 1.0); gl_Position = projectionMatrix * mv; }`,
        fragmentShader: `uniform float uI; uniform vec3 uColor; varying vec3 vN; varying vec3 vV; varying float vT;
          void main(){ float f = abs(dot(normalize(vN), normalize(vV))); float edge = pow(f, 1.6);
            float fall = pow(1.0 - vT, 1.8) * smoothstep(0.0, 0.06, vT);
            gl_FragColor = vec4(uColor * uI * edge * fall, 1.0); }`,
      });
      const m = new THREE.Mesh(geo, mat); m.position.set(sd * lampX, lampY, lampZ); m.frustumCulled = false; m.renderOrder = 7;
      this.group.add(m); this.mats.push(mat);
    }
  }
  set(i: number) { for (const m of this.mats) m.uniforms.uI.value = i; this.group.visible = i > 0.003; }
}
