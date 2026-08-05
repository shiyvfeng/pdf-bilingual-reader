// Figure / table detection for the bilingual viewer (roadmap §2).
//
// Problem: when we translate only a page's *text*, its figures disappear and its
// tables turn to garble (cells linearised into the prose). Fix, per the user's
// call: don't reconstruct figures/tables — *crop them as images* and drop them
// back into the translation column at the right reading position.
//
// This module is the pure, DOM-free, pdf.js-free half so it can be unit-tested
// under Node. It works purely on geometry the caller extracts from pdf.js:
//   - `images`: bounding boxes of painted image XObjects (raster figures)
//   - `paths` : bounding boxes of vector path ops + image masks (vector ink)
//   - `textItems`: { x0,y0,x1,y1, str, hasEOL } per text-content item
//   - `pageView`: the page MediaBox [vx0, vy0, vx1, vy1]
// All boxes are in PDF user space (origin bottom-left, y up), as pdf.js reports.
//
// The detector is deliberately *conservative and additive*: a missed figure just
// looks like today (absent), but a false positive removes real prose from the
// translation. So we only keep a region when it's clearly graphic/tabular, and a
// region that looks like a paragraph of prose is dropped, never cropped.

// Lenient on match (a cheaper model may emit "{{FIGURE 1}}" or add spaces) but
// `marker()` always writes the canonical form the prompt asks the model to keep.
export const MARKER_RE = /\{\{\s*FIGURE[_ ]?(\d+)\s*\}\}/g;
export const marker = (id) => `{{FIGURE_${id}}}`;

// ----- tiny rect helpers (user space, [x0,y0,x1,y1]) -----

const area = (b) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
const intersectArea = (a, b) => {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  return w > 0 && h > 0 ? w * h : 0;
};
const union = (a, b) => [
  Math.min(a[0], b[0]),
  Math.min(a[1], b[1]),
  Math.max(a[2], b[2]),
  Math.max(a[3], b[3]),
];
const centerIn = (item, b, padX, padY) =>
  item.cx >= b[0] - padX &&
  item.cx <= b[2] + padX &&
  item.cy >= b[1] - padY &&
  item.cy <= b[3] + padY;

// Long text fragments are usually prose lines, not compact table cells. Two of
// them on the same baseline are especially characteristic of a two-column
// paper: treating that baseline as a table row can make the table grow across
// almost the whole page. Keep this deliberately simple and conservative.
const isLongText = (item) => (item.str || "").trim().length >= 25;

// A table of contents often has exactly the same geometry as a three-column
// table (section number | dotted title | page number). Dot leaders are semantic
// navigation, though, and should remain text so the translator can translate
// the section titles.
const hasDotLeader = (items) =>
  items.some((item) => /(?:\.\s*){4,}/.test((item.str || "").trim()));

// Top-left-origin fractions of the page, for cropping off the rendered canvas.
function toFrac(box, view) {
  const [vx0, vy0, vx1, vy1] = view;
  const pw = vx1 - vx0;
  const ph = vy1 - vy0;
  const clamp = (n) => Math.min(1, Math.max(0, n));
  return {
    left: clamp((box[0] - vx0) / pw),
    right: clamp((box[2] - vx0) / pw),
    top: clamp((vy1 - box[3]) / ph), // user-y top (box[3]) → distance from page top
    bottom: clamp((vy1 - box[1]) / ph),
  };
}

// ----- borderless-table detection (text layout only) -----

