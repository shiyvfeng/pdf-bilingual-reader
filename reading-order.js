// Multi-column layout detection and geometric reading order for extracted PDF
// text (handoff §A / §D).
//
// pdf.js normally exposes a useful content-stream order, but that order is not a
// contract: some PDFs interleave the left and right columns line by line.  This
// module detects persistent vertical gutters from text geometry, separates
// full-width blocks (titles, captions, wide figures/tables), and only applies
// column-major ordering inside bands with enough multi-column evidence.
//
// It is deliberately pure and DOM/pdf.js-free so synthetic edge cases and real
// pdf.js output can both be exercised under Node.

const cleanText = (item) => (typeof item.str === "string" ? item.str.trim() : "");

const median = (values) => {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

const quantile = (values, q) => {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
};

const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));

const centerInBox = (item, box) =>
  item.cx >= box[0] && item.cx <= box[2] && item.cy >= box[1] && item.cy <= box[3];

function prepareItems(textItems, pageView) {
  const [vx0, vy0, vx1, vy1] = pageView;
  const prepared = [];
  for (let sourceIndex = 0; sourceIndex < textItems.length; sourceIndex++) {
    const source = textItems[sourceIndex];
    if (!cleanText(source)) continue;
    const raw = [source.x0, source.y0, source.x1, source.y1];
    if (!raw.every(Number.isFinite)) return null;
    const x0 = clamp(Math.min(source.x0, source.x1), vx0, vx1);
    const x1 = clamp(Math.max(source.x0, source.x1), vx0, vx1);
    const y0 = clamp(Math.min(source.y0, source.y1), vy0, vy1);
    const y1 = clamp(Math.max(source.y0, source.y1), vy0, vy1);
    prepared.push({
      source,
      sourceIndex,
      x0,
      y0,
      x1,
      y1,
      cx: (x0 + x1) / 2,
      cy: (y0 + y1) / 2,
      baseline: clamp(source.y0, vy0, vy1),
      height: Math.max(0.1, y1 - y0),
      weight: Math.max(1, Math.min(120, cleanText(source).length)),
    });
  }
  return prepared;
}

function buildLines(items, pageWidth, lineHeight) {
  const yTolerance = Math.max(1.5, Math.min(lineHeight * 0.62, lineHeight + 1));
  const sorted = items.slice().sort((a, b) => b.baseline - a.baseline || a.x0 - b.x0);
  const lines = [];

  for (const item of sorted) {
    let best = null;
    let bestDistance = Infinity;
    // Superscripts can be a few points above their base line. Looking back over
    // the latest rows avoids splitting citations/math without merging adjacent
    // body lines.
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 5); i--) {
      const distance = Math.abs(lines[i].baseline - item.baseline);
      if (distance <= yTolerance && distance < bestDistance) {
        best = lines[i];
        bestDistance = distance;
      }
    }
    if (!best) {
      best = { baseline: item.baseline, baselineTotal: 0, baselineWeight: 0, items: [] };
      lines.push(best);
    }
    const baselineWeight = Math.max(1, Math.min(20, item.weight));
    best.baselineTotal += item.baseline * baselineWeight;
    best.baselineWeight += baselineWeight;
    best.baseline = best.baselineTotal / best.baselineWeight;
    best.items.push(item);
  }

  const segmentGap = Math.max(8, pageWidth * 0.018, lineHeight * 1.25);
  for (const line of lines) {
    line.items.sort((a, b) => a.x0 - b.x0 || b.cy - a.cy || a.sourceIndex - b.sourceIndex);
    line.x0 = Math.min(...line.items.map((item) => item.x0));
    line.x1 = Math.max(...line.items.map((item) => item.x1));
    line.y0 = Math.min(...line.items.map((item) => item.y0));
    line.y1 = Math.max(...line.items.map((item) => item.y1));
    line.cy = (line.y0 + line.y1) / 2;
    line.segments = [];
    let segment = null;
    let right = -Infinity;
    for (const item of line.items) {
      if (!segment || item.x0 - right > segmentGap) {
        segment = { items: [], x0: item.x0, y0: item.y0, x1: item.x1, y1: item.y1, weight: 0 };
        line.segments.push(segment);
      }
      segment.items.push(item);
      segment.x0 = Math.min(segment.x0, item.x0);
      segment.y0 = Math.min(segment.y0, item.y0);
      segment.x1 = Math.max(segment.x1, item.x1);
      segment.y1 = Math.max(segment.y1, item.y1);
      segment.weight += item.weight;
      right = Math.max(right, item.x1);
    }
    for (const seg of line.segments) {
      seg.cx = (seg.x0 + seg.x1) / 2;
      seg.cy = (seg.y0 + seg.y1) / 2;
      seg.line = line;
    }
  }
  return lines.sort((a, b) => b.cy - a.cy || a.x0 - b.x0);
}

