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
