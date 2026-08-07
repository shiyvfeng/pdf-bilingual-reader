// The bilingual viewer. Left pane = pdf.js-rendered original page (canvas),
// right pane = LLM translation rendered from Markdown. Each PDF page is one
// flex row [original | translation] inside a single scroll container, so the
// two sides stay aligned per page without any cross-pane scroll-sync logic
// (handoff §D — the per-page row layout is a deliberate simplification).
//
// Pages render and translate lazily as they scroll into view (cost control,
// handoff MVP bullet "选页范围"). Translations are cached in chrome.storage.

import * as pdfjsLib from "./lib/pdf.mjs";
import { DEFAULTS, getSettings, saveSettings, resolveModel } from "./config.js";
import { translateText } from "./translate.js";
import { renderMarkdown } from "./markdown.js";
import { detectRegions, buildMarkedText, MARKER_RE } from "./figures.js";
import { orderTextItems } from "./reading-order.js";
import { assessTranslationCompleteness } from "./translation-quality.js";
import { accessTarget } from "./source-access.js";
import {
  REASONING_CAPABILITY_CACHE_KEY,
  getCachedReasoningCapability,
  normalizeReasoningEffort,
  provisionalReasoningCapability,
  reasoningCapabilityKey,
  reasoningLevelLabel,
} from "./reasoning.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("lib/pdf.worker.mjs");
const CMAP_URL = chrome.runtime.getURL("lib/cmaps/");
const FONT_URL = chrome.runtime.getURL("lib/standard_fonts/");
const { OPS, Util } = pdfjsLib;
// Scale for the off-screen render we crop figures/tables out of. ~2× keeps a
// half-page figure crisp without exploding memory (released right after crop).
const FIG_SCALE = 2;
// Bump whenever figure/table analysis changes in a way that affects the text
// sent to translation. This prevents stale screenshot-heavy translations from
// surviving an extension reload in chrome.storage.local.
const FIGURE_ANALYSIS_VERSION = 2;
// Reading-order changes alter every translated page, including the text-only
// mode, so they need a cache version independent of figure embedding.
const READING_ORDER_VERSION = 1;
const STREAM_RENDER_INTERVAL_MS = 80;

const $ = (sel) => document.querySelector(sel);
const pagesEl = $("#pages");
const statusEl = $("#status");
const metaEl = $("#doc-meta");
const titleEl = $("#doc-title");
const bannerEl = $("#banner");
const loadingEl = $("#pdf-loading");
const autoToggle = $("#auto-toggle");
const reasoningControl = $("#reasoning-control");
const reasoningSlider = $("#reasoning-slider");
const reasoningValue = $("#reasoning-value");
const stopButton = $("#btn-stop");
const retranslateDialog = $("#retranslate-dialog");
const dialogDownload = $("#dialog-download");
const dialogConfirm = $("#dialog-confirm");

let settings;
let pdfDoc;
let fileUrl;
let reasoningCapability;
let reasoningLevels = ["off", "low"];
let reasoningSyncId = 0;
let pendingRetranslateIdx = null;
let statusNoticeTimer = null;
const pageState = []; // index -> { row, canvas, transEl, btn, canvasRendered, translating, done, controller }

// ----- helpers -----

function getFileParam() {
  // The redirect rule appends the raw (unencoded) URL after "file="; the popup
  // appends an encoded one. Slice after the first "file=" and try to decode.
  const raw = location.search.replace(/^\?/, "");
  const idx = raw.indexOf("file=");
  if (idx === -1) return null;
  let val = raw.slice(idx + 5);
  try {
    val = decodeURIComponent(val);
  } catch {
    /* already decoded */
  }
  return val;
}

function showBanner(msg, kind = "warn") {
  bannerEl.textContent = msg;
  bannerEl.className = `banner ${kind}`;
}
function hideBanner() {
  bannerEl.className = "banner hidden";
}
function finishPdfLoading() {
  loadingEl.hidden = true;
}

function selectedReasoningEffort() {
  return (
    reasoningLevels[Number(reasoningSlider.value)] ||
    settings?.reasoningEffort ||
    DEFAULTS.reasoningEffort
  );
}

function updateReasoningSliderDisplay() {
  const value = Number(reasoningSlider.value) || 0;
  const max = Number(reasoningSlider.max) || 0;
  const effort = reasoningLevels[value] || reasoningLevels[0] || "default";
  reasoningSlider.style.setProperty("--range-progress", `${max ? (value / max) * 100 : 0}%`);
  reasoningSlider.setAttribute("aria-valuetext", reasoningLevelLabel(effort));
  reasoningValue.textContent = `当前：${reasoningLevelLabel(effort)}`;
}

