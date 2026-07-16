import assert from "node:assert/strict";
import test from "node:test";

import { detectRegions } from "../figures.js";

const item = (x0, y0, x1, str) => ({
  x0,
  y0,
  x1,
  y1: y0 + 8.1015,
  str,
  hasEOL: false,
});

test("borderless table growth stops when float rounding cannot expand its bounds", () => {
  const rows = [315.23400000000004, 295.23400000000004, 275.23400000000004].flatMap(
    (y, row) => [
      item(62.97, y, 100.29, `row ${row}`),
      item(202.296, y, 217.592, "1.49"),
      item(242.329, y, 257.625, "0.56"),
    ]
  );

  // Five tokens sharing this exact baseline reproduce the source PDF's float
  // rounding: the row average becomes 255.234 while every item starts at
  // 255.23400000000004. The old growth loop then repeated forever.
  rows.push(
    item(62.97, 255.23400000000004, 80.534, "F(25"),
    item(80.541, 255.23400000000004, 88.336, "，"),
    item(88.336, 255.23400000000004, 100.286, "75)"),
    item(202.296, 255.23400000000004, 217.592, "1.49"),
    item(242.329, 255.23400000000004, 257.625, "0.56")
  );

  const regions = detectRegions({
    textItems: rows,
    pageView: [0, 0, 595.28, 841.89],
  });

  assert.equal(regions.length, 1);
  assert.equal(regions[0].removeText, true);
  assert.equal(regions[0].box[1], 255.23400000000004);
});