// Many academic tables have NO ruling lines, so the vector/image pass can't see
// them — their cells then linearise into the prose and the translator garbles
// the numbers. We catch them from text geometry: ≥3 vertically-contiguous rows
// whose cells line up into ≥3 shared columns. Column alignment is what separates
// a table from prose (prose lines, even with inline citations, don't align).
function detectTextTables(textItems, pageView) {
  const [vx0, vy0, vx1, vy1] = pageView;
  const pw = vx1 - vx0;
  const toks = textItems.filter((t) => t.str && t.str.trim());
  if (toks.length < 9) return [];

  const heights = toks.map((t) => t.y1 - t.y0).filter((h) => h > 0).sort((a, b) => a - b);
  const lh = heights[Math.floor(heights.length / 2)] || 10;
  const yTol = Math.max(2, lh * 0.6);

  // Group tokens into rows by baseline y (top→bottom).
  const rows = [];
  for (const t of toks.slice().sort((a, b) => b.y0 - a.y0)) {
    const last = rows[rows.length - 1];
    if (last && Math.abs(last.y - t.y0) <= yTol) {
      last.items.push(t);
      last.y = (last.y * last.n + t.y0) / (last.n + 1);
      last.n++;
    } else rows.push({ y: t.y0, n: 1, items: [t] });
  }
  for (const r of rows) r.items.sort((a, b) => a.x0 - b.x0);

  // A "columnar" row: ≥3 cells with ≥2 real inter-cell gaps (not a prose line).
  const colGap = 0.015 * pw;
  for (const r of rows) {
    let gaps = 0;
    for (let i = 1; i < r.items.length; i++)
      if (r.items[i].x0 - r.items[i - 1].x1 > colGap) gaps++;
    r.longTextCount = r.items.filter(isLongText).length;
    r.col =
      r.items.length >= 3 &&
      gaps >= 2 &&
      r.longTextCount < 2 &&
      !hasDotLeader(r.items);
  }

  const tables = [];
  let i = 0;
  while (i < rows.length) {
    if (!rows[i].col) {
      i++;
      continue;
    }
    // Extend the run over columnar rows, tolerating up to 2 non-columnar rows in
    // a row (interspersed sub-headers like "General VLMs").
    let end = i, miss = 0;
    for (let k = i + 1; k < rows.length; k++) {
      if (rows[k].col) {
        end = k;
        miss = 0;
      } else if (++miss > 2) break;
    }
    const run = rows.slice(i, end + 1);
    const colRows = run.filter((r) => r.col);
    if (colRows.length >= 3) {
      // Cluster the cell left-x across the run into columns; keep columns shared
      // by at least half the columnar rows.
      const xs = [];
      for (const r of colRows) for (const it of r.items) xs.push(it.x0);
      xs.sort((a, b) => a - b);
      const cols = [];
      for (const x of xs) {
        const c = cols[cols.length - 1];
        if (c && x - c.x <= 0.02 * pw) {
          c.count++;
          c.x = (c.x * (c.count - 1) + x) / c.count;
        } else cols.push({ x, count: 1 });
      }
      const strong = cols.filter((c) => c.count >= colRows.length * 0.5);
      if (strong.length >= 3) {
        let b = [1e9, 1e9, -1e9, -1e9];
        for (const r of run)
          for (const it of r.items)
            b = [Math.min(b[0], it.x0), Math.min(b[1], it.y0), Math.max(b[2], it.x1), Math.max(b[3], it.y1)];
        // Absorb adjacent narrow aligned rows (header / unit rows) above & below,
        // but never a wide prose line (single item > half the table width).
        let grew = true;
        while (grew) {
          grew = false;
          for (const r of rows) {
            if (r.y >= b[1] && r.y <= b[3]) continue;
            const near = (r.y > b[3] && r.y - b[3] < 2.5 * lh) || (r.y < b[1] && b[1] - r.y < 2.5 * lh);
            if (!near || r.items.length < 2) continue;
            // Do not let a small equation/table-shaped seed absorb ordinary
            // prose from both columns. This was able to turn an otherwise
            // text-only page into one page-sized screenshot.
            if (r.longTextCount >= 2) continue;
            const inX = r.items.every((it) => it.x0 >= b[0] - 0.015 * pw && it.x1 <= b[2] + 0.015 * pw);
            const widest = Math.max(...r.items.map((it) => it.x1 - it.x0));
            if (inX && widest < 0.55 * (b[2] - b[0])) {
              let expanded = b;
              for (const it of r.items)
                expanded = [
                  Math.min(expanded[0], it.x0),
                  Math.min(expanded[1], it.y0),
                  Math.max(expanded[2], it.x1),
                  Math.max(expanded[3], it.y1),
                ];
              // Averaging identical baselines can differ from the original y by
              // a few ulps (e.g. 255.234 vs 255.23400000000004). Such a row may
              // look just outside `b` while its item boxes are already fully
              // contained. Only repeat when the bounds actually expanded.
              if (expanded.some((value, index) => value !== b[index])) {
                b = expanded;
                grew = true;
              }
            }
          }
        }
        tables.push(b);
      }
    }
    i = end + 1;
  }
  return tables;
}

// ----- region detection -----

/**
 * @returns {Array<{id, box, frac, removeText}>} regions sorted top→bottom,
 *   `id` is the 1-based number used in {{FIGURE_id}}.
 */
