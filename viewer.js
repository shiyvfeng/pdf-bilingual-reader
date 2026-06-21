// The bilingual viewer. Left pane = pdf.js-rendered original page (canvas),
// right pane = LLM translation rendered from Markdown. Each PDF page is one
// flex row [original | translation] inside a single scroll container, so the
// two sides stay aligned per page without any cross-pane scroll-sync logic
// (handoff §D — the per-page row layout is a deliberate simplification).
//
// Pages render and translate lazily as they scroll into view (cost control,
// handoff MVP bullet "选页范围"). Translations are cached in chrome.storage.

import * as pdfjsLib from "./lib/pdf.mjs";
import { getSettings, saveSettings, resolveModel } from "./config.js";
import { translateText } from "./translate.js";
import { renderMarkdown } from "./markdown.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("lib/pdf.worker.mjs");
const CMAP_URL = chrome.runtime.getURL("lib/cmaps/");
const FONT_URL = chrome.runtime.getURL("lib/standard_fonts/");

const $ = (sel) => document.querySelector(sel);
const pagesEl = $("#pages");
const statusEl = $("#status");
const metaEl = $("#doc-meta");
const titleEl = $("#doc-title");
const bannerEl = $("#banner");
const autoToggle = $("#auto-toggle");

let settings;
let pdfDoc;
let fileUrl;
const pageState = []; // index -> { row, canvas, transEl, btn, canvasRendered, translating, done }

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

// We can fetch a cross-origin PDF only with host access to its origin. arXiv and
// the provider API hosts ship as manifest permissions; any other origin (a manual
// open, or a direct nav to viewer.html) needs a one-time runtime grant. Granting
// requires a user gesture, so when it's missing we surface an "authorize" button
// in the banner instead of letting the fetch fail with an opaque CORS error.
function originPattern(url) {
  const u = new URL(url);
  return `${u.protocol}//${u.hostname}/*`;
}
async function ensureHostAccess(url) {
  let pattern;
  try {
    pattern = originPattern(url);
  } catch {
    return true; // malformed URL — let the fetch below surface the real error
  }
  if (await chrome.permissions.contains({ origins: [pattern] })) return true;
  return new Promise((resolve) => {
    bannerEl.className = "banner warn";
    bannerEl.textContent = "需要授权读取该网站的 PDF：";
    const btn = document.createElement("button");
    btn.className = "mini";
    btn.style.marginLeft = "8px";
    btn.textContent = "授权并加载";
    btn.addEventListener("click", async () => {
      const granted = await chrome.permissions.request({ origins: [pattern] });
      if (granted) {
        hideBanner();
        resolve(true);
      } else {
        showBanner("未授权，无法读取该 PDF。可在扩展「设置 → PDF 接管」里开启「所有 PDF」。", "error");
        resolve(false);
      }
    });
    bannerEl.appendChild(btn);
  });
}

function setTransState(st, kind, text) {
  st.transEl.className = `trans-body ${kind}`;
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
  statusEl.textContent = total
    ? `已翻译 ${done}/${total}${busy ? ` · 翻译中 ${busy}` : ""}`
    : "";
}

// ----- translation cache -----

function cacheKey(page) {
  return `tr:${fileUrl}::${page}::${settings.provider}::${resolveModel(settings)}::${settings.targetLang}`;
}
async function cacheGet(page) {
  const k = cacheKey(page);
  const r = await chrome.storage.local.get(k);
  return r[k];
}
async function cacheSet(page, md) {
  await chrome.storage.local.set({ [cacheKey(page)]: md });
}

// ----- concurrency gate (limits simultaneous API calls) -----

let inFlight = 0;
const waitQ = [];
async function acquire() {
  if (inFlight < (settings.concurrency || 2)) {
    inFlight++;
    return;
  }
  await new Promise((resolve) => waitQ.push(resolve));
  inFlight++;
}
function release() {
  inFlight--;
  const next = waitQ.shift();
  if (next) next();
}

// ----- pdf text + rendering -----