function configureReasoningSlider(capability, selected) {
  reasoningCapability = capability;
  reasoningLevels = capability?.levels?.length ? capability.levels : ["off", "low"];
  const effort = normalizeReasoningEffort(selected, reasoningLevels);
  reasoningSlider.min = "0";
  reasoningSlider.max = String(Math.max(0, reasoningLevels.length - 1));
  reasoningSlider.value = String(Math.max(0, reasoningLevels.indexOf(effort)));
  reasoningControl.title = capability?.note
    ? `${capability.note} 已译页面需重新翻译后才会使用新的思考强度。`
    : "已译页面需重新翻译后才会使用新的思考强度。";
  updateReasoningSliderDisplay();
}

async function syncReasoningFromStorage(nextSettings = settings) {
  if (!settings || !nextSettings) return;
  const merged = { ...settings, ...nextSettings };
  // A provider/endpoint/model change can invalidate much more than the slider
  // (API key, cache identity, in-flight work). Keep that as a reload boundary;
  // same-model effort changes are safe to apply live.
  if (reasoningCapabilityKey(merged) !== reasoningCapabilityKey(settings)) return;

  const syncId = ++reasoningSyncId;
  let capability = null;
  try {
    capability = await getCachedReasoningCapability(merged);
  } catch (error) {
    console.warn("[pdf-bilingual] failed to sync reasoning capability", error);
  }
  if (syncId !== reasoningSyncId) return;
  capability ||= provisionalReasoningCapability(merged);

  const previous = selectedReasoningEffort();
  const effort = normalizeReasoningEffort(merged.reasoningEffort, capability.levels);
  settings.reasoningEffort = effort;
  settings.reasoningProfile = capability.protocol;
  configureReasoningSlider(capability, effort);
  updateStatus();
  if (previous !== effort) {
    const busy = pageState.some((st) => st?.translating);
    setTransientStatus(
      `思考强度已同步为“${reasoningLevelLabel(effort)}”${busy ? "；当前任务完成后生效" : ""}`
    );
  }
}

function handleReasoningStorageChange(changes, areaName) {
  if (areaName !== "local" || !settings) return;
  if (!changes.settings && !changes[REASONING_CAPABILITY_CACHE_KEY]) return;
  const nextSettings = changes.settings?.newValue
    ? { ...settings, ...changes.settings.newValue }
    : settings;
  void syncReasoningFromStorage(nextSettings);
}

function setTransientStatus(message, duration = 4200) {
  clearTimeout(statusNoticeTimer);
  statusEl.textContent = message;
  statusNoticeTimer = setTimeout(() => {
    statusNoticeTimer = null;
    updateStatus();
  }, duration);
}

// We can fetch a cross-origin PDF only with access to its source. HTTP(S) origins
// can be granted at runtime. Local files use Chrome's separate, user-controlled
// "Allow access to file URLs" switch and must never go through permissions.request.
async function ensureHostAccess(url) {
  let target;
  try {
    target = accessTarget(url);
  } catch {
    return true; // malformed URL — let the fetch below surface the real error
  }

  if (target.kind === "file") {
    try {
      if (await chrome.extension.isAllowedFileSchemeAccess()) return true;
    } catch (e) {
      console.error("[pdf-bilingual] failed to check file URL access:", e);
      showBanner("无法检查本地文件访问权限，请重新加载扩展后再试。", "error");
      return false;
    }

    return new Promise((resolve) => {
      bannerEl.className = "banner warn";
      bannerEl.textContent =
        "这是本地 PDF。请在 chrome://extensions → 本扩展「详情」中开启「允许访问文件网址」，然后点击：";
      const btn = document.createElement("button");
      btn.className = "mini";
      btn.style.marginLeft = "8px";
      btn.textContent = "已开启，重试";
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          if (await chrome.extension.isAllowedFileSchemeAccess()) {
            hideBanner();
            resolve(true);
          } else {
            btn.textContent = "仍未开启，点击重试";
            btn.disabled = false;
          }
        } catch (e) {
          console.error("[pdf-bilingual] failed to recheck file URL access:", e);
          showBanner("无法检查本地文件访问权限，请重新加载扩展后再试。", "error");
          resolve(false);
        }
      });
      bannerEl.appendChild(btn);
    });
  }

  if (target.kind !== "host") return true;
  const pattern = target.pattern;
  if (await chrome.permissions.contains({ origins: [pattern] })) return true;
  return new Promise((resolve) => {
    bannerEl.className = "banner warn";
    bannerEl.textContent = "需要授权读取该网站的 PDF：";
    const btn = document.createElement("button");
    btn.className = "mini";
    btn.style.marginLeft = "8px";
    btn.textContent = "授权并加载";
    btn.addEventListener("click", async () => {
      try {
        const granted = await chrome.permissions.request({ origins: [pattern] });
        if (granted) {
          hideBanner();
          resolve(true);
        } else {
          showBanner("未授权，无法读取该 PDF。可在扩展「设置 → PDF 接管」里开启「所有 PDF」。", "error");
          resolve(false);
        }
      } catch (e) {
        console.error("[pdf-bilingual] host permission request failed:", e);
        showBanner("授权请求失败，请重新加载扩展后再试。", "error");
        resolve(false);
      }
    });
    bannerEl.appendChild(btn);
  });
}

