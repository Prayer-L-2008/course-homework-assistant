import { deflateSync } from 'node:zlib';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILD = path.join(ROOT, 'build');

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuffer = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function encodePng(size, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (distance) => clamp(0.5 - distance);

function roundedRect(x, y, cx, cy, hw, hh, radius) {
  const qx = Math.abs(x - cx) - (hw - radius);
  const qy = Math.abs(y - cy) - (hh - radius);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
}

function segmentDistance(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const length2 = dx * dx + dy * dy || 1;
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / length2);
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

function checkDistance(x, y, cx, cy, scale) {
  // Check mark: short down-stroke then long up-stroke.
  const a = segmentDistance(x, y, cx - 11 * scale, cy + 1 * scale, cx - 3 * scale, cy + 9 * scale);
  const b = segmentDistance(x, y, cx - 3 * scale, cy + 9 * scale, cx + 13 * scale, cy - 8 * scale);
  return Math.min(a, b);
}

function mixColor(base, color, alpha) {
  if (alpha <= 0) return base;
  const a = clamp(alpha);
  return [mix(base[0], color[0], a), mix(base[1], color[1], a), mix(base[2], color[2], a)];
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const scale = size / 256;
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      const x = (px + 0.5) / scale;
      const y = (py + 0.5) / scale;
      let color = [0, 0, 0];
      let alpha = 0;

      // Rounded gradient tile.
      const tile = roundedRect(x, y, 128, 128, 120, 120, 56);
      const tileA = smooth(tile) * scale;
      if (tileA > 0) {
        const t = clamp((x + y) / 512);
        let bg = [mix(30, 20, t), mix(58, 126, t), mix(138, 178, t)];
        const glow = Math.max(0, 1 - Math.hypot(x - 64, y - 48) / 220);
        bg = [bg[0] + glow * 16, bg[1] + glow * 20, bg[2] + glow * 18];
        const ring = Math.abs(roundedRect(x, y, 128, 128, 112, 112, 50));
        bg = mixColor(bg, [255, 255, 255], smooth(ring - 1) * 0.13);
        color = mixColor(color, bg, tileA);
        alpha = Math.max(alpha, tileA);
      }

      // Drop shadow behind the notepad.
      const shadow = roundedRect(x, y, 126, 134, 64, 80, 16);
      const shadowA = smooth(shadow) * 0.24 * (1 - clamp((y - 150) / 160));
      color = mixColor(color, [5, 15, 45], shadowA * alpha);

      // White sheet.
      const sheet = roundedRect(x, y, 122, 124, 62, 78, 16);
      const sheetA = smooth(sheet) * scale;
      if (sheetA > 0) {
        const sheen = clamp((x + y - 60) / 300);
        const paper = [mix(255, 235, sheen), mix(255, 246, sheen), mix(255, 252, sheen)];
        color = mixColor(color, paper, sheetA);
        alpha = Math.max(alpha, sheetA);
      }

      // Top colored header strip on the sheet.
      const header = roundedRect(x, y, 122, 69, 62, 23, 16);
      if (header < 0 && y < 68) {
        color = mixColor(color, [37, 99, 235], 0.96);
      }

      // Checklist rows: two checked boxes and one pending box, with text lines.
      const rows = [
        { y: 104, checked: true, width: 52, hue: [16, 185, 129] },
        { y: 132, checked: true, width: 42, hue: [37, 99, 235] },
        { y: 160, checked: false, width: 48, hue: [148, 163, 184] }
      ];
      for (const row of rows) {
        const box = roundedRect(x, y, 82, row.y, 11, 10, 5);
        const boxA = smooth(box) * scale;
        if (boxA > 0) {
          const fill = row.checked ? row.hue : [226, 232, 240];
          color = mixColor(color, fill, boxA);
        }
        if (row.checked) {
          const stroke = smooth(checkDistance(x, y, 82, row.y, 0.52) - 2.4) * scale;
          color = mixColor(color, [255, 255, 255], stroke);
        }
        const line = roundedRect(x, y, 104 + row.width / 2, row.y, row.width / 2, 4, 4);
        const lineA = smooth(line) * scale;
        if (lineA > 0) color = mixColor(color, row.checked ? [203, 213, 225] : [226, 232, 240], lineA);
      }

      // Success badge.
      const badgeCx = 186;
      const badgeCy = 188;
      const badge = Math.hypot(x - badgeCx, y - badgeCy);
      const badgeHalo = smooth(badge - 41) * scale;
      if (badgeHalo > 0) color = mixColor(color, [255, 255, 255], badgeHalo * 0.95);
      const badgeA = smooth(badge - 34) * scale;
      if (badgeA > 0) {
        const g = clamp((x + y - (badgeCx + badgeCy - 70)) / 140);
        const fill = [mix(16, 5, g), mix(185, 150, g), mix(129, 105, g)];
        color = mixColor(color, fill, badgeA);
        const highlight = smooth(badge - 33) * 0.25;
        color = mixColor(color, [255, 255, 255], highlight * smooth(badge - 33));
      }
      const tick = smooth(checkDistance(x, y, badgeCx, badgeCy, 1.05) - 5.2) * scale;
      if (tick > 0) color = mixColor(color, [255, 255, 255], tick);

      // Final alpha: badge and tile are opaque where drawn; compose on transparent canvas.
      const index = (py * size + px) * 4;
      const outAlpha = clamp(alpha);
      rgba[index] = Math.round(clamp(color[0], 0, 255));
      rgba[index + 1] = Math.round(clamp(color[1], 0, 255));
      rgba[index + 2] = Math.round(clamp(color[2], 0, 255));
      rgba[index + 3] = Math.round(outAlpha * 255);
    }
  }
  return rgba;
}

function buildIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = 6 + images.length * 16;
  for (const image of images) {
    const entry = Buffer.alloc(16);
    entry[0] = image.size >= 256 ? 0 : image.size;
    entry[1] = image.size >= 256 ? 0 : image.size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(image.png.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += image.png.length;
  }
  return Buffer.concat([header, ...entries, ...images.map((image) => image.png)]);
}

await mkdir(BUILD, { recursive: true });
const sizes = [16, 24, 32, 48, 64, 128, 256];
const images = [];
for (const size of sizes) {
  const png = encodePng(size, renderIcon(size));
  images.push({ size, png });
  if (size === 256) await writeFile(path.join(BUILD, 'icon-256.png'), png);
}
await writeFile(path.join(BUILD, 'icon.ico'), buildIco(images));
console.log(`已生成 build/icon.ico（${sizes.join('/')}）与 build/icon-256.png`);
