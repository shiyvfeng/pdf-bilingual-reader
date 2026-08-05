import assert from "node:assert/strict";
import test from "node:test";

import { buildMarkedText } from "../figures.js";
import { orderTextItems } from "../reading-order.js";

const PAGE = [0, 0, 600, 800];

const item = (x0, y0, x1, str) => ({
  x0,
  y0,
  x1,
  y1: y0 + 9,
  str,
  hasEOL: true,
});

const twoColumnRows = (prefix = "", top = 700, rows = 6) =>
  Array.from({ length: rows }, (_, index) => {
    const y = top - index * 20;
    return [
      item(50, y, 275, `${prefix}L${index + 1} left-column prose`),
      item(325, y, 550, `${prefix}R${index + 1} right-column prose`),
    ];
  });

const texts = (items) => items.map(({ str }) => str);

test("row-interleaved two-column content is reordered column by column", () => {
  const source = twoColumnRows().flat();
  const result = orderTextItems(source, PAGE);

  assert.equal(result.columnCount, 2);
  assert.equal(result.cuts.length, 1);
  assert.deepEqual(texts(result.items), [
    "L1 left-column prose",
    "L2 left-column prose",
    "L3 left-column prose",
    "L4 left-column prose",
    "L5 left-column prose",
    "L6 left-column prose",
    "R1 right-column prose",
    "R2 right-column prose",
    "R3 right-column prose",
    "R4 right-column prose",
    "R5 right-column prose",
    "R6 right-column prose",
  ]);
});

test("already column-major two-column content remains in the same reading order", () => {
  const rows = twoColumnRows();
  const source = [...rows.map(([left]) => left), ...rows.map(([, right]) => right)];
  const result = orderTextItems(source, PAGE);

  assert.equal(result.columnCount, 2);
  assert.deepEqual(texts(result.items), texts(source));
});

test("full-width heading stays before the detected two-column body", () => {
  const heading = item(70, 760, 530, "A full-width paper heading");
  const source = [heading, ...twoColumnRows().flat()];
  const result = orderTextItems(source, PAGE);

  assert.equal(result.columnCount, 2);
  assert.equal(result.items[0].str, heading.str);
  assert.deepEqual(texts(result.items.slice(1, 7)), [
    "L1 left-column prose",
    "L2 left-column prose",
    "L3 left-column prose",
    "L4 left-column prose",
    "L5 left-column prose",
    "L6 left-column prose",
  ]);
});

test("short author grid stays row-major above a two-column body", () => {
  const source = [
    item(70, 780, 530, "Paper title"),
    item(100, 750, 220, "Author A"),
    item(380, 750, 500, "Author B"),
    item(100, 739, 220, "Author C"),
    item(380, 739, 500, "Author D"),
    item(100, 728, 220, "Author E"),
    item(380, 728, 500, "Author F"),
    item(80, 700, 520, "Shared affiliation"),
    ...twoColumnRows("body-", 660).flat(),
  ];
  const result = orderTextItems(source, PAGE);

  assert.equal(result.columnCount, 2);
  assert.deepEqual(texts(result.items.slice(1, 7)), [
    "Author A",
    "Author B",
    "Author C",
    "Author D",
    "Author E",
    "Author F",
  ]);
});