function setTransState(st, kind, text) {
  st.transEl.className = `trans-body ${kind}`;
  st.transEl.removeAttribute("aria-busy");
  if (text != null) st.transEl.textContent = text;
}

function isNear(row, margin) {
  const r = row.getBoundingClientRect();
  return r.top < window.innerHeight + margin && r.bottom > -margin;
}

function updateStatus() {
  const total = pageState.length;
  const done = pageState.filter((s) => s && s.done).length;
  const busy = pageState.filter((s) => s && s.translating).length;
  if (!statusNoticeTimer) {
    statusEl.textContent = total
      ? `已翻译 ${done}/${total}${busy ? ` · 翻译中 ${busy}` : ""}`
      : "";
  }
  const sliderLocked = busy > 0 || reasoningLevels.length < 2;
  reasoningSlider.disabled = sliderLocked;
  reasoningControl.classList.toggle("is-disabled", sliderLocked);
  stopButton.disabled = busy === 0;
}

// ----- translation cache -----

function cacheKey(page) {
  // Both geometric reading order and figure embedding change the translation
  // input, so stale pages from either analysis must not survive an extension reload.
  const fig = settings.embedFigures ? `fig-v${FIGURE_ANALYSIS_VERSION}` : "txt";
  const analysis = `ro-v${READING_ORDER_VERSION}+${fig}`;
  return `tr:${fileUrl}::${page}::${settings.provider}::${resolveModel(settings)}::${settings.targetLang}::${analysis}`;
}
async function cacheGet(page) {
  const k = cacheKey(page);
  const r = await chrome.storage.local.get(k);
  return r[k];
}
async function cacheSet(page, md) {
  await chrome.storage.local.set({ [cacheKey(page)]: md });
}
async function cacheDelete(page) {
  await chrome.storage.local.remove(cacheKey(page));
}

async function requestCompleteTranslation(
  markedText,
  requestSettings,
  { strictCompleteness = false, signal, onProgress } = {}
) {
  let md = await translateText(markedText, requestSettings, {
    strictCompleteness,
    signal,
    onProgress,
  });
  let quality = assessTranslationCompleteness(markedText, md);

  // A normal request gets one stricter retry. If an invalid cached result was
  // already found, the first request is strict, so we still make at most one
  // paid API call during that recovery path.
  if (!quality.complete && !strictCompleteness) {
    console.warn("[pdf-bilingual] incomplete translation; retrying once", quality);
    onProgress?.("", { reset: true, retry: true });
    md = await translateText(markedText, requestSettings, {
      strictCompleteness: true,
      signal,
      onProgress,
    });
    quality = assessTranslationCompleteness(markedText, md);
  }

  if (!quality.complete) {
    console.warn("[pdf-bilingual] rejected incomplete translation", quality);
    throw new Error("INCOMPLETE_TRANSLATION");
  }
  return md;
}

// ----- concurrency gate (limits simultaneous API calls) -----

let inFlight = 0;
const waitQ = [];
function abortError(signal) {
  return signal?.reason || new DOMException("翻译已停止", "AbortError");
}
function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError(signal);
}
async function acquire(signal) {
  throwIfAborted(signal);
  if (inFlight < (settings.concurrency || 2)) {
    inFlight++;
    return;
  }
  await new Promise((resolve, reject) => {
    const entry = { resolve, reject, signal, onAbort: null };
    entry.onAbort = () => {
      const index = waitQ.indexOf(entry);
      if (index !== -1) waitQ.splice(index, 1);
      signal?.removeEventListener("abort", entry.onAbort);
      reject(abortError(signal));
    };
    signal?.addEventListener("abort", entry.onAbort, { once: true });
    waitQ.push(entry);
  });
}
function release() {
  inFlight = Math.max(0, inFlight - 1);
  while (waitQ.length) {
    const next = waitQ.shift();
    next.signal?.removeEventListener("abort", next.onAbort);
    if (next.signal?.aborted) {
      next.reject(abortError(next.signal));
      continue;
    }
    inFlight++;
    next.resolve();
    break;
  }
}

// ----- pdf text + rendering -----

// Text-content items reduced to what figures.js needs: a user-space bbox per
// item ([x,y] = baseline origin from the transform; width/height already in
// user units), the string, and the end-of-line flag.
async function extractTextItems(page) {
  const tc = await page.getTextContent();
  const items = [];
  for (const it of tc.items) {
    if (typeof it.str !== "string") continue;
    const t = it.transform;
    const x = t[4];
    const y = t[5];
    const w = it.width || 0;
    const h = it.height || Math.hypot(t[1], t[3]) || 0;
    items.push({ x0: x, y0: y, x1: x + w, y1: y + h, str: it.str, hasEOL: !!it.hasEOL });
  }
  return items;
}

