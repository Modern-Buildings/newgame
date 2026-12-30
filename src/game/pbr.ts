import * as THREE from "three";

/**
 * Procedural PBR texture factory.
 * Every surface gets a real albedo + tangent-space NORMAL map + ROUGHNESS map, all generated once
 * from a height field (Sobel -> normal, height/cavity -> roughness). No external downloads needed.
 */
export interface PBRMaps { normal: THREE.CanvasTexture; rough: THREE.CanvasTexture }

function mk(c: HTMLCanvasElement, srgb: boolean, repeat?: [number, number]) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  if (repeat) t.repeat.set(repeat[0], repeat[1]);
  return t;
}

/** height canvas -> {normal, roughness} maps. rough(h) maps a normalised height (0..1) to roughness 0..1 */
export function pbrFromHeight(
  size: number,
  drawHeight: (c: CanvasRenderingContext2D, w: number, h: number) => void,
  opts: { strength?: number; rough?: (h: number, x: number, y: number) => number; repeat?: [number, number] } = {},
): PBRMaps {
  const hc = document.createElement("canvas"); hc.width = hc.height = size;
  const hx = hc.getContext("2d")!;
  drawHeight(hx, size, size);
  const src = hx.getImageData(0, 0, size, size).data;
  const H = new Float32Array(size * size);
  for (let i = 0; i < H.length; i++) H[i] = (src[i * 4] * 0.3 + src[i * 4 + 1] * 0.59 + src[i * 4 + 2] * 0.11) / 255;
  const nc = document.createElement("canvas"); nc.width = nc.height = size;
  const rc = document.createElement("canvas"); rc.width = rc.height = size;
  const nx = nc.getContext("2d")!, rx = rc.getContext("2d")!;
  const ni = nx.createImageData(size, size), ri = rx.createImageData(size, size);
  const k = opts.strength ?? 2, rf = opts.rough ?? ((h) => 0.5 + (0.5 - h) * 0.5);
  const at = (x: number, y: number) => H[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1)) - (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1));
      const dy = (at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1)) - (at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1));
      let vx = -dx * k * 0.1, vy = dy * k * 0.1; const vz = 1; const l = Math.hypot(vx, vy, vz); vx /= l; vy /= l;
      const i = (y * size + x) * 4;
      ni.data[i] = (vx * 0.5 + 0.5) * 255; ni.data[i + 1] = (vy / 1 * 0.5 + 0.5) * 255; ni.data[i + 2] = (vz / l * 0.5 + 0.5) * 255; ni.data[i + 3] = 255;
      const r = Math.min(1, Math.max(0, rf(H[y * size + x], x, y))) * 255;
      ri.data[i] = ri.data[i + 1] = ri.data[i + 2] = r; ri.data[i + 3] = 255;
    }
  }
  nx.putImageData(ni, 0, 0); rx.putImageData(ri, 0, 0);
  return { normal: mk(nc, false, opts.repeat), rough: mk(rc, false, opts.repeat) };
}

/** fractal noise field painter (value noise, tileable by wrap) */
export function fbmPaint(c: CanvasRenderingContext2D, w: number, h: number, octaves = 5, base = 0.5, amp = 1, seed = 1) {
  const img = c.createImageData(w, h);
  const grids: Float32Array[] = []; const sizes: number[] = [];
  let s = seed * 9301 + 49297;
  const rnd = () => { s = (s * 9301 + 49297) % 233280; return s / 233280; };
  for (let o = 0; o < octaves; o++) { const n = 4 << o; sizes.push(n); const g = new Float32Array(n * n); for (let i = 0; i < g.length; i++) g[i] = rnd(); grids.push(g); }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0, a = 0.5, tot = 0;
    for (let o = 0; o < octaves; o++) {
      const n = sizes[o], fx = (x / w) * n, fy = (y / h) * n, x0 = Math.floor(fx), y0 = Math.floor(fy);
      const tx = fx - x0, ty = fy - y0, ux = tx * tx * (3 - 2 * tx), uy = ty * ty * (3 - 2 * ty);
      const g = grids[o], i00 = g[(y0 % n) * n + (x0 % n)], i10 = g[(y0 % n) * n + ((x0 + 1) % n)], i01 = g[((y0 + 1) % n) * n + (x0 % n)], i11 = g[((y0 + 1) % n) * n + ((x0 + 1) % n)];
      v += a * ((i00 + (i10 - i00) * ux) * (1 - uy) + (i01 + (i11 - i01) * ux) * uy); tot += a; a *= 0.5;
    }
    v = base + (v / tot - 0.5) * amp;
    const i = (y * w + x) * 4; const b = Math.min(255, Math.max(0, v * 255));
    img.data[i] = img.data[i + 1] = img.data[i + 2] = b; img.data[i + 3] = 255;
  }
  c.putImageData(img, 0, 0);
}
function speckle(c: CanvasRenderingContext2D, w: number, h: number, n: number, light: number, dark: number, sz = 2) {
  for (let i = 0; i < n; i++) {
    const v = Math.random();
    c.fillStyle = v > 0.5 ? `rgba(255,255,255,${light})` : `rgba(0,0,0,${dark})`;
    c.fillRect(Math.random() * w, Math.random() * h, 1 + Math.random() * sz, 1 + Math.random() * sz);
  }
}

