import { getSettings, saveSettings, PROVIDER_DEFAULTS, DEFAULTS } from "./config.js";
import { translateText } from "./translate.js";

const el = (id) => document.getElementById(id);
const form = el("form");
let isHydrating = true;
let hasUnsavedChanges = false;
let clearArmed = false;
let clearTimer = null;

function applyProviderContext() {
  const defaults = PROVIDER_DEFAULTS[el("provider").value] || {};
  el("baseUrlHint").textContent = defaults.baseUrl
    ? `留空时使用 ${defaults.baseUrl}`
    : "请填写完整的接口地址";
}

function syncScopeState() {
  const enabled = el("pdfBall").checked || el("autoIntercept").checked;
  const isAll = el("interceptScope").value === "all";
  el("interceptScope").disabled = !enabled;
  el("scopePanel").classList.toggle("is-disabled", !enabled);
  el("scopeHelp").textContent = enabled
    ? "此范围同时用于悬浮球和自动接管。"
    : "开启悬浮球或自动接管后，才需要设置生效范围。";
  el("permissionNote").hidden = !enabled || !isAll;
}

function setStatus(message, kind = "") {
  const status = el("status");
  status.textContent = message;
  status.className = `status ${kind}`.trim();
}

function setBusy(button, busy, busyLabel) {
  if (!button.dataset.idleLabel) button.dataset.idleLabel = button.textContent;
  button.disabled = busy;
  button.setAttribute("aria-busy", String(busy));
  button.textContent = busy ? busyLabel : button.dataset.idleLabel;
}

function markDirty() {
  if (!isHydrating) {
    hasUnsavedChanges = true;
    setStatus("有未保存的更改", "dirty");
  }
}

async function load() {
  try {
    const settings = await getSettings();
    el("provider").value = settings.provider;
    el("apiKey").value = settings.apiKey || "";
    el("baseUrl").value = settings.baseUrl || "";
    el("model").value = settings.model || "";
    el("targetLang").value = settings.targetLang || "";
    el("sourceLang").value = settings.sourceLang || "";
    el("concurrency").value = settings.concurrency || 2;
    el("autoTranslate").checked = settings.autoTranslate !== false;
    el("embedFigures").checked = settings.embedFigures !== false;
    el("pdfBall").checked = settings.pdfBall !== false;
    el("autoIntercept").checked = !!settings.autoIntercept;
    el("interceptScope").value = settings.interceptScope || "arxiv";
    applyProviderContext();
    syncScopeState();
  } catch (error) {
    setStatus(`读取设置失败：${String(error?.message || error)}`, "err");
  } finally {
    isHydrating = false;
    hasUnsavedChanges = false;
  }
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
    embedFigures: el("embedFigures").checked,
    pdfBall: el("pdfBall").checked,
    autoIntercept: el("autoIntercept").checked,
    interceptScope: el("interceptScope").value,
  };
}

function requireConnectionFields() {
  if (form.reportValidity()) return true;
  setStatus("请先补全必填项，并检查输入格式", "err");
  return false;
}

el("provider").addEventListener("change", applyProviderContext);
el("pdfBall").addEventListener("change", syncScopeState);
el("autoIntercept").addEventListener("change", syncScopeState);
el("interceptScope").addEventListener("change", syncScopeState);

form.addEventListener("input", markDirty);
form.addEventListener(
  "invalid",
  () => setStatus("请先补全必填项，并检查输入格式", "err"),
  true
);

el("toggleKey").addEventListener("click", () => {
  const input = el("apiKey");
  const reveal = input.type === "password";
  input.type = reveal ? "text" : "password";
  el("toggleKey").textContent = reveal ? "隐藏" : "显示";
  el("toggleKey").setAttribute("aria-pressed", String(reveal));
  input.focus();
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = el("save");
  const settings = collect();
  setBusy(button, true, "保存中…");

  try {
    // Broad PDF coverage needs host access for link interception, viewer fetches,
    // and the floating ball. Only ask when at least one related feature is on.
    if (
      settings.interceptScope === "all" &&
      (settings.pdfBall || settings.autoIntercept)
    ) {
      const granted = await chrome.permissions.request({
        origins: ["http://*/*", "https://*/*"],
      });
      if (!granted) {
        settings.interceptScope = "arxiv";
        el("interceptScope").value = "arxiv";
        syncScopeState();
        await saveSettings(settings);
        hasUnsavedChanges = false;
        setStatus("未授予网站访问权限，生效范围已退回仅 arXiv", "err");
        return;
      }
    }

    await saveSettings(settings);
    hasUnsavedChanges = false;
    setStatus("设置已保存", "ok");
  } catch (error) {
    setStatus(`保存失败：${String(error?.message || error)}`, "err");
  } finally {
    setBusy(button, false, "");
  }
});

el("test").addEventListener("click", async () => {
  if (!requireConnectionFields()) return;
  const button = el("test");
  const settings = collect();
  setBusy(button, true, "测试中…");
  setStatus("正在连接翻译服务…");

  try {
    await translateText(
      "Hello, world. This is a connectivity test.",
      settings
    );
    setStatus(hasUnsavedChanges ? "连接成功，当前设置尚未保存" : "连接成功", "ok");
  } catch (error) {
    setStatus(`连接失败：${String(error?.message || error).slice(0, 220)}`, "err");
  } finally {
    setBusy(button, false, "");
  }
});

function resetClearButton(restoreStatus = false) {
  clearArmed = false;
  clearTimeout(clearTimer);
  clearTimer = null;
  el("clear").textContent = "清除缓存";
  el("clear").classList.remove("danger");
  if (restoreStatus) {
    setStatus(hasUnsavedChanges ? "有未保存的更改" : "", hasUnsavedChanges ? "dirty" : "");
  }
}

el("clear").addEventListener("click", async () => {
  if (!clearArmed) {
    clearArmed = true;
    el("clear").textContent = "再次点击确认";
    el("clear").classList.add("danger");
    setStatus("清除后无法恢复，请再次点击确认", "err");
    clearTimer = setTimeout(() => resetClearButton(true), 5000);
    return;
  }

  const button = el("clear");
  clearTimeout(clearTimer);
  clearTimer = null;
  setBusy(button, true, "清除中…");
  try {
    const all = await chrome.storage.local.get(null);
    const keys = Object.keys(all).filter((key) => key.startsWith("tr:"));
    if (keys.length) await chrome.storage.local.remove(keys);
    setStatus(
      hasUnsavedChanges
        ? `已清除 ${keys.length} 页翻译缓存；另有设置尚未保存`
        : `已清除 ${keys.length} 页翻译缓存`,
      hasUnsavedChanges ? "dirty" : "ok"
    );
  } catch (error) {
    setStatus(`清除失败：${String(error?.message || error)}`, "err");
  } finally {
    setBusy(button, false, "");
    resetClearButton();
  }
});

load();