function cutEvidence(x, lines, pageView, lineHeight) {
  const [vx0, vy0, vx1, vy1] = pageView;
  const pw = vx1 - vx0;
  const ph = vy1 - vy0;
  const strip = Math.max(2.5, pw * 0.004);
  let leftWeight = 0;
  let rightWeight = 0;
  let crossingWeight = 0;
  let pairedLines = 0;
  const leftEdges = [];
  const rightEdges = [];
  const binHeight = Math.max(lineHeight * 2, ph / 55);
  const binCount = Math.max(1, Math.ceil(ph / binHeight));
  const bins = Array.from({ length: binCount }, () => ({ left: false, right: false, crossing: false }));

  for (const line of lines) {
    let hasLeft = false;
    let hasRight = false;
    let hasCrossing = false;
    const bin = bins[clamp(Math.floor((line.cy - vy0) / binHeight), 0, binCount - 1)];
    for (const seg of line.segments) {
      if (seg.x1 <= x - strip) {
        hasLeft = true;
        leftWeight += seg.weight;
        leftEdges.push(seg.x1);
        bin.left = true;
      } else if (seg.x0 >= x + strip) {
        hasRight = true;
        rightWeight += seg.weight;
        rightEdges.push(seg.x0);
        bin.right = true;
      } else {
        hasCrossing = true;
        crossingWeight += seg.weight;
        bin.crossing = true;
      }
    }
    if (hasLeft && hasRight && !hasCrossing) pairedLines++;
  }

  const total = leftWeight + rightWeight + crossingWeight;
  if (!total || !leftEdges.length || !rightEdges.length) return null;
  const leftShare = leftWeight / total;
  const rightShare = rightWeight / total;
  const crossingShare = crossingWeight / total;
  if (leftShare < 0.16 || rightShare < 0.16 || crossingShare > 0.28) return null;

  const leftBins = bins.filter((bin) => bin.left).length;
  const rightBins = bins.filter((bin) => bin.right).length;
  const pairedBins = bins.filter((bin) => bin.left && bin.right && !bin.crossing).length;
  if (pairedBins < 3 || pairedBins < Math.ceil(Math.min(leftBins, rightBins) * 0.18)) return null;

  // Ragged lines should not shrink the estimated gutter: the 80/20 quantiles
  // recover the persistent column edges while ignoring short paragraph endings.
  const leftEdge = quantile(leftEdges, 0.8);
  const rightEdge = quantile(rightEdges, 0.2);
  const gap = rightEdge - leftEdge;
  if (gap < Math.max(6, pw * 0.012)) return null;

  const balance = Math.min(leftWeight, rightWeight) / Math.max(leftWeight, rightWeight);
  const score =
    pairedBins * 2 +
    pairedLines +
    balance * 8 +
    (gap / pw) * 20 -
    crossingShare * 20;
  return { x, leftEdge, rightEdge, gap, score, pairedBins, crossingShare };
}

function columnForX(x, cuts) {
  let column = 0;
  while (column < cuts.length && x > cuts[column]) column++;
  return column;
}

