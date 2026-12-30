import * as THREE from "three";
import { Sky } from "three/examples/jsm/objects/Sky.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { clamp, lerp, smooth } from "./util";


/** Procedural volumetric-looking cloud layer (fbm density, sun-side shading, silver lining). Included in the env capture => cloud reflections. */
function makeClouds() {
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.BackSide, fog: false,
    uniforms: { uTime: { value: 0 }, uSun: { value: new THREE.Vector3(0, 1, 0) }, uSunColor: { value: new THREE.Color(1, 1, 1) }, uCover: { value: 0.5 }, uBright: { value: 1 }, uDark: { value: 0 } },
    vertexShader: `varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `
      varying vec3 vP; uniform float uTime, uCover, uBright, uDark; uniform vec3 uSun, uSunColor;
      float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f); return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
      float fbm(vec2 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 6; i++){ s += a * n(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
      void main(){
        vec3 d = normalize(vP); if (d.y < 0.015) discard;
        vec2 uv = d.xz / (d.y + 0.22) * 1.35 + vec2(uTime * 0.004, uTime * 0.0016);
        float base = fbm(uv * 0.9);
        float det = fbm(uv * 3.1 + 4.0);
        float dens = base * 0.78 + det * 0.22;
        float th = 1.0 - uCover;
        float c = smoothstep(th, th + 0.28, dens);
        // light marching toward the sun (2 taps) for self-shadowing
        vec2 sd = normalize(uSun.xz + 1e-4) * 0.09;
        float d1 = fbm((uv + sd) * 0.9) * 0.78 + fbm((uv + sd) * 3.1 + 4.0) * 0.22;
        float d2 = fbm((uv + sd * 2.0) * 0.9) * 0.78 + fbm((uv + sd * 2.0) * 3.1 + 4.0) * 0.22;
        float occl = clamp((d1 - th) * 2.2 + (d2 - th) * 1.6, 0.0, 2.6);
        float lit = exp(-occl * 0.62);
        float sunAmt = max(dot(d, normalize(uSun)), 0.0);
        float lining = pow(sunAmt, 6.0) * (1.0 - c * 0.55) * 1.7;
        vec3 sunC = uSunColor * 1.35;
        vec3 ambient = vec3(0.44, 0.52, 0.68) * 0.72;
        vec3 col = mix(ambient, sunC, lit) * (0.82 + 0.3 * c) + sunC * lining * 0.55;
        col = mix(col, col * vec3(0.32, 0.35, 0.4), uDark);
        float a = c * smoothstep(0.015, 0.2, d.y);
        gl_FragColor = vec4(col * uBright, a * (1.0 - 0.15 * uDark * 0.0));
      }`,
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(3400, 40, 20), mat); m.renderOrder = -1; m.frustumCulled = false;
  return m;
}

/** Sky / sun / environment, driven by the clock (hours). */
export class Atmosphere {
  sky = new Sky();
  sun = new THREE.DirectionalLight(0xffffff, 3);
  moon = new THREE.DirectionalLight(0x6f8bd0, 0);
  hemi = new THREE.HemisphereLight(0xbcd2ff, 0xb59a74, 0.6);
  stars: THREE.Points;
  clouds = makeClouds();
  cloudsEnv!: THREE.Mesh;
  rain = 0; // 0..1 weather driver
  moonMesh: THREE.Mesh;
  sunDir = new THREE.Vector3(-1, 0.3, 0.1);
  elev = 0.3;
  night = 0;
  pmrem: THREE.PMREMGenerator;
  envScene = new THREE.Scene();
  envSky: THREE.Mesh;
  envRT: THREE.WebGLRenderTarget | null = null;
  lastEnv = -99;
  fog = new THREE.FogExp2(0xd8c4a0, 0.0005);
  sunColor = new THREE.Color();
  constructor(public scene: THREE.Scene, public renderer: THREE.WebGLRenderer) {
    this.sky.scale.setScalar(3600);
    scene.add(this.sky);
    scene.add(this.hemi);
    this.sun.castShadow = true;
    const sc = this.sun.shadow.camera;
    sc.left = -52; sc.right = 52; sc.top = 52; sc.bottom = -52; sc.near = 1; sc.far = 420;
    this.sun.shadow.mapSize.set(4096, 4096); this.sun.shadow.radius = 3.2; // PCF Vogel-disk soft penumbra
    this.sun.shadow.bias = -0.0002; this.sun.shadow.normalBias = 0.05;
    scene.add(this.sun, this.sun.target, this.moon, this.moon.target);
    scene.fog = this.fog;
    // stars
    const n = 1800, p = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const u = Math.random() * 2 * Math.PI, v = Math.acos(Math.random() * 0.98 + 0.02);
      p[i * 3] = Math.cos(u) * Math.sin(v) * 3300; p[i * 3 + 1] = Math.cos(v) * 3300; p[i * 3 + 2] = Math.sin(u) * Math.sin(v) * 3300;
    }
    const sg = new THREE.BufferGeometry(); sg.setAttribute("position", new THREE.BufferAttribute(p, 3));
    this.stars = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xffffff, size: 5, sizeAttenuation: false, transparent: true, opacity: 0, fog: false, depthWrite: false }));
    scene.add(this.stars);
    scene.add(this.clouds);
    this.moonMesh = new THREE.Mesh(new THREE.SphereGeometry(90, 24, 16), new THREE.MeshBasicMaterial({ color: 0xf4efe0, fog: false, transparent: true }));
    this.moonMesh.position.set(1800, 1500, 900);
    scene.add(this.moonMesh);
    this.moon.position.copy(this.moonMesh.position).normalize().multiplyScalar(300);
    this.pmrem = new THREE.PMREMGenerator(renderer);
    const eg = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), this.sky.material);
    eg.scale.setScalar(3600); this.envSky = eg;
    this.envScene.add(eg);
    this.cloudsEnv = new THREE.Mesh(this.clouds.geometry, this.clouds.material); this.cloudsEnv.renderOrder = -1; this.envScene.add(this.cloudsEnv);
    const ground = new THREE.Mesh(new THREE.CircleGeometry(3000, 24).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x6b5a40 }));
    ground.position.y = -2; this.envScene.add(ground);
    this.groundMat = ground.material as THREE.MeshBasicMaterial;
  }
  groundMat: THREE.MeshBasicMaterial;

  setTime(h: number, focus: THREE.Vector3, realTime: number, forceEnv = false) {
    // sun path: rises 06:15 east, sets 18:15 west. Salalah is ~17N so the sun transits slightly south
    const p = ((h - 6.25) / 12) * Math.PI;
    const el = Math.sin(p) * 1.25 * (h > 6 && h < 19 ? 1 : 1) + (h < 6.25 || h > 18.25 ? Math.sin(p) * 0.2 : 0);
    const dir = new THREE.Vector3(Math.cos(p), Math.sin(p) * 0.95, 0.28 * Math.sin(p) - 0.05 * Math.cos(p)).normalize();
    void el;
    this.sunDir.copy(dir);
    this.elev = dir.y;
    const day = smooth(-0.12, 0.2, dir.y);
    this.night = 1 - smooth(-0.22, 0.02, dir.y);
    const u = this.sky.material.uniforms;
    u.sunPosition.value.copy(dir);
    u.turbidity.value = lerp(7.5, 2.6, smooth(0, 0.6, dir.y));
    u.rayleigh.value = lerp(2.6, 1.1, smooth(0, 0.5, dir.y)) + (1 - smooth(-0.05, 0.12, dir.y)) * 0.6;
    u.mieCoefficient.value = 0.0042;
    u.mieDirectionalG.value = 0.92;
    // clouds + weather
    const cu = (this.clouds.material as THREE.ShaderMaterial).uniforms;
    const wet = this.rain;
    cu.uSun.value.copy(dir); cu.uTime.value = realTime;
    cu.uCover.value = 0.5 + 0.42 * wet; cu.uDark.value = wet * 0.8;
    cu.uBright.value = lerp(0.8, 0.06, this.night) * (1 - 0.35 * wet);
    cu.uSunColor.value.copy(this.sunColor);
    // sun light
    this.sun.position.copy(focus).addScaledVector(dir, 220);
    this.sun.target.position.copy(focus);
    const warm = new THREE.Color(1.0, 0.97, 0.9), low = new THREE.Color(1.0, 0.5, 0.2);
    this.sunColor.copy(low).lerp(warm, smooth(0.02, 0.5, dir.y));
    this.sun.color.copy(this.sunColor);
    this.sun.intensity = 2.3 * smooth(-0.04, 0.07, dir.y) * (0.55 + 0.45 * smooth(0, 0.35, dir.y)) * (1 - 0.7 * wet);
    this.sun.castShadow = dir.y > 0.01;
    this.moon.position.copy(focus).add(new THREE.Vector3(120, 160, 70));
    this.moon.target.position.copy(focus);
    this.moon.intensity = 0.5 * this.night;
    this.hemi.color.setRGB(0.55, 0.65, 0.85).lerp(new THREE.Color(0.2, 0.28, 0.5), this.night);
    this.hemi.groundColor.setRGB(0.7, 0.55, 0.38).lerp(new THREE.Color(0.1, 0.09, 0.1), this.night);
    this.hemi.intensity = lerp(0.5, 0.18, this.night) * (0.6 + 0.4 * day) * (1 + 0.5 * wet);
    const fogDay = new THREE.Color(0.86, 0.76, 0.6), fogSet = new THREE.Color(0.95, 0.52, 0.32), fogNight = new THREE.Color(0.03, 0.05, 0.1);
    const f = fogDay.clone().lerp(fogSet, 1 - smooth(0.0, 0.45, dir.y)).lerp(fogNight, this.night);
    f.lerp(new THREE.Color(0.38, 0.4, 0.43).multiplyScalar(lerp(1, 0.12, this.night)), wet * 0.7);
    this.fog.color.copy(f);
    this.fog.density = lerp(0.00055, 0.0009, 1 - smooth(0, 0.4, dir.y)) * (1 + this.night * 0.3) * (1 + wet * 3.2);
    (this.scene.background as unknown) = null;
    this.renderer.toneMappingExposure = lerp(0.74, 1.3, this.night) * lerp(0.95, 1, smooth(0, 0.3, dir.y)) * (1 - 0.12 * wet);
    (this.stars.material as THREE.PointsMaterial).opacity = clamp((this.night - 0.35) * 1.6, 0, 1);
    (this.moonMesh.material as THREE.MeshBasicMaterial).opacity = clamp((this.night - 0.4) * 1.5, 0, 1);
    this.stars.position.copy(focus); this.moonMesh.position.set(focus.x + 1800, 1500, focus.z + 900);
    this.sky.position.copy(focus); this.sky.position.y = 0; this.clouds.position.copy(focus); this.clouds.position.y = 0;
    this.envSky.position.set(0, 0, 0);
    this.groundMat.color.setRGB(0.42, 0.35, 0.25).multiplyScalar(lerp(1, 0.08, this.night) * (0.35 + 0.65 * smooth(0, 0.4, dir.y)));
    if (forceEnv || realTime - this.lastEnv > (wet > 0.05 && wet < 0.95 ? 2.5 : 6)) {
      this.lastEnv = realTime;
      const old = this.envRT;
      this.envRT = this.pmrem.fromScene(this.envScene, 0.02, 1, 5000);
      this.scene.environment = this.envRT.texture;
      old?.dispose();
    }
    this.scene.environmentIntensity = lerp(0.7, 0.3, this.night) * (1 - 0.25 * wet);
  }
}

const CineShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uSun: { value: new THREE.Vector2(0.5, 0.5) },
    uSunColor: { value: new THREE.Color(1, 0.7, 0.4) },
    uGod: { value: 0.6 }, uThresh: { value: 3.0 },
    uRadial: { value: 0 }, uPan: { value: new THREE.Vector2() },
    uVig: { value: 0.5 }, uGrain: { value: 0.035 }, uCA: { value: 0.0015 },
    uTime: { value: 0 }, uAspect: { value: 1.6 }, uBlur: { value: 1 },
    uGrade: { value: 1 }, uShadowTint: { value: new THREE.Color(0.86, 0.98, 1.08) }, uHighTint: { value: new THREE.Color(1.1, 1.0, 0.86) }, uSat: { value: 1.12 }, uCon: { value: 1.1 },
  },
  vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);} `,
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform vec2 uSun; uniform vec3 uSunColor; uniform float uGod, uThresh, uRadial, uVig, uGrain, uCA, uTime, uAspect, uBlur, uGrade, uSat, uCon; uniform vec3 uShadowTint, uHighTint;
    uniform vec2 uPan; varying vec2 vUv;
    float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)))*43758.5453); }
    // cinematic colour grade in linear HDR: split-toning (teal shadows / warm highlights), S-curve contrast, saturation
    vec3 grade(vec3 c){
      c = clamp(c, vec3(0.0), vec3(800.0)); // keep the half-float pipeline finite (sun disc is extremely bright)
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      float sh = 1.0 - smoothstep(0.0, 0.55, l), hi = smoothstep(0.35, 2.2, l);
      c = mix(c, c * uShadowTint, sh * uGrade);
      c = mix(c, c * uHighTint, hi * uGrade);
      float l2 = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l2), c, mix(1.0, uSat, uGrade));
      c = pow(max(c, vec3(0.0)) / 0.18, vec3(mix(1.0, uCon, uGrade))) * 0.18;
      return c;
    }
    void main(){
      vec2 uv = vUv; vec2 c = vec2(0.5);
      vec2 dir = (uv - c) * uRadial + uPan;
      vec3 col = vec3(0.0);
      const int N = 9;
      if (uBlur > 0.5 && (abs(uRadial) + length(uPan)) > 0.0005) {
        for (int i = 0; i < N; i++) { float t = float(i)/float(N-1) - 0.5; col += texture2D(tDiffuse, uv + dir * t).rgb; }
        col /= float(N);
      } else col = texture2D(tDiffuse, uv).rgb;
      vec2 ca = (uv - c) * uCA;
      col.r = mix(col.r, texture2D(tDiffuse, uv + ca).r, 0.8);
      col.b = mix(col.b, texture2D(tDiffuse, uv - ca).b, 0.8);
      // volumetric light shafts (screen-space radial march toward the sun)
      if (uGod > 0.001) {
        const int GN = 36;
        vec2 delta = (uSun - uv) / float(GN) * 0.9;
        vec2 p = uv; float illum = 1.0; float acc = 0.0;
        float j = hash(uv * 800.0 + uTime);
        p += delta * j;
        for (int i = 0; i < GN; i++) {
          p += delta;
          vec3 s = texture2D(tDiffuse, p).rgb;
          float l = max(0.0, dot(s, vec3(0.3,0.59,0.11)) - uThresh);
          acc += min(l, 3.0) * illum;
          illum *= 0.955;
        }
        float fall = 1.0 - smoothstep(0.2, 1.6, length((uSun - uv) * vec2(uAspect, 1.0)));
        col += uSunColor * acc / float(GN) * uGod * (0.25 + 0.75 * fall);
      }
      col = grade(col);
      // vignette + grain
      float v = smoothstep(0.95, 0.25, length((uv - c) * vec2(uAspect * 0.62, 1.0)));
      col *= mix(1.0 - uVig, 1.0, v);
      col += (hash(uv * 1000.0 + uTime) - 0.5) * uGrain;
      gl_FragColor = vec4(col, 1.0);
    }`,
};

export class Post {
  composer: EffectComposer;
  bloom: UnrealBloomPass;
  cine: ShaderPass;
  constructor(public renderer: THREE.WebGLRenderer, scene: THREE.Scene, public camera: THREE.PerspectiveCamera, w: number, h: number) {
    const rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(renderer, rt);
    this.composer.addPass(new RenderPass(scene, camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(w, h), 0.25, 0.6, 2.6);
    this.composer.addPass(this.bloom);
    this.cine = new ShaderPass(CineShader as never);
    this.composer.addPass(this.cine);
    this.composer.addPass(new OutputPass());
  }
  resize(w: number, h: number) { this.composer.setSize(w, h); this.cine.uniforms.uAspect.value = w / h; }
  u(name: string) { return this.cine.uniforms[name]; }
  render() { this.composer.render(); }
}
