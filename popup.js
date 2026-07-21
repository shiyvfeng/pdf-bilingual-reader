import { getSettings, resolveModel } from "./config.js";

const el = (id) => document.getElementById(id);

function openViewer(url) {
  if (!url) return;
  chrome.tabs.create({
    url: chrome.runtime.getURL(`viewer.html?file=${encodeURIComponent(url)}`),
  });
  window.close();
}

el("open").addEventListener("click", () => {
  const u = el("url").value.trim();
  if (!/^https?:\/\//.test(u)) {
    el("msg").textContent = "请输入以 http(s):// 开头的 PDF 链接";
    return;
  }
  openViewer(u);
});

el("url").addEventListener("keydown", (e) => {
  if (e.key === "Enter") el("open").click();
});

el("useCurrent").addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const u = tab?.url || "";
  // If we're already inside our viewer, re-open the underlying file.
  const inViewer = /viewer\.html\?file=([^&]+)/.exec(u);
  if (inViewer) {
    openViewer(decodeURIComponent(inViewer[1]));
    return;
  }
  if (/\.pdf($|\?|#)/i.test(u) || /arxiv\.org\/pdf\//i.test(u)) {
    openViewer(u);
  } else {
    el("msg").textContent = "当前标签页看起来不是 PDF，可手动粘贴链接。";
  }
});

el("settings").addEventListener("click", (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});

(async () => {
  const s = await getSettings();
  const ks = el("keyState");
  if (s.apiKey && resolveModel(s)) {
    ks.textContent = `翻译服务已配置 · ${s.provider}`;
    ks.className = "ok";
  } else {
    ks.textContent = "翻译服务未配置完整";
    ks.className = "warn";
  }
})();