function validateCuts(candidates, lines, pageView) {
  const [vx0, , vx1] = pageView;
  const pw = vx1 - vx0;
  let selected = candidates
    .slice()
    .sort((a, b) => b.score - a.score)
    .reduce((out, candidate) => {
      if (out.length >= 2 || out.some((kept) => Math.abs(kept.x - candidate.x) < pw * 0.16)) return out;
      out.push(candidate);
      return out;
    }, []);

  // Two individually plausible cuts can still leave a tiny middle pseudo-column.
  // Drop the weaker cut until every resulting column carries meaningful content.
  while (selected.length) {
    const cuts = selected.map((candidate) => candidate.x).sort((a, b) => a - b);
    const weights = new Array(cuts.length + 1).fill(0);
    let total = 0;
    for (const line of lines) {
      for (const seg of line.segments) {
        const column = columnForX(seg.cx, cuts);
        weights[column] += seg.weight;
        total += seg.weight;
      }
    }
    if (weights.every((weight) => weight >= total * 0.11)) return selected;
    selected = selected
      .slice()
      .sort((a, b) => b.score - a.score)
      .slice(0, -1);
  }
  return [];
}

function detectCuts(lines, pageView, lineHeight) {
  const [vx0, , vx1] = pageView;
  const pw = vx1 - vx0;
  const step = Math.max(2, pw / 160);
  const evidence = [];
  for (let x = vx0 + pw * 0.12; x <= vx1 - pw * 0.12; x += step) {
    const found = cutEvidence(x, lines, pageView, lineHeight);
    if (found) evidence.push(found);
  }
  if (!evidence.length) return [];

  // Collapse the many sample points inside one physical gutter into one cut.
  const runs = [];
  for (const point of evidence) {
    const run = runs[runs.length - 1];
    if (run && point.x - run[run.length - 1].x <= step * 1.6) run.push(point);
    else runs.push([point]);
  }
  const candidates = runs.map((run) => {
    const best = run.slice().sort((a, b) => b.score - a.score)[0];
    const gutterMid = (best.leftEdge + best.rightEdge) / 2;
    return { ...best, x: clamp(gutterMid, run[0].x, run[run.length - 1].x) };
  });
  return validateCuts(candidates, lines, pageView)
    .map((candidate) => candidate.x)
    .sort((a, b) => a - b);
}

function segmentColumn(segment, cuts, pageView) {
  const [vx0, , vx1] = pageView;
  const pw = vx1 - vx0;
  const column = columnForX(segment.cx, cuts);
  const crossed = cuts.filter((cut) => segment.x0 < cut && segment.x1 > cut);
  if (!crossed.length) return { column, spanning: false };

  const bounds = [vx0, ...cuts, vx1];
  const ownWidth = bounds[column + 1] - bounds[column];
  const overflow = Math.max(0, bounds[column] - segment.x0) + Math.max(0, segment.x1 - bounds[column + 1]);
  // A display equation or long word can nick the gutter while still belonging
  // to one column. Only a genuinely wide cross-gutter segment is a page barrier.
  const spanning = segment.x1 - segment.x0 > ownWidth * 1.12 || overflow > pw * 0.035;
  return { column, spanning };
}

function mergeBarriers(barriers, lineHeight) {
  if (!barriers.length) return [];
  const sorted = barriers
    .map((barrier) => ({ top: barrier.top, bottom: barrier.bottom }))
    .sort((a, b) => b.top - a.top);
  const merged = [];
  for (const barrier of sorted) {
    const last = merged[merged.length - 1];
    if (last && last.bottom - barrier.top <= lineHeight * 0.8) {
      last.top = Math.max(last.top, barrier.top);
      last.bottom = Math.min(last.bottom, barrier.bottom);
    } else merged.push(barrier);
  }
  return merged;
}