export function detectRegions({ images = [], paths = [], textItems = [], pageView }) {
  const [vx0, vy0, vx1, vy1] = pageView;
  const pw = vx1 - vx0;
  const ph = vy1 - vy0;
  if (!(pw > 0 && ph > 0)) return [];
  const pageArea = pw * ph;

  // Rasterise vector ink + images onto a coarse grid, then connected-component
  // it into clusters. A grid (vs. clustering raw rects) cheaply unifies a figure
  // built from many small strokes plus its embedded image into one blob.
  const GX = 100;
  const GY = Math.max(20, Math.round((100 * ph) / pw));
  const cellW = pw / GX;
  const cellH = ph / GY;
  const ink = new Uint8Array(GX * GY);

  const mark = (box, isImage) => {
    // Skip page-spanning vector fills/borders (backgrounds, full-page frames):
    // they're not localised figures and would flood the whole grid. Real images
    // are never skipped — a full-page image is a scanned page we want to show.
    if (!isImage && area(box) > 0.7 * pageArea) return;
    const cx0 = Math.max(0, Math.floor((box[0] - vx0) / cellW));
    const cx1 = Math.min(GX - 1, Math.floor((box[2] - vx0) / cellW));
    const cy0 = Math.max(0, Math.floor((box[1] - vy0) / cellH));
    const cy1 = Math.min(GY - 1, Math.floor((box[3] - vy0) / cellH));
    for (let gy = cy0; gy <= cy1; gy++)
      for (let gx = cx0; gx <= cx1; gx++) ink[gy * GX + gx] = 1;
  };
  for (const b of paths) mark(b, false);
  for (const b of images) mark(b, true);

  // Connected components (8-connectivity), stack flood-fill.
  const seen = new Uint8Array(GX * GY);
  const clusters = [];
  const stack = [];
  for (let s = 0; s < ink.length; s++) {
    if (!ink[s] || seen[s]) continue;
    stack.length = 0;
    stack.push(s);
    seen[s] = 1;
    let minX = GX, minY = GY, maxX = -1, maxY = -1, count = 0;
    while (stack.length) {
      const c = stack.pop();
      const gx = c % GX;
      const gy = (c - gx) / GX;
      count++;
      if (gx < minX) minX = gx;
      if (gx > maxX) maxX = gx;
      if (gy < minY) minY = gy;
      if (gy > maxY) maxY = gy;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = gx + dx, ny = gy + dy;
          if (nx < 0 || ny < 0 || nx >= GX || ny >= GY) continue;
          const ni = ny * GX + nx;
          if (ink[ni] && !seen[ni]) {
            seen[ni] = 1;
            stack.push(ni);
          }
        }
    }
    const box = [
      vx0 + minX * cellW,
      vy0 + minY * cellH,
      vx0 + (maxX + 1) * cellW,
      vy0 + (maxY + 1) * cellH,
    ];
    const cellsW = maxX - minX + 1;
    const cellsH = maxY - minY + 1;
    clusters.push({ box, count, fill: count / (cellsW * cellsH) });
  }

  // Precompute text-item centres once.
  const items = textItems.map((t) => ({
    ...t,
    cx: (t.x0 + t.x1) / 2,
    cy: (t.y0 + t.y1) / 2,
  }));

  // Classify each cluster: keep only confident figures/tables, drop prose.
  const kept = [];
  for (const cl of clusters) {
    const b = cl.box;
    const w = b[2] - b[0];
    const h = b[3] - b[1];
    const boxAreaFrac = (w * h) / pageArea;

    // How much of the box is covered by a real raster image?
    let imgCover = 0;
    for (const im of images) imgCover += intersectArea(b, im);
    const isImage = imgCover > 0.2 * (w * h);

    const inside = items.filter((t) => centerIn(t, b, 0, 0) && t.str.trim());
    const textLen = inside.reduce((n, t) => n + t.str.trim().length, 0);
    const avgLen = inside.length ? textLen / inside.length : 0;
    // Prose guard: a handful of long, sentence-like lines is body text that just
    // happens to sit over some ink (rule, watermark). Never crop/remove that.
    const looksProse = inside.length >= 4 && avgLen >= 25;

    const thinRule = h < 0.025 * ph || w < 0.04 * pw;
    const sizeOK = w >= 0.12 * pw && h >= 0.05 * ph;

    let keep = false;
    if (isImage && boxAreaFrac > 0.004) keep = true;
    else if (sizeOK && !thinRule && cl.fill >= 0.04 && !looksProse) keep = true;

    // Show the crop, but only *remove* the underlying text when it isn't prose —
    // protects a paragraph sitting over a faint background image from being lost.
    if (keep) kept.push({ box: b, removeText: !looksProse });
  }

  // Borderless tables: grid-aligned text the vector/image pass can't see. Always
  // remove their text (it's the garbled cells we're replacing with a crop).
  for (const box of detectTextTables(textItems, pageView)) kept.push({ box, removeText: true });
  if (!kept.length) return [];

  // Merge overlapping / adjacent kept boxes (a figure = image + annotations).
  const gapX = 0.02 * pw;
  const gapY = 0.02 * ph;
  const merged = [];
  for (const k of kept) {
    const grown = [k.box[0] - gapX, k.box[1] - gapY, k.box[2] + gapX, k.box[3] + gapY];
    let hit = null;
    for (const m of merged) {
      if (intersectArea(grown, m.grown) > 0) {
        hit = m;
        break;
      }
    }
    if (hit) {
      hit.box = union(hit.box, k.box);
      hit.grown = union(hit.grown, grown);
      hit.removeText = hit.removeText && k.removeText;
    } else {
      merged.push({ box: k.box, grown, removeText: k.removeText });
    }
  }

  // Sort top→bottom (user space: larger y = higher on page) and number them.
  merged.sort((a, b) => b.box[3] - a.box[3]);
  return merged.slice(0, 12).map((m, i) => ({
    id: i + 1,
    box: m.box,
    frac: toFrac(m.box, pageView),
    removeText: m.removeText,
  }));
}

