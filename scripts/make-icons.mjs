// Generates the app icons (PNG + SVG) with no dependencies.
// Design: black rounded tile, two stacked clip cards in the topic colours
// (orange and cyan), and a play triangle on the front card.
import { deflateSync, crc32 } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const out = fileURLToPath(new URL('../docs/icons/', import.meta.url));
mkdirSync(out, { recursive: true });

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const BG = hex('#0b0d12');
const ORANGE = hex('#f8961e');
const CYAN = hex('#4cc9f0');
const WHITE = [255, 255, 255];

// Signed distance to a rounded rectangle centred at (cx, cy).
function sdRoundRect(x, y, cx, cy, hw, hh, r) {
  const qx = Math.abs(x - cx) - hw + r;
  const qy = Math.abs(y - cy) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}
function inTriangle(x, y, [ax, ay], [bx, by], [cx, cy]) {
  const s = (px, py, qx, qy, rx, ry) => (px - rx) * (qy - ry) - (qx - rx) * (py - ry);
  const d1 = s(x, y, ax, ay, bx, by), d2 = s(x, y, bx, by, cx, cy), d3 = s(x, y, cx, cy, ax, ay);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}

// Scene in unit coordinates (0..1). `pad` shrinks content for maskable icons.
function shade(u, v, { tile, pad }) {
  const k = (t) => 0.5 + (t - 0.5) / pad;
  const x = k(u), y = k(v);
  let col = null;
  if (tile) {
    if (sdRoundRect(u, v, 0.5, 0.5, 0.5, 0.5, 0.22) > 0) return null; // transparent outside tile
  }
  col = BG;
  // Back card (orange), tilted offset.
  if (sdRoundRect(x, y, 0.58, 0.44, 0.2, 0.3, 0.06) < 0) col = ORANGE;
  // Front card (cyan).
  if (sdRoundRect(x, y, 0.44, 0.56, 0.2, 0.3, 0.06) < 0) col = CYAN;
  // Play triangle.
  if (inTriangle(x, y, [0.37, 0.45], [0.37, 0.67], [0.55, 0.56])) col = WHITE;
  return col;
}

function render(size, opts) {
  const SS = 4;
  const px = Buffer.alloc(size * size * 4);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sj = 0; sj < SS; sj++) {
        for (let si = 0; si < SS; si++) {
          const c = shade((i + (si + 0.5) / SS) / size, (j + (sj + 0.5) / SS) / size, opts);
          if (!c) continue;
          r += c[0]; g += c[1]; b += c[2]; a += 1;
        }
      }
      const o = (j * size + i) * 4;
      if (a) { px[o] = r / a; px[o + 1] = g / a; px[o + 2] = b / a; }
      px[o + 3] = Math.round((a / (SS * SS)) * 255);
    }
  }
  return png(size, size, px);
}

function png(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

writeFileSync(`${out}icon-192.png`, render(192, { tile: true, pad: 1 }));
writeFileSync(`${out}icon-512.png`, render(512, { tile: true, pad: 1 }));
writeFileSync(`${out}maskable-512.png`, render(512, { tile: false, pad: 0.78 }));
writeFileSync(`${out}apple-touch-icon.png`, render(180, { tile: false, pad: 0.9 }));
writeFileSync(`${out}icon.svg`, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
<rect width="100" height="100" rx="22" fill="#0b0d12"/>
<rect x="38" y="14" width="40" height="60" rx="6" fill="#f8961e"/>
<rect x="24" y="26" width="40" height="60" rx="6" fill="#4cc9f0"/>
<path d="M37 45v22l18-11z" fill="#fff"/>
</svg>
`);
console.log('Icons written to', out);
