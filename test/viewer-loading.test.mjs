import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("viewer shows an initial PDF loading state and clears it after initialization", async () => {
  const [html, css, source] = await Promise.all([
    readFile(new URL("../viewer.html", import.meta.url), "utf8"),
    readFile(new URL("../viewer.css", import.meta.url), "utf8"),
    readFile(new URL("../viewer.js", import.meta.url), "utf8"),
  ]);

  assert.match(html, /id="pdf-loading"/);
  assert.match(html, /正在读取 PDF/);
  assert.match(css, /\.pdf-loading-spinner/);
  assert.match(source, /function finishPdfLoading\(\)/);
  assert.match(source, /finishPdfLoading\(\);\s*updateStatus\(\);/);
});

test("layout-analysis changes invalidate translated-page caches", async () => {
  const source = await readFile(new URL("../viewer.js", import.meta.url), "utf8");

  assert.match(source, /const FIGURE_ANALYSIS_VERSION = \d+;/);
  assert.match(source, /const READING_ORDER_VERSION = \d+;/);
  assert.match(
    source,
    /settings\.embedFigures \? `fig-v\$\{FIGURE_ANALYSIS_VERSION\}` : "txt"/
  );
  assert.match(source, /`ro-v\$\{READING_ORDER_VERSION\}\+\$\{fig\}`/);
});

test("viewer rejects incomplete cached or fresh translations before rendering", async () => {
  const source = await readFile(new URL("../viewer.js", import.meta.url), "utf8");

  assert.match(source, /assessTranslationCompleteness\(markedText, md\)/);
  assert.match(source, /cacheDelete\(idx \+ 1\)/);
  assert.match(source, /strictCompleteness: true/);
  assert.match(source, /throw new Error\("INCOMPLETE_TRANSLATION"\)/);
});