async function extractPageText(page) {
  const tc = await page.getTextContent();
  let out = "";
  for (const item of tc.items) {
    out += item.str;
    if (item.hasEOL) out += "\n";
    else if (item.str && !item.str.endsWith(" ")) out += " ";
  }
  // Strip page furniture before it reaches the per-page translator, where it
  // otherwise gets woven into the prose (e.g. a footer page number ending up
  // mid-sentence). We only drop the arXiv/DOI stamp and lines that are exactly
  // THIS page's number, so body text is never touched.
  const pageNo = String(page.pageNumber || "");
  return out
    .replace(/[ \t]+\n/g, "\n")
    .replace(/arXiv:\S+(?:\s+\[[^\]]+\])?(?:\s+\d{1,2}\s+\w+\s+\d{4})?/g, "")
    .split("\n")
    .filter((ln) => ln.trim() !== pageNo)
    .join("\n")
    // Footer page number that landed at the very end without its own line break.
    .replace(new RegExp(`[\\s,，、]+${pageNo}\\s*$`), "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function renderCanvas(page, canvas) {
  const base = page.getViewport({ scale: 1 });
  const targetWidth = canvas.parentElement.clientWidth || 600;
  const scale = Math.min(2.2, Math.max(1, targetWidth / base.width));
  const dpr = window.devicePixelRatio || 1;
  const viewport = page.getViewport({ scale });
  const ctx = canvas.getContext("2d");
  canvas.width = Math.floor(viewport.width * dpr);
  canvas.height = Math.floor(viewport.height * dpr);
  canvas.style.width = `${Math.floor(viewport.width)}px`;
  canvas.style.height = `${Math.floor(viewport.height)}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  await page.render({ canvasContext: ctx, viewport }).promise;
}

async function translatePage(idx, { force = false, auto = false } = {}) {
  const st = pageState[idx];
  if (!st || st.translating) return;
  if (st.done && !force) return;

  if (!settings.apiKey) {
    setTransState(st, "error", "未配置 API key —— 点右上角“设置”填入后即可翻译。");
    return;
  }

  st.translating = true;
  st.btn.disabled = true;
  setTransState(st, "loading", "翻译中…");
  updateStatus();

  try {
    let md = force ? null : await cacheGet(idx + 1);
    if (md == null) {
      const page = await pdfDoc.getPage(idx + 1);
      const text = await extractPageText(page);
      if (!text || text.length < 2) {
        setTransState(st, "empty", "（本页无可提取文本，可能是整页图表 / 扫描页）");
        st.done = true;
        return;
      }
      await acquire();
      try {
        // Auto-translation only: if the user scrolled far away while this page
        // waited for a free slot, skip the API call to save cost. It retries
        // when scrolled back into view (st.done stays false). Manual clicks
        // (auto=false) always translate regardless of position.
        if (auto && !isNear(st.row, 1500)) {
          setTransState(st, "loading", "尚未翻译");
          return;
        }
        md = await translateText(text, settings);
      } finally {
        release();
      }
      await cacheSet(idx + 1, md);
    }
    st.transEl.className = "trans-body";
    st.transEl.innerHTML = renderMarkdown(md);
    st.done = true;
    st.btn.textContent = "重译";
  } catch (e) {
    const msg = String(e?.message || e);
    setTransState(
      st,
      "error",
      msg === "NO_API_KEY" ? "未配置 API key" : `翻译失败：${msg.slice(0, 400)}`
    );
  } finally {
    st.translating = false;
    st.btn.disabled = false;
    updateStatus();
  }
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
  btn.addEventListener("click", () => translatePage(idx, { force: pageState[idx].done }));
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

// Dump every page's cached translation into one Markdown file and download it.
// Lets you review the whole document at once (and is just a handy export).
async function exportBilingual() {
  if (!pdfDoc) return;
  const out = [`# ${titleEl.textContent}`, ``, `> 来源：${fileUrl}`, ``];
  let missing = 0;
  for (let i = 0; i < pdfDoc.numPages; i++) {
    const md = await cacheGet(i + 1);
    out.push(``, `---`, ``, `## 第 ${i + 1} 页`, ``);
    if (md && md.trim()) out.push(md);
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
  if (!(await ensureHostAccess(fileUrl))) return;

  if (!settings.apiKey) {
    showBanner("尚未配置 API key —— 点击右上角“设置”填入你的 key 后即可开始翻译。", "warn");
  }

  let buf;
  try {
    const res = await fetch(fileUrl);
    if (!res.ok) throw new Error(`下载 PDF 失败 ${res.status}`);
    buf = await res.arrayBuffer();
  } catch (e) {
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
    showBanner(`PDF 解析失败：${String(e?.message || e)}`, "error");
    return;
  }

  metaEl.textContent = `· ${pdfDoc.numPages} 页`;
  for (let i = 0; i < pdfDoc.numPages; i++) {
    makeRow(i);
    io.observe(pageState[i].row);
  }
  updateStatus();
}

init();