// ---------------------------------------------------------------- material sets
export function asphaltMaps(): PBRMaps {
  return pbrFromHeight(512, (c, w, h) => {
    fbmPaint(c, w, h, 5, 0.5, 0.55, 3); c.globalAlpha = 0.9; speckle(c, w, h, 9000, 0.7, 0.5, 2); c.globalAlpha = 1;
  }, {
    strength: 3.2,
    // aggregate peaks are rougher, binder valleys + polished tyre lanes are glossier
    rough: (hh, x) => 0.78 + (hh - 0.5) * 0.5 - (Math.abs(((x / 512) % 1) - 0.3) < 0.07 || Math.abs(((x / 512) % 1) - 0.7) < 0.07 ? 0.18 : 0),
  });
}
export function stuccoMaps(): PBRMaps {
  return pbrFromHeight(256, (c, w, h) => { fbmPaint(c, w, h, 5, 0.5, 0.8, 5); speckle(c, w, h, 3000, 0.5, 0.4, 2); }, { strength: 3.4, rough: (hh) => 0.86 + (hh - 0.5) * 0.2 });
}
export function sandMaps(repeat: [number, number]): PBRMaps {
  return pbrFromHeight(256, (c, w, h) => {
    fbmPaint(c, w, h, 4, 0.5, 0.6, 9);
    // wind ripples
    c.globalAlpha = 0.28; c.strokeStyle = "#fff"; c.lineWidth = 3;
    for (let y = 0; y < h; y += 12) { c.beginPath(); for (let x = 0; x <= w; x += 8) c.lineTo(x, y + Math.sin(x * 0.05 + y) * 3); c.stroke(); }
    c.globalAlpha = 1;
  }, { strength: 2.6, rough: (hh) => 0.95 - hh * 0.1, repeat });
}
/** clear-coat "orange peel": very low amplitude dimpled normal + subtle roughness variation */
export function paintMaps(): PBRMaps {
  return pbrFromHeight(256, (c, w, h) => { fbmPaint(c, w, h, 4, 0.5, 0.5, 21); speckle(c, w, h, 800, 0.15, 0.1, 1); }, { strength: 0.8, rough: (hh) => 0.45 + (hh - 0.5) * 0.35, repeat: [3, 3] });
}
export function tireMaps(): PBRMaps {
  return pbrFromHeight(256, (c, w, h) => {
    c.fillStyle = "#808080"; c.fillRect(0, 0, w, h);
    // circumferential grooves (lathe v runs across the tread) + slanted tread blocks
    for (let i = 0; i < 4; i++) { c.fillStyle = "#0c0c0c"; c.fillRect(0, (i + 0.5) * (h / 4) - 7, w, 14); }
    for (let x = 0; x < w; x += 16) { c.fillStyle = "#1c1c1c"; c.save(); c.translate(x, 0); c.transform(1, 0, 0.5, 1, 0, 0); c.fillRect(0, 0, 4, h); c.restore(); }
    speckle(c, w, h, 2500, 0.25, 0.3, 1);
  }, { strength: 3, rough: (hh) => 0.9 - hh * 0.12, repeat: [3, 1] });
}
export function leatherMaps(): PBRMaps {
  return pbrFromHeight(128, (c, w, h) => { fbmPaint(c, w, h, 4, 0.55, 0.9, 33); c.strokeStyle = "rgba(0,0,0,.5)"; c.lineWidth = 1; for (let i = 0; i < 160; i++) { const x = Math.random() * w, y = Math.random() * h; c.beginPath(); c.arc(x, y, 2 + Math.random() * 3, 0, 6.3); c.stroke(); } }, { strength: 2.4, rough: (hh) => 0.5 + hh * 0.25, repeat: [4, 4] });
}
export function fabricMaps(): PBRMaps {
  return pbrFromHeight(128, (c, w, h) => {
    c.fillStyle = "#808080"; c.fillRect(0, 0, w, h);
    for (let i = 0; i < w; i += 3) { c.fillStyle = "#b0b0b0"; c.fillRect(i, 0, 1.6, h); }
    for (let i = 0; i < h; i += 3) { c.fillStyle = "rgba(0,0,0,.35)"; c.fillRect(0, i, w, 1.4); }
    speckle(c, w, h, 800, 0.2, 0.2, 1);
  }, { strength: 2.6, rough: () => 0.93, repeat: [6, 6] });
}
export function dashGrainMaps(): PBRMaps {
  return pbrFromHeight(128, (c, w, h) => { fbmPaint(c, w, h, 4, 0.5, 0.8, 44); speckle(c, w, h, 1800, 0.3, 0.35, 1); }, { strength: 2.8, rough: (hh) => 0.7 + hh * 0.2, repeat: [4, 4] });
}
export function brushedMetalMaps(): PBRMaps {
  return pbrFromHeight(128, (c, w, h) => {
    c.fillStyle = "#808080"; c.fillRect(0, 0, w, h);
    for (let i = 0; i < 700; i++) { c.fillStyle = Math.random() > 0.5 ? "rgba(255,255,255,.25)" : "rgba(0,0,0,.25)"; c.fillRect(0, Math.random() * h, w, 1); }
  }, { strength: 1.6, rough: (hh) => 0.25 + hh * 0.2 });
}
export function concreteMaps(): PBRMaps {
  return pbrFromHeight(256, (c, w, h) => { fbmPaint(c, w, h, 5, 0.5, 0.9, 61); speckle(c, w, h, 2500, 0.4, 0.45, 2); }, { strength: 3, rough: (hh) => 0.8 + (hh - 0.5) * 0.3 });
}