// Walk the page's operator list, tracking the graphics CTM (save/restore/cm),
// and collect user-space bounding boxes of painted images vs. vector ink. Image
// masks (often glyph-like vector art) count as ink. constructPath args carry a
// precomputed local-space bbox at index 2 which we map through the CTM.
async function rawGraphics(page) {
  const { fnArray, argsArray } = await page.getOperatorList();
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  const images = [];
  const paths = [];
  const isImg = (fn) =>
    fn === OPS.paintImageXObject ||
    fn === OPS.paintImageXObjectRepeat ||
    fn === OPS.paintInlineImageXObject ||
    fn === OPS.paintInlineImageXObjectGroup;
  const isMask = (fn) =>
    fn === OPS.paintImageMaskXObject ||
    fn === OPS.paintImageMaskXObjectGroup ||
    fn === OPS.paintImageMaskXObjectRepeat ||
    fn === OPS.paintSolidColorImageMask;
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    if (fn === OPS.save) stack.push(ctm.slice());
    else if (fn === OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.transform) ctm = Util.transform(ctm, argsArray[i]);
    else if (isImg(fn)) images.push(Util.getAxialAlignedBoundingBox([0, 0, 1, 1], ctm));
    else if (isMask(fn)) paths.push(Util.getAxialAlignedBoundingBox([0, 0, 1, 1], ctm));
    else if (fn === OPS.constructPath) {
      const lb = argsArray[i] && argsArray[i][2];
      if (lb && Number.isFinite(lb[0]) && Number.isFinite(lb[2]))
        paths.push(Util.getAxialAlignedBoundingBox(lb, ctm));
    }
  }
  return { images, paths };
}

// Per-page analysis: detected figure/table regions, geometry-corrected reading
// order, then translation input with region text removed and markers inserted.
// Memoized so rendering, translation, and export share exactly the same layout.
async function ensureAnalysis(idx) {
  const st = pageState[idx];
  if (st.analysis) return st.analysis;
  const page = await pdfDoc.getPage(idx + 1);
  const items = await extractTextItems(page);
  let regions = [];
  let layoutRegions = regions;
  if (settings.embedFigures) {
    try {
      const { images, paths } = await rawGraphics(page);
      regions = detectRegions({ images, paths, textItems: items, pageView: page.view });
      layoutRegions = regions;
    } catch (e) {
      console.warn("figure detect failed on page", idx + 1, e);
    }
  } else {
    // Even when crops are disabled, exclude confidently detected text tables
    // from column voting. Their aligned cells can otherwise masquerade as a
    // three-column article; the table text itself remains untouched below.
    try {
      layoutRegions = detectRegions({ textItems: items, pageView: page.view });
    } catch (e) {
      console.warn("text-table layout detect failed on page", idx + 1, e);
    }
  }
  const { items: orderedItems, ...layout } = orderTextItems(items, page.view, layoutRegions);
  const markedText = buildMarkedText(orderedItems, regions, page.pageNumber);
  st.analysis = { regions, markedText, layout };
  return st.analysis;
}

