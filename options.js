import { getSettings, saveSettings, PROVIDER_DEFAULTS, DEFAULTS } from "./config.js";
import { translateText } from "./translate.js";

const el = (id) => document.getElementById(id);

function applyHints() {
  const d = PROVIDER_DEFAULTS[el("provider").value] || {};
  el("baseUrlHint").textContent = d.baseUrl ? `默认 ${d.baseUrl}` : "";
  el("modelHint").textContent = d.model ? `默认 ${d.model}` : "";
}

async function load() {
  const s = await getSettings();
  el("provider").value = s.provider;
  el("apiKey").value = s.apiKey || "";
  el("baseUrl").value = s.baseUrl || "";
  el("model").value = s.model || "";
  el("targetLang").value = s.targetLang || "";
  el("sourceLang").value = s.sourceLang || "";
  el("concurrency").value = s.concurrency || 2;
  el("autoTranslate").checked = s.autoTranslate !== false;
  applyHints();
}

function collect() {
  return {
    provider: el("provider").value,
    apiKey: el("apiKey").value.trim(),
    baseUrl: el("baseUrl").value.trim(),
    model: el("model").value.trim(),
    targetLang: el("targetLang").value.trim() || DEFAULTS.targetLang,
    sourceLang: el("sourceLang").value.trim() || "auto",
    concurrency: Math.max(1, Math.min(8, Number(el("concurrency").value) || 2)),
    autoTranslate: el("autoTranslate").checked,
  };
}

function setStatus(msg, kind = "") {
  const s = el("status");
  s.textContent = msg;
  s.className = `status ${kind}`;
}

el("provider").addEventListener("change", applyHints);

el("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  await saveSettings(collect());
  setStatus("已保存 ✓", "ok");
});

el("test").addEventListener("click", async () => {
  const s = collect();
  if (!s.apiKey) {
    setStatus("请先填入 API key", "err");
    return;
  }
  setStatus("测试中…");
  try {
    const out = await translateText("Hello, world. This is a connectivity test.", s);
    setStatus(`成功 ✓ 返回：${out.slice(0, 40)}…`, "ok");
  } catch (e) {
    setStatus(`失败：${String(e?.message || e).slice(0, 220)}`, "err");
  }
});

el("clear").addEventListener("click", async () => {
  const all = await chrome.storage.local.get(null);
  const keys = Object.keys(all).filter((k) => k.startsWith("tr:"));
  if (keys.length) await chrome.storage.local.remove(keys);
  setStatus(`已清除 ${keys.length} 页缓存`, "ok");
});

load();
