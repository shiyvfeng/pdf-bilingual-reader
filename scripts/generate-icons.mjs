// Generates the toolbar/store icons as PNGs with no external deps — a flat
// two-tone rounded square (light left = original, blue right = translation)
// that reads as "side-by-side panes" even at 16px. Run: npm run icons
import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

function png(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter type none
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}

function makeIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const r = Math.max(2, Math.floor(size * 0.18));
  const mid = Math.floor(size / 2);
  const divider = Math.max(1, Math.floor(size * 0.03));
  const light = [226, 232, 240, 255];
  const blue = [37, 99, 235, 255];
  const white = [255, 255, 255, 255];
  const inRound = (x, y) => {
    const cx = Math.min(x, size - 1 - x);
    const cy = Math.min(y, size - 1 - y);
    if (cx >= r || cy >= r) return true;
    const dx = r - cx;
    const dy = r - cy;
    return dx * dx + dy * dy <= r * r;
  };
  const put = (x, y, [R, G, B, A]) => {
    const i = (y * size + x) * 4;
    rgba[i] = R;
    rgba[i + 1] = G;
    rgba[i + 2] = B;
    rgba[i + 3] = A;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!inRound(x, y)) put(x, y, [0, 0, 0, 0]);
      else if (Math.abs(x - mid) < divider) put(x, y, white);
      else put(x, y, x < mid ? light : blue);
    }
  }
  return png(size, size, rgba);
}

mkdirSync("icons", { recursive: true });
for (const s of [16, 32, 48, 128]) writeFileSync(`icons/icon${s}.png`, makeIcon(s));
console.log("icons written: 16, 32, 48, 128");