function lineChunks(line, cuts, pageView) {
  const byColumn = new Map();
  for (const segment of line.segments) {
    const { column } = segmentColumn(segment, cuts, pageView);
    if (!byColumn.has(column)) byColumn.set(column, []);
    byColumn.get(column).push(segment);
  }
  return [...byColumn.entries()].map(([column, segments]) => ({
    column,
    line,
    items: segments
      .flatMap((segment) => segment.items)
      .sort((a, b) => a.x0 - b.x0 || b.cy - a.cy || a.sourceIndex - b.sourceIndex),
    weight: segments.reduce((sum, segment) => sum + segment.weight, 0),
  }));
}

function isMultiColumnBand(lines, cuts, pageView, lineHeight) {
  if (!cuts.length || !lines.length) return false;
  const [, vy0, , vy1] = pageView;
  const ph = vy1 - vy0;
  const chunks = lines.flatMap((line) => lineChunks(line, cuts, pageView));
  const weights = new Array(cuts.length + 1).fill(0);
  for (const chunk of chunks) weights[chunk.column] += chunk.weight;
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const active = weights
    .map((weight, column) => ({ weight, column }))
    .filter(({ weight }) => weight >= Math.max(12, total * 0.08));
  if (active.length < 2) return false;

  const bandTop = Math.max(...lines.map((line) => line.y1));
  const bandBottom = Math.min(...lines.map((line) => line.y0));
  if (bandTop - bandBottom < lineHeight * 4.5) return false;

  const binHeight = Math.max(lineHeight * 2, ph / 55);
  const bins = new Map();
  for (const chunk of chunks) {
    const bin = Math.floor((chunk.line.cy - vy0) / binHeight);
    if (!bins.has(bin)) bins.set(bin, new Set());
    bins.get(bin).add(chunk.column);
  }
  const activeColumns = new Set(active.map(({ column }) => column));
  let pairedBins = 0;
  const occupied = new Map(active.map(({ column }) => [column, 0]));
  for (const columns of bins.values()) {
    let present = 0;
    for (const column of columns) {
      if (!activeColumns.has(column)) continue;
      occupied.set(column, occupied.get(column) + 1);
      present++;
    }
    if (present >= 2) pairedBins++;
  }
  const minimumOccupied = Math.min(...occupied.values());
  return pairedBins >= 3 && pairedBins >= Math.ceil(minimumOccupied * 0.18);
}

function emitChunk(items, chunk) {
  if (!chunk.length) return;
  const start = items.length;
  for (const prepared of chunk) items.push({ ...prepared.source, hasEOL: false });
  if (items.length > start) items[items.length - 1].hasEOL = true;
}

function emitRowMajor(output, lines) {
  for (const line of lines.slice().sort((a, b) => b.cy - a.cy || a.x0 - b.x0)) {
    emitChunk(
      output,
      line.items.slice().sort((a, b) => a.x0 - b.x0 || b.cy - a.cy || a.sourceIndex - b.sourceIndex)
    );
  }
}

function emitColumnMajor(output, lines, cuts, pageView) {
  const chunks = lines.flatMap((line) => lineChunks(line, cuts, pageView));
  for (let column = 0; column <= cuts.length; column++) {
    for (const chunk of chunks
      .filter((candidate) => candidate.column === column)
      .sort((a, b) => b.line.cy - a.line.cy || a.items[0].x0 - b.items[0].x0)) {
      emitChunk(output, chunk.items);
    }
  }
}

/**
 * @param {Array<{x0:number,y0:number,x1:number,y1:number,str:string,hasEOL:boolean}>} textItems
 * @param {[number,number,number,number]} pageView PDF user-space MediaBox
 * @param {Array<{box:[number,number,number,number],removeText?:boolean}>} regions detected figures/tables
 * @returns {{items:Array, columnCount:number, cuts:number[], bands:Array}}
 */