test("a wide textless figure splits upper and lower column reading bands", () => {
  const upper = twoColumnRows("upper-", 740, 3);
  const lower = twoColumnRows("lower-", 400, 3);
  const caption = item(60, 450, 540, "Figure 1: full-width result overview");
  const region = {
    id: 1,
    box: [40, 480, 560, 640],
    removeText: false,
  };
  const source = [...upper.flat(), caption, ...lower.flat()];
  const result = orderTextItems(source, PAGE, [region]);
  const marked = buildMarkedText(result.items, [region], 1);

  assert.equal(result.columnCount, 2);
  assert.deepEqual(texts(result.items), [
    "upper-L1 left-column prose",
    "upper-L2 left-column prose",
    "upper-L3 left-column prose",
    "upper-R1 right-column prose",
    "upper-R2 right-column prose",
    "upper-R3 right-column prose",
    "Figure 1: full-width result overview",
    "lower-L1 left-column prose",
    "lower-L2 left-column prose",
    "lower-L3 left-column prose",
    "lower-R1 right-column prose",
    "lower-R2 right-column prose",
    "lower-R3 right-column prose",
  ]);
  assert.ok(marked.indexOf("upper-R3") < marked.indexOf("{{FIGURE_1}}"));
  assert.ok(marked.indexOf("{{FIGURE_1}}") < marked.indexOf("Figure 1:"));
  assert.ok(marked.indexOf("Figure 1:") < marked.indexOf("lower-L1"));
});

test("a figure in the upper-right column does not turn a text-rich first page into image-only", () => {
  const title = item(70, 770, 530, "MerchantBench title");
  const abstract = Array.from({ length: 6 }, (_, index) =>
    item(50, 720 - index * 18, 275, `A${index + 1} abstract prose`)
  );
  const body = Array.from({ length: 6 }, (_, index) => {
    const y = 540 - index * 18;
    return [
      item(50, y, 275, `L${index + 1} introduction prose`),
      item(325, y, 550, `R${index + 1} right-column prose`),
    ];
  }).flat();
  const region = { id: 1, box: [318, 590, 563, 730], removeText: true };
  const source = [title, ...abstract, ...body];
  const result = orderTextItems(source, PAGE, [region]);
  const marked = buildMarkedText(result.items, [region], 1);

  assert.equal(result.columnCount, 2);
  assert.equal(marked.match(/\{\{FIGURE_1\}\}/g)?.length, 1);
  assert.ok(marked.includes("A1 abstract prose"));
  assert.ok(marked.includes("L6 introduction prose"));
  assert.ok(marked.includes("R6 right-column prose"));
  assert.ok(marked.indexOf("L6 introduction prose") < marked.indexOf("{{FIGURE_1}}"));
  assert.ok(marked.indexOf("{{FIGURE_1}}") < marked.indexOf("R1 right-column prose"));
});

test("three persistent columns are ordered from left to right", () => {
  const source = Array.from({ length: 6 }, (_, index) => {
    const y = 720 - index * 20;
    return [
      item(35, y, 170, `L${index + 1} left prose`),
      item(230, y, 365, `M${index + 1} middle prose`),
      item(425, y, 560, `R${index + 1} right prose`),
    ];
  }).flat();
  const result = orderTextItems(source, PAGE);

  assert.equal(result.columnCount, 3);
  assert.deepEqual(texts(result.items), [
    ...Array.from({ length: 6 }, (_, index) => `L${index + 1} left prose`),
    ...Array.from({ length: 6 }, (_, index) => `M${index + 1} middle prose`),
    ...Array.from({ length: 6 }, (_, index) => `R${index + 1} right prose`),
  ]);
});

test("single-column pages fail closed to the original content-stream order", () => {
  const source = Array.from({ length: 10 }, (_, index) =>
    item(60, 730 - index * 20, 540, `single-column line ${index + 1}`)
  );
  const result = orderTextItems(source, PAGE);

  assert.equal(result.columnCount, 1);
  assert.equal(result.items, source);
});

test("removed full-width table text does not create false column evidence", () => {
  const source = Array.from({ length: 5 }, (_, row) => {
    const y = 700 - row * 20;
    return [
      item(60, y, 150, `cell A${row}`),
      item(250, y, 340, `cell B${row}`),
      item(440, y, 530, `cell C${row}`),
    ];
  }).flat();
  const region = { id: 1, box: [40, 600, 560, 730], removeText: true };
  const result = orderTextItems(source, PAGE, [region]);

  assert.equal(result.columnCount, 1);
  assert.equal(result.items, source);
});