// ----- marked translation input -----

// Mirrors the page-furniture scrubbing the viewer used before figures existed:
// drop the arXiv/DOI stamp and any line that is exactly this page's number, so
// they don't get woven into the prose.
function scrubFurniture(text, pageNo) {
  const no = String(pageNo || "");
  return text
    .replace(/[ \t]+\n/g, "\n")
    .replace(/arXiv:\S+(?:\s+\[[^\]]+\])?(?:\s+\d{1,2}\s+\w+\s+\d{4})?/g, "")
    .split("\n")
    .filter((ln) => ln.trim() !== no)
    .join("\n")
    .replace(no ? new RegExp(`[\\s,，、]+${no}\\s*$`) : /$^/, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Build the text we send to the translator: page text in reading order, with the
 * text that lives *inside* a figure/table removed and a {{FIGURE_id}} placeholder
 * dropped at that spot. Caption lines (just below a text-less figure) are kept in
 * the prose and the marker is placed right before them.
 */
export function buildMarkedText(textItems, regions, pageNo) {
  const items = textItems.map((t, idx) => ({
    idx,
    str: t.str,
    hasEOL: t.hasEOL,
    cx: (t.x0 + t.x1) / 2,
    cy: (t.y0 + t.y1) / 2,
    box: [t.x0, t.y0, t.x1, t.y1],
  }));

  // Which region (if any) contains each item — first match wins. `skip` is the
  // subset whose region removes its text (figures/tables); prose-over-image
  // regions still get a marker but keep their text in the translation.
  const ownerOf = new Array(items.length).fill(-1);
  const skip = new Array(items.length).fill(false);
  for (const it of items) {
    for (const r of regions) {
      if (centerIn(it, r.box, 0, 0)) {
        ownerOf[it.idx] = r.id;
        skip[it.idx] = r.removeText;
        break;
      }
    }
  }

  // Anchor each region to a content-order index where its marker is emitted.
  const anchors = new Map(); // itemIdx -> [regionId,...]
  const tail = []; // regions with no in-flow anchor, emitted at the end
  for (const r of regions) {
    const captured = items.filter((it) => ownerOf[it.idx] === r.id);
    let at = Infinity;
    if (captured.length) {
      at = Math.min(...captured.map((it) => it.idx));
    } else {
      // Text-less figure (e.g. a photo): anchor before its caption — the nearest
      // text line just below the region, horizontally overlapping it.
      let best = null;
      for (const it of items) {
        if (ownerOf[it.idx] !== -1) continue;
        const below = it.cy < r.box[1]; // caption sits under the region
        const overlapX = it.cx >= r.box[0] && it.cx <= r.box[2];
        const gap = r.box[1] - it.cy;
        if (below && overlapX && gap < 0.12 * (r.box[3] - r.box[1] + 1) + 60) {
          if (!best || it.cy > best.cy) best = it;
        }
      }
      if (best) at = best.idx;
    }
    if (at === Infinity) tail.push(r.id);
    else {
      if (!anchors.has(at)) anchors.set(at, []);
      anchors.get(at).push(r.id);
    }
  }
  const byId = new Map(regions.map((r) => [r.id, r]));
  const orderTop = (ids) =>
    ids.slice().sort((a, b) => byId.get(b).box[3] - byId.get(a).box[3]);

  let out = "";
  const emit = (ids) => {
    for (const id of orderTop(ids)) out += `\n\n${marker(id)}\n\n`;
  };
  for (const it of items) {
    if (anchors.has(it.idx)) emit(anchors.get(it.idx));
    if (skip[it.idx]) continue; // text removed (lives inside a figure/table)
    out += it.str;
    if (it.hasEOL) out += "\n";
    else if (it.str && !it.str.endsWith(" ")) out += " ";
  }
  if (tail.length) emit(tail);

  return scrubFurniture(out, pageNo);
}