export function orderTextItems(textItems, pageView, regions = []) {
  if (!Array.isArray(textItems) || !Array.isArray(pageView) || pageView.length !== 4) {
    return { items: textItems || [], columnCount: 1, cuts: [], bands: [] };
  }
  const [vx0, vy0, vx1, vy1] = pageView;
  const pw = vx1 - vx0;
  const ph = vy1 - vy0;
  if (!(pw > 0 && ph > 0)) return { items: textItems, columnCount: 1, cuts: [], bands: [] };

  const prepared = prepareItems(textItems, pageView);
  if (!prepared || prepared.length < 8) return { items: textItems, columnCount: 1, cuts: [], bands: [] };
  const heights = prepared
    .map((item) => item.height)
    .filter((height) => height >= 2 && height <= ph * 0.08);
  const lineHeight = median(heights) || 10;

  const removable = regions.filter((region) => region.removeText && Array.isArray(region.box));
  const analysisItems = prepared.filter((item) => !removable.some((region) => centerInBox(item, region.box)));
  if (analysisItems.length < 8) return { items: textItems, columnCount: 1, cuts: [], bands: [] };
  const analysisLines = buildLines(analysisItems, pw, lineHeight);
  const cuts = detectCuts(analysisLines, pageView, lineHeight);
  if (!cuts.length) return { items: textItems, columnCount: 1, cuts: [], bands: [] };

  const lines = buildLines(prepared, pw, lineHeight);
  const maxColumnWidth = Math.max(...[vx0, ...cuts, vx1].slice(1).map((edge, i) => edge - [vx0, ...cuts][i]));
  const barriers = [];
  for (const line of lines) {
    const wideSpan = line.segments.some((segment) => {
      const classified = segmentColumn(segment, cuts, pageView);
      return classified.spanning && segment.x1 - segment.x0 >= Math.min(pw * 0.45, maxColumnWidth * 1.2);
    });
    if (wideSpan) {
      barriers.push({ top: line.y1 + lineHeight * 0.35, bottom: line.y0 - lineHeight * 0.35 });
    }
  }
  for (const region of regions) {
    if (!Array.isArray(region.box) || region.box.length !== 4) continue;
    const [x0, y0, x1, y1] = region.box;
    const crossesCut = cuts.some((cut) => x0 < cut && x1 > cut);
    if (crossesCut && x1 - x0 >= pw * 0.45) {
      barriers.push({ top: y1 + lineHeight * 0.35, bottom: y0 - lineHeight * 0.35 });
    }
  }
  const mergedBarriers = mergeBarriers(barriers, lineHeight);

  const components = [];
  let top = vy1 + 1;
  for (const barrier of mergedBarriers) {
    components.push({ type: "band", top, bottom: barrier.top, lines: [] });
    components.push({ type: "barrier", top: barrier.top, bottom: barrier.bottom, lines: [] });
    top = barrier.bottom;
  }
  components.push({ type: "band", top, bottom: vy0 - 1, lines: [] });

  for (const line of lines) {
    const component = components.find((candidate) => line.cy <= candidate.top && line.cy > candidate.bottom);
    (component || components[components.length - 1]).lines.push(line);
  }

  const ordered = [];
  const bands = [];
  for (const component of components) {
    if (!component.lines.length) continue;
    const multi =
      component.type === "band" && isMultiColumnBand(component.lines, cuts, pageView, lineHeight);
    if (multi) emitColumnMajor(ordered, component.lines, cuts, pageView);
    else emitRowMajor(ordered, component.lines);
    if (component.type === "band") {
      bands.push({
        top: Math.min(vy1, Math.max(...component.lines.map((line) => line.y1))),
        bottom: Math.max(vy0, Math.min(...component.lines.map((line) => line.y0))),
        columnCount: multi ? cuts.length + 1 : 1,
      });
    }
  }

  // Geometry ordering must never delete visible source text. This guard also
  // makes future detector changes fail closed instead of silently losing prose.
  if (ordered.length !== prepared.length) {
    return { items: textItems, columnCount: 1, cuts: [], bands: [] };
  }
  return { items: ordered, columnCount: cuts.length + 1, cuts, bands };
}
