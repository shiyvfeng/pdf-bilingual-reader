// Shared settings + storage helpers. Used by the viewer, options page, popup,
// and the translation module. Settings live in chrome.storage.local under the
// single key "settings". No API key is ever bundled — the user brings their own.

export const DEFAULTS = {
  provider: "openai", // "openai" | "anthropic" | "gemini"
  apiKey: "",
  baseUrl: "", // optional override; falls back to per-provider default
  model: "", // user-supplied model ID; the extension intentionally has no default model
  // Translation is latency-sensitive, so use the lowest commonly supported
  // thinking level by default. Model discovery may normalize this to that
  // model's lowest non-disabled level (DeepSeek V4, for example, starts at high).
  reasoningEffort: "low",
  reasoningProfile: "openai",
  targetLang: "中文",
  sourceLang: "auto",
  autoTranslate: true, // translate pages as they scroll into view
  concurrency: 2, // max simultaneous translation requests
  // PDF link takeover. Off by default so a plain PDF click still opens Chrome's
  // native viewer; the user opts in here (or invokes the toolbar icon manually).
  autoIntercept: false,
  interceptScope: "arxiv", // when autoIntercept is on: "arxiv" | "all" (any *.pdf URL)
  // Floating ball injected on native PDF pages (one-click entry into the viewer).
  // The handoff's "no injectable DOM" was wrong about the tab's wrapper document —
  // we can't overlay translation on the PDF, but we can float our own UI on it.
  pdfBall: true,
  // Detect figures/tables on each page and re-insert them as cropped images into
  // the translation column (roadmap §2). Figures/tables otherwise vanish or garble
  // when only the text is translated. Off → behave like the text-only MVP.
  embedFigures: true,
};

export const PROVIDER_DEFAULTS = {
  openai: {
    baseUrl: "https://api.openai.com/v1",
  },
  anthropic: {
    baseUrl: "https://api.anthropic.com/v1",
  },
  gemini: {
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  },
};

export async function getSettings() {
  const stored = await chrome.storage.local.get("settings");
  return { ...DEFAULTS, ...(stored.settings || {}) };
}

export async function saveSettings(settings) {
  await chrome.storage.local.set({ settings });
}

export function resolveBaseUrl(s) {
  const base = s.baseUrl || PROVIDER_DEFAULTS[s.provider]?.baseUrl || "";
  return base.replace(/\/+$/, "");
}

export function resolveModel(s) {
  return typeof s.model === "string" ? s.model.trim() : "";
}