// Render the page once off-screen at FIG_SCALE and crop every region that still
// needs a bitmap. dataURLs are stashed on the region objects (memoized).
async function ensureCrops(idx) {
  const st = pageState[idx];
  const regions = st.analysis?.regions || [];
  const todo = regions.filter((r) => !r.dataURL);
  if (!todo.length) return;
  try {
    const page = await pdfDoc.getPage(idx + 1);
    const viewport = page.getViewport({ scale: FIG_SCALE });
    const full = document.createElement("canvas");
    full.width = Math.ceil(viewport.width);
    full.height = Math.ceil(viewport.height);
    const ctx = full.getContext("2d");
    ctx.fillStyle = "#fff"; // pdf.js renders on transparent; flatten to white
    ctx.fillRect(0, 0, full.width, full.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    for (const r of todo) r.dataURL = cropFrac(full, r.frac);
  } catch (e) {
    console.warn("figure crop failed on page", idx + 1, e);
  }
}

function cropFrac(full, frac) {
  const padX = full.width * 0.006;
  const padY = full.height * 0.004;
  const sx = Math.max(0, Math.floor(frac.left * full.width - padX));
  const sy = Math.max(0, Math.floor(frac.top * full.height - padY));
  const sw = Math.min(full.width - sx, Math.ceil((frac.right - frac.left) * full.width + 2 * padX));
  const sh = Math.min(full.height - sy, Math.ceil((frac.bottom - frac.top) * full.height + 2 * padY));
  const c = document.createElement("canvas");
  c.width = Math.max(1, sw);
  c.height = Math.max(1, sh);
  c.getContext("2d").drawImage(full, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c.toDataURL("image/png");
}

function figureHtml(r) {
  return `<figure class="trans-fig"><img src="${r.dataURL}" alt="图/表 ${r.id}" loading="lazy"></figure>`;
}

// Swap {{FIGURE_n}} placeholders in the translated HTML back to the cropped
// images. Any region whose placeholder the model dropped is appended at the end
// so a figure is never silently lost.
function injectFigures(html, regions) {
  if (!regions.length) return html;
  const byId = (n) => regions.find((r) => r.id === +n);
  const used = new Set();
  const swap = (_, n) => {
    const r = byId(n);
    if (!r || !r.dataURL) return "";
    used.add(+n);
    return figureHtml(r);
  };
  const pWrapped = new RegExp(`<p>\\s*${MARKER_RE.source}\\s*</p>`, "g");
  html = html.replace(pWrapped, swap).replace(new RegExp(MARKER_RE.source, "g"), swap);
  const leftover = regions.filter((r) => r.dataURL && !used.has(r.id));
  if (leftover.length) {
    html +=
      `<div class="trans-fig-extra"><div class="trans-fig-note">附：本页未能在译文中定位的图 / 表</div>` +
      leftover.map(figureHtml).join("") +
      `</div>`;
  }
  return html;
}

// Full-height shimmer placeholder shown while a page is being translated, so the
// right column reserves the page's height instead of collapsing to a one-line hint.
function showSkeleton(st) {
  st.transEl.className = "trans-body skeleton-wrap";
  st.transEl.setAttribute("aria-busy", "true");
  st.transEl.innerHTML =
    '<div class="skeleton" aria-label="翻译中">' +
    '<div class="sk-line h-title w60"></div>' +
    '<div class="sk-line w100"></div><div class="sk-line w97"></div><div class="sk-line w95"></div><div class="sk-line w70"></div>' +
    '<div class="sk-gap"></div>' +
    '<div class="sk-line w100"></div><div class="sk-line w92"></div><div class="sk-line w98"></div><div class="sk-line w55"></div>' +
    '<div class="sk-block"></div>' +
    '<div class="sk-line w100"></div><div class="sk-line w94"></div><div class="sk-line w88"></div><div class="sk-line w60"></div>' +
    "</div>";
}

function hideIncompleteFigureMarker(md) {
  const start = md.lastIndexOf("{{");
  if (start === -1) return md;
  const tail = md.slice(start);
  if (tail.includes("}}")) return md;
  const compact = tail.replace(/\s+/g, "").toUpperCase();
  const body = compact.slice(2);
  if ("FIGURE_".startsWith(body) || /^FIGURE_?\d*$/.test(body)) {
    return md.slice(0, start);
  }
  return md;
}

function renderStreamingMarkdown(md) {
  const safe = hideIncompleteFigureMarker(md).replace(
    new RegExp(MARKER_RE.source, "g"),
    "\n\n_图 / 表将在翻译完成后插入_\n\n"
  );
  return renderMarkdown(safe);
}

function createStreamingPreview(st) {
  let latest = "";
  let timer = null;

  const render = () => {
    timer = null;
    if (!latest.trim()) return;
    st.transEl.className = "trans-body streaming";
    st.transEl.setAttribute("aria-busy", "true");
    st.transEl.innerHTML = renderStreamingMarkdown(latest);
  };
  const cancel = () => {
    if (timer != null) clearTimeout(timer);
    timer = null;
  };

  return {
    update(text, meta = {}) {
      latest = text || "";
      if (meta.reset) {
        cancel();
        showSkeleton(st);
        return;
      }
      if (timer == null) timer = setTimeout(render, STREAM_RENDER_INTERVAL_MS);
    },
    flush() {
      cancel();
      render();
    },
    cancel,
  };
}

async function renderCanvas(page, canvas) {
  const base = page.getViewport({ scale: 1 });
  const targetWidth = canvas.parentElement.clientWidth || 600;
  const scale = Math.min(2.2, Math.max(1, targetWidth / base.width));
  const dpr = window.devicePixelRatio || 1;
  const viewport = page.getViewport({ scale });
  // Reserve the display height up front (before the bitmap paints) so the row —
  // and the translation skeleton on the right — gets the page's full height.
  canvas.style.width = `${Math.floor(viewport.width)}px`;
  canvas.style.height = `${Math.floor(viewport.height)}px`;
  const ctx = canvas.getContext("2d");
  canvas.width = Math.floor(viewport.width * dpr);
  canvas.height = Math.floor(viewport.height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  await page.render({ canvasContext: ctx, viewport }).promise;
}

async function translatePage(idx, { force = false, auto = false } = {}) {
  const st = pageState[idx];
  if (!st || st.translating) return;
  if (st.done && !force) return;

  const controller = new AbortController();
  const { signal } = controller;
  const requestSettings = {
    ...settings,
    reasoningEffort: selectedReasoningEffort(),
    reasoningProfile: reasoningCapability?.protocol || settings.reasoningProfile,
  };
  let streamingPreview = null;
  st.translating = true;
  st.controller = controller;
  st.btn.disabled = true;
  if (force) {
    st.done = false;
    st.btn.textContent = "翻译";
  }
  showSkeleton(st);
  updateStatus();

  try {
    // Re-translation is intentionally destructive after the user confirms it.
    // The confirmation dialog offers a download before this cache entry is removed.
    if (force) await cacheDelete(idx + 1);
    throwIfAborted(signal);
    const { regions, markedText } = await ensureAnalysis(idx);
    throwIfAborted(signal);
    const prose = markedText.replace(MARKER_RE, "").trim();

    // No prose to translate. If we cropped figures/tables, show those (no API
    // call needed — covers full-page figures and scanned pages); else say so.
    if (prose.length < 2) {
      if (regions.length) {
        await ensureCrops(idx);
        throwIfAborted(signal);
        const figs = regions.filter((r) => r.dataURL).map(figureHtml).join("");
        if (figs) {
          st.transEl.className = "trans-body";
          st.transEl.removeAttribute("aria-busy");
          st.transEl.innerHTML = figs;
        } else {
          setTransState(st, "empty", "（本页为图像，裁剪失败）");
        }
      } else {
        setTransState(st, "empty", "（本页无可提取文本，可能是整页图表 / 扫描页）");
      }
      st.done = true;
      st.btn.textContent = "重新翻译";
      return;
    }

    // Prose needs the API; surface missing connection settings only now (they
    // aren't needed for the figures-only case above). st.done stays false so it retries.
    if (!settings.apiKey) {
      setTransState(st, "error", "未配置 API key —— 点右上角“设置”填入后即可翻译。");
      return;
    }
    if (!resolveModel(settings)) {
      setTransState(st, "error", "未配置模型 —— 点右上角“设置”填写模型 ID 后即可翻译。");
      return;
    }

    let md = force ? null : await cacheGet(idx + 1);
    throwIfAborted(signal);
    let strictCompleteness = false;
    if (md != null) {
      const quality = assessTranslationCompleteness(markedText, md);
      if (!quality.complete) {
        console.warn("[pdf-bilingual] discarding incomplete cached translation", quality);
        await cacheDelete(idx + 1);
        md = null;
        strictCompleteness = true;
      }
    }
    if (md == null) {
      let acquired = false;
      try {
        await acquire(signal);
        acquired = true;
        // Auto-translation only: if the user scrolled far away while this page
        // waited for a free slot, skip the API call to save cost. It retries
        // when scrolled back into view (st.done stays false). Manual clicks
        // (auto=false) always translate regardless of position.
        if (auto && !isNear(st.row, 1500)) {
          setTransState(st, "loading", "尚未翻译");
          return;
        }
        streamingPreview = createStreamingPreview(st);
        md = await requestCompleteTranslation(markedText, requestSettings, {
          strictCompleteness,
          signal,
          onProgress: streamingPreview.update,
        });
        streamingPreview.flush();
      } finally {
        if (acquired) release();
      }
      throwIfAborted(signal);
      await cacheSet(idx + 1, md);
    }
    throwIfAborted(signal);
    await ensureCrops(idx);
    throwIfAborted(signal);
    st.transEl.className = "trans-body";
    st.transEl.removeAttribute("aria-busy");
    st.transEl.innerHTML = injectFigures(renderMarkdown(md), regions);
    st.done = true;
    st.btn.textContent = "重新翻译";
  } catch (e) {
    const msg = String(e?.message || e);
    if (e?.name === "AbortError" || msg === "TRANSLATION_STOPPED") {
      setTransState(st, "loading", "翻译已停止");
      st.done = false;
      st.btn.textContent = "翻译";
      return;
    }
    setTransState(
      st,
      "error",
      msg === "NO_API_KEY"
        ? "未配置 API key"
        : msg === "NO_MODEL"
          ? "未配置模型"
          : msg === "INCOMPLETE_TRANSLATION"
            ? "翻译结果不完整：模型返回内容缺少本页正文，已拒绝缓存。请点“重译”或更换模型。"
          : `翻译失败：${msg.slice(0, 400)}`
    );
  } finally {
    streamingPreview?.cancel();
    st.translating = false;
    if (st.controller === controller) st.controller = null;
    st.btn.disabled = false;
    updateStatus();
  }
}

function stopAllTranslations() {
  const active = pageState.filter((st) => st?.translating && st.controller);
  if (!active.length) return;
  stopButton.disabled = true;
  clearTimeout(statusNoticeTimer);
  statusNoticeTimer = null;
  statusEl.textContent = `正在停止 ${active.length} 个翻译任务…`;
  for (const st of active) {
    st.controller.abort(new DOMException("TRANSLATION_STOPPED", "AbortError"));
  }
}

function openRetranslateDialog(idx) {
  pendingRetranslateIdx = idx;
  retranslateDialog.showModal();
}

function closeRetranslateDialog() {
  pendingRetranslateIdx = null;
  if (retranslateDialog.open) retranslateDialog.close();
}

// ----- page rows -----

function makeRow(idx) {
  const row = document.createElement("section");
  row.className = "page-row";
  row.dataset.page = String(idx + 1);

  const orig = document.createElement("div");
  orig.className = "pane pane-orig";
  const label = document.createElement("div");
  label.className = "page-label";
  label.textContent = `第 ${idx + 1} 页`;
  const canvas = document.createElement("canvas");
  canvas.className = "page-canvas";
  orig.append(label, canvas);

  const trans = document.createElement("div");
  trans.className = "pane pane-trans";
  const bar = document.createElement("div");
  bar.className = "trans-bar";
  const btn = document.createElement("button");
  btn.className = "mini";
  btn.textContent = "翻译";
  btn.addEventListener("click", () => {
    if (pageState[idx].done) openRetranslateDialog(idx);
    else translatePage(idx);
  });
  bar.appendChild(btn);
  const body = document.createElement("div");
  body.className = "trans-body loading";
  body.textContent = "尚未翻译";
  trans.append(bar, body);

  row.append(orig, trans);
  pagesEl.appendChild(row);

  pageState[idx] = {
    row,
    canvas,
    transEl: body,
    btn,
    canvasRendered: false,
    translating: false,
    done: false,
    controller: null,
  };
}

const io = new IntersectionObserver(
  (entries) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      const idx = Number(en.target.dataset.page) - 1;
      const st = pageState[idx];
      if (!st) continue;
      if (!st.canvasRendered) {
        st.canvasRendered = true;
        pdfDoc
          .getPage(idx + 1)
          .then((page) => renderCanvas(page, st.canvas))
          .catch((e) => console.error("render page", idx + 1, e));
      }
      if (settings.autoTranslate && !st.done && !st.translating) {
        translatePage(idx, { auto: true });
      }
    }
  },
  { rootMargin: "400px 0px" }
);

function kickVisible() {
  for (let i = 0; i < pageState.length; i++) {
    const st = pageState[i];
    if (!st) continue;
    const r = st.row.getBoundingClientRect();
    if (r.top < window.innerHeight && r.bottom > 0 && !st.done && !st.translating) {
      translatePage(i, { auto: true });
    }
  }
}

// Replace the {{FIGURE_n}} markers in a page's cached translation with the
// page's cropped figures/tables as embedded data-URL images, so the exported
// file carries the figures too (roadmap §2 "导出带图"). Pages translated without
// markers (or with figures off) export as text, unchanged.
async function mdWithFigures(idx, md) {
  if (!/\{\{\s*FIGURE[_ ]?\d+\s*\}\}/.test(md)) return md;
  let regions;
  try {
    ({ regions } = await ensureAnalysis(idx));
    await ensureCrops(idx);
  } catch {
    return md.replace(MARKER_RE, "");
  }
  const byId = (n) => regions.find((r) => r.id === +n);
  const used = new Set();
  let body = md.replace(new RegExp(MARKER_RE.source, "g"), (_, n) => {
    const r = byId(n);
    if (!r || !r.dataURL) return "";
    used.add(+n);
    return `\n\n![图/表 ${n}](${r.dataURL})\n\n`;
  });
  const extra = regions.filter((r) => r.dataURL && !used.has(r.id));
  if (extra.length)
    body += "\n\n" + extra.map((r) => `![图/表 ${r.id}](${r.dataURL})`).join("\n\n");
  return body;
}

// Dump every page's cached translation into one Markdown file and download it,
// with figures/tables embedded as images. Lets you review the whole document at
// once (and is just a handy export).
async function exportBilingual() {
  if (!pdfDoc) return;
  statusEl.textContent = "正在生成导出…";
  const out = [`# ${titleEl.textContent}`, ``, `> 来源：${fileUrl}`, ``];
  let missing = 0;
  for (let i = 0; i < pdfDoc.numPages; i++) {
    const md = await cacheGet(i + 1);
    out.push(``, `---`, ``, `## 第 ${i + 1} 页`, ``);
    if (md && md.trim()) out.push(await mdWithFigures(i, md));
    else {
      out.push(`_（本页尚未翻译）_`);
      missing++;
    }
  }
  const blob = new Blob([out.join("\n")], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const name = (titleEl.textContent || "pdf").replace(/[^\w.\-]+/g, "_");
  a.href = url;
  a.download = `${name}-双语对照.md`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  statusEl.textContent = missing
    ? `已导出（其中 ${missing} 页尚未翻译）`
    : `已导出全部 ${pdfDoc.numPages} 页译文`;
}

// ----- init -----

async function init() {
  settings = await getSettings();
  try {
    reasoningCapability = await getCachedReasoningCapability(settings);
  } catch (error) {
    console.warn("[pdf-bilingual] failed to read reasoning capability cache", error);
  }
  reasoningCapability ||= provisionalReasoningCapability(settings);
  const normalizedEffort = normalizeReasoningEffort(
    settings.reasoningEffort,
    reasoningCapability.levels
  );
  configureReasoningSlider(reasoningCapability, normalizedEffort);
  if (
    settings.reasoningEffort !== normalizedEffort ||
    settings.reasoningProfile !== reasoningCapability.protocol
  ) {
    settings.reasoningEffort = normalizedEffort;
    settings.reasoningProfile = reasoningCapability.protocol;
    await saveSettings(settings);
  }

  reasoningSlider.addEventListener("input", updateReasoningSliderDisplay);
  reasoningSlider.addEventListener("change", async () => {
    const effort = selectedReasoningEffort();
    settings.reasoningEffort = effort;
    settings.reasoningProfile = reasoningCapability.protocol;
    const stored = await getSettings();
    stored.reasoningEffort = effort;
    stored.reasoningProfile = reasoningCapability.protocol;
    await saveSettings(stored);
    setTransientStatus(
      `思考强度已调为“${reasoningLevelLabel(effort)}”；已译页面需点“重新翻译”后生效`
    );
  });
  chrome.storage.onChanged.addListener(handleReasoningStorageChange);
  stopButton.addEventListener("click", stopAllTranslations);
  retranslateDialog.addEventListener("click", (event) => {
    if (event.target === retranslateDialog) closeRetranslateDialog();
  });
  retranslateDialog.addEventListener("close", () => {
    pendingRetranslateIdx = null;
  });
  dialogDownload.addEventListener("click", async () => {
    dialogDownload.disabled = true;
    try {
      await exportBilingual();
    } finally {
      dialogDownload.disabled = false;
    }
  });
  dialogConfirm.addEventListener("click", () => {
    const idx = pendingRetranslateIdx;
    closeRetranslateDialog();
    if (idx != null) translatePage(idx, { force: true });
  });

  autoToggle.checked = settings.autoTranslate !== false;
  autoToggle.addEventListener("change", async () => {
    settings.autoTranslate = autoToggle.checked;
    const s = await getSettings();
    s.autoTranslate = autoToggle.checked;
    await saveSettings(s);
    if (settings.autoTranslate) kickVisible();
  });
  $("#btn-settings").addEventListener("click", () => chrome.runtime.openOptionsPage());
  $("#btn-export").addEventListener("click", exportBilingual);

  fileUrl = getFileParam();
  if (!fileUrl) {
    finishPdfLoading();
    showBanner("缺少 file 参数，无法确定要打开哪个 PDF。", "error");
    return;
  }
  try {
    titleEl.textContent = decodeURIComponent(fileUrl.split("/").pop() || "PDF") || "PDF";
  } catch {
    titleEl.textContent = "PDF";
  }
  titleEl.title = fileUrl;

  // The same floating ball persists here; clicking it returns to the original PDF.
  // (If "自动接管" is on for this source the nav gets redirected straight back —
  // that's the user opting into always-takeover, so we don't special-case it.)
  window.PdfBilingualBall?.mount({
    title: "返回原文 PDF（右键：关闭悬浮球）",
    onActivate: () => {
      location.href = fileUrl;
    },
  });

  // Gate the fetch on host access first; ensureHostAccess shows its own authorize
  // UI in the banner. Done before the api-key notice so that notice isn't clobbered.
  if (!(await ensureHostAccess(fileUrl))) {
    finishPdfLoading();
    return;
  }

  if (!settings.apiKey || !resolveModel(settings)) {
    showBanner(
      "翻译服务尚未配置完成 —— 点击右上角“设置”填写 API Key 和模型后即可开始翻译。",
      "warn"
    );
  }

  let buf;
  try {
    const res = await fetch(fileUrl);
    if (!res.ok) throw new Error(`下载 PDF 失败 ${res.status}`);
    buf = await res.arrayBuffer();
  } catch (e) {
    finishPdfLoading();
    showBanner(`无法获取 PDF：${String(e?.message || e)}`, "error");
    return;
  }

  try {
    pdfDoc = await pdfjsLib.getDocument({
      data: buf,
      cMapUrl: CMAP_URL,
      cMapPacked: true,
      standardFontDataUrl: FONT_URL,
    }).promise;
  } catch (e) {
    finishPdfLoading();
    showBanner(`PDF 解析失败：${String(e?.message || e)}`, "error");
    return;
  }

  metaEl.textContent = `· ${pdfDoc.numPages} 页`;
  for (let i = 0; i < pdfDoc.numPages; i++) {
    makeRow(i);
    io.observe(pageState[i].row);
  }
  finishPdfLoading();
  updateStatus();
}

init().catch((error) => {
  finishPdfLoading();
  console.error("[pdf-bilingual] failed to initialize viewer:", error);
  showBanner(`读取 PDF 失败：${String(error?.message || error)}`, "error");
});
