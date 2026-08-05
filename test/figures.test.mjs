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

test("table-of-contents dot leaders stay translatable text", () => {
  const rows = [620, 600, 580].flatMap((y, row) => [
    item(108, y, 118, String(row + 1)),
    item(
      130,
      y,
      480,
      `Section ${row + 1} . . . . . . . . . . . . . . . . . . . . . . . .`
    ),
    item(500, y, 510, String(row + 4)),
  ]);

  const regions = detectRegions({
    textItems: rows,
    pageView: [0, 0, 612, 792],
  });

  assert.deepEqual(regions, []);
});

test("parallel two-column prose is not treated as a borderless table", () => {
  const rows = [
    // Two long text fragments plus a short continuation: geometrically this has
    // three cells and two gaps, but semantically it is one line from each column.
    item(54, 130, 292, "Agent Evaluation in Commerce and existing benchmark coverage"),
    item(320, 130, 468, "terminal settlement at the final simulation step"),
    item(500, 130, 558, "continues"),
    // Nearby display-math rows share several x positions. Combined with the
    // prose row above, the old detector found three strong columns and then
    // expanded through the rest of the page.
    item(54, 100, 292, "Customer-support workflows and negotiation remain observable"),
    item(370, 100, 378, "J"),
    item(420, 100, 428, "R"),
    item(470, 100, 478, "T"),
    item(54, 90, 292, "Merchant decisions must preserve long-term business coherence"),
    item(370, 90, 378, "B"),
    item(420, 90, 428, "D"),
    item(470, 90, 478, "Q"),
  ];

  const regions = detectRegions({
    textItems: rows,
    pageView: [0, 0, 612, 792],
  });

  assert.deepEqual(regions, []);
});
