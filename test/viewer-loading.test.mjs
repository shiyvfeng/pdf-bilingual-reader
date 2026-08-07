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

test("viewer exposes model-aware reasoning, abort, and destructive retranslation controls", async () => {
  const [html, css, source, translate] = await Promise.all([
    readFile(new URL("../viewer.html", import.meta.url), "utf8"),
    readFile(new URL("../viewer.css", import.meta.url), "utf8"),
    readFile(new URL("../viewer.js", import.meta.url), "utf8"),
    readFile(new URL("../translate.js", import.meta.url), "utf8"),
  ]);

  assert.match(html, /id="reasoning-slider"/);
  assert.match(html, /id="reasoning-slider"[\s\S]*?value="0"/);
  assert.match(html, /思考强度/);
  assert.match(html, /当前：关闭/);
  assert.match(html, /id="btn-stop"[^>]*disabled/);
  assert.match(html, /重新翻译会清空当前页面已翻译的内容，请确认。/);
  assert.match(html, /下载已完成译文/);
  assert.match(css, /#reasoning-slider::-webkit-slider-runnable-track/);
  assert.match(css, /grid-template-columns: auto 104px 88px/);
  assert.match(css, /#reasoning-value \{[\s\S]*width: 88px/);
  assert.match(source, /new AbortController\(\)/);
  assert.match(source, /st\.controller\.abort\(/);
  assert.match(source, /reasoningSlider\.disabled = sliderLocked/);
  assert.match(source, /当前：\$\{reasoningLevelLabel\(effort\)\}/);
  assert.match(source, /stopButton\.disabled = busy === 0/);
  assert.match(source, /if \(force\) await cacheDelete\(idx \+ 1\)/);
  assert.match(source, /openRetranslateDialog\(idx\)/);
  assert.match(translate, /signal: options\.signal/);
});

test("viewer renders streamed previews but only commits the validated complete result", async () => {
  const [source, css, options] = await Promise.all([
    readFile(new URL("../viewer.js", import.meta.url), "utf8"),
    readFile(new URL("../viewer.css", import.meta.url), "utf8"),
    readFile(new URL("../options.js", import.meta.url), "utf8"),
  ]);

  assert.match(source, /const STREAM_RENDER_INTERVAL_MS = \d+;/);
  assert.match(source, /onProgress: streamingPreview\.update/);
  assert.match(source, /onProgress\?\.\("", \{ reset: true, retry: true \}\)/);
  assert.match(source, /assessTranslationCompleteness\(markedText, md\)/);
  assert.match(source, /await cacheSet\(idx \+ 1, md\)/);
  assert.match(source, /st\.transEl\.innerHTML = injectFigures\(renderMarkdown\(md\), regions\)/);
  assert.match(css, /\.trans-body\.streaming::after/);

  assert.match(source, /chrome\.storage\.onChanged\.addListener\(handleReasoningStorageChange\)/);
  assert.match(options, /chrome\.storage\.onChanged\.addListener/);
  assert.match(options, /syncReasoningSelection\(changes\.settings\.newValue\)/);
});
