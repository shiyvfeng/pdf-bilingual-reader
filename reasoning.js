// Model-aware reasoning controls shared by the options page, viewer, and
// translation backends. Provider model-catalog endpoints expose identity but
// generally not supported effort levels, so the first completed configuration
// performs one catalog lookup and, when the model is unknown, a small set of
// compatibility probes. Results are cached per provider/base URL/model.

import { DEFAULTS, resolveBaseUrl, resolveModel } from "./config.js";

export const DEFAULT_REASONING_EFFORT = DEFAULTS.reasoningEffort;
export const REASONING_CAPABILITY_CACHE_KEY = "reasoning-capabilities-v1";

export const REASONING_LEVELS = [
  { value: "off", label: "关闭" },
  { value: "minimal", label: "最低" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "xhigh", label: "极高" },
  { value: "max", label: "最大" },
  { value: "default", label: "模型默认" },
];

const LEVEL_LABELS = Object.fromEntries(REASONING_LEVELS.map((item) => [item.value, item.label]));

export function reasoningLevelLabel(value) {
  return LEVEL_LABELS[value] || value || "模型默认";
}

export function reasoningCapabilityKey(settings) {
  return [settings.provider || "openai", resolveBaseUrl(settings), resolveModel(settings)].join("::");
}

function baseHostname(settings) {
  try {
    return new URL(resolveBaseUrl(settings)).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function makeCapability(settings, { protocol, levels, note = "", detectedBy = "known-model" }) {
  return {
    key: reasoningCapabilityKey(settings),
    provider: settings.provider || "openai",
    baseUrl: resolveBaseUrl(settings),
    model: resolveModel(settings),
    protocol,
    levels,
    note,
    detectedBy,
    checkedAt: Date.now(),
  };
}

// Profiles whose exact behavior is documented by the provider. In particular,
// DeepSeek V4 accepts low/medium for compatibility but maps both back to high;
// exposing them as real levels would promise a speed improvement that does not exist.
export function knownReasoningCapability(settings) {
  const provider = settings.provider || "openai";
  const model = resolveModel(settings).toLowerCase();
  const host = baseHostname(settings);

  if (
    provider === "openai" &&
    (host === "api.deepseek.com" || /^deepseek-v4-(?:flash|pro)(?:\[.*\])?$/.test(model))
  ) {
    return makeCapability(settings, {
      protocol: "deepseek-openai",
      levels: ["off", "high", "max"],
      note: "该模型不支持低/中档；DeepSeek 会把它们映射为高。当前最低非关闭档为高。",
    });
  }

  if (provider === "gemini") {
    let levels = null;
    if (/gemini-3\.1-flash-lite-image/.test(model)) levels = ["minimal", "high"];
    else if (/gemini-3-pro/.test(model)) levels = ["low", "high"];
    else if (/gemini-3\.1-pro/.test(model)) levels = ["low", "medium", "high"];
    else if (/gemini-3(?:\.\d+)?-(?:flash|flash-lite)/.test(model)) {
      levels = ["minimal", "low", "medium", "high"];
    } else if (/gemini-2\.5-pro/.test(model)) levels = ["low", "medium", "high"];
    else if (/gemini-2\.5-flash/.test(model)) levels = ["off", "low", "medium", "high"];

    if (levels) {
      return makeCapability(settings, {
        protocol: "gemini",
        levels,
        note: levels.includes("off")
          ? "已按 Gemini 模型能力提供可用档位。"
          : "该 Gemini 模型不支持完全关闭思考。",
      });
    }
  }

  return null;
}

export function provisionalReasoningCapability(settings) {
  return (
    knownReasoningCapability(settings) ||
    makeCapability(settings, {
      protocol: settings.provider || "openai",
      levels: ["off", "low"],
      note: "首次保存或测试连接时会自动识别并缓存该模型支持的档位。",
      detectedBy: "provisional",
    })
  );
}

export function normalizeReasoningEffort(value, levels) {
  const available = Array.isArray(levels) && levels.length ? levels : ["default"];
  if (available.includes(value)) return value;
  if (available.includes(DEFAULT_REASONING_EFFORT)) return DEFAULT_REASONING_EFFORT;
  const lowestThinking = available.find((level) => !["off", "default"].includes(level));
  return lowestThinking || (available.includes("off") ? "off" : available[0]);
}

function selectedEffort(settings, override) {
  return override || settings.reasoningEffort || DEFAULT_REASONING_EFFORT;
}

export function applyReasoningToOpenAI(body, settings, override) {
  const effort = selectedEffort(settings, override);
  const protocol =
    knownReasoningCapability(settings)?.protocol || settings.reasoningProfile || "openai";

  if (effort === "default") return body;
  if (protocol === "deepseek-openai") {
    if (effort === "off") {
      body.thinking = { type: "disabled" };
      return body;
    }
    body.thinking = { type: "enabled" };
    body.reasoning_effort = effort === "max" || effort === "xhigh" ? "max" : "high";
    delete body.temperature;
    return body;
  }

  body.reasoning_effort = effort === "off" ? "none" : effort;
  delete body.temperature;
  return body;
}

export function applyReasoningToAnthropic(body, settings, override) {
  const effort = selectedEffort(settings, override);
  if (effort === "default") return body;
  if (effort === "off") body.thinking = { type: "disabled" };
  else body.output_config = { effort };
  return body;
}

export function applyReasoningToGemini(body, settings, override) {
  const effort = selectedEffort(settings, override);
  if (effort === "default") return body;
  body.generationConfig ||= {};
  body.generationConfig.thinkingConfig =
    effort === "off" ? { thinkingBudget: 0 } : { thinkingLevel: effort };
  return body;
}

async function fetchModelMetadata(settings, fetchImpl) {
  const provider = settings.provider || "openai";
  const model = resolveModel(settings);
  let url;
  let headers;

  if (provider === "gemini") {
    const cleanModel = model.replace(/^models\//, "");
    url = `${resolveBaseUrl(settings)}/models/${encodeURIComponent(cleanModel)}`;
    headers = {
      "Content-Type": "application/json",
      "x-goog-api-key": settings.apiKey,
    };
  } else if (provider === "anthropic") {
    url = `${resolveBaseUrl(settings)}/models`;
    headers = {
      "x-api-key": settings.apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    };
  } else {
    url = `${resolveBaseUrl(settings)}/models`;
    headers = { Authorization: `Bearer ${settings.apiKey}` };
  }

  const response = await fetchImpl(url, { headers });
  if ([400, 404, 405, 422].includes(response.status)) return null;
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 220);
    throw new Error(`模型信息获取失败 ${response.status}${detail ? `：${detail}` : ""}`);
  }
  const data = await response.json();
  if (provider === "gemini") return data;
  return (data.data || []).find((item) => item.id === model) || null;
}

function probeCandidates(settings) {
  switch (settings.provider) {
    case "anthropic":
      return ["off", "low", "medium", "high", "xhigh", "max"];
    case "gemini":
      return ["off", "minimal", "low", "medium", "high"];
    case "openai":
    default:
      return ["off", "minimal", "low", "medium", "high", "xhigh"];
  }
}

function buildProbeRequest(settings, effort) {
  const provider = settings.provider || "openai";
  if (provider === "anthropic") {
    const body = applyReasoningToAnthropic(
      {
        model: resolveModel(settings),
        max_tokens: 8,
        messages: [{ role: "user", content: "Reply OK." }],
      },
      settings,
      effort
    );
    return {
      url: `${resolveBaseUrl(settings)}/messages`,
      headers: {
        "Content-Type": "application/json",
        "x-api-key": settings.apiKey,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body,
    };
  }

  if (provider === "gemini") {
    const model = resolveModel(settings);
    const body = applyReasoningToGemini(
      {
        contents: [{ role: "user", parts: [{ text: "Reply OK." }] }],
        generationConfig: { maxOutputTokens: 8 },
      },
      settings,
      effort
    );
    return {
      url: `${resolveBaseUrl(settings)}/models/${model}:generateContent`,
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": settings.apiKey,
      },
      body,
    };
  }

  const body = applyReasoningToOpenAI(
    {
      model: resolveModel(settings),
      max_completion_tokens: 8,
      messages: [{ role: "user", content: "Reply OK." }],
    },
    { ...settings, reasoningProfile: "openai" },
    effort
  );
  return {
    url: `${resolveBaseUrl(settings)}/chat/completions`,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${settings.apiKey}`,
    },
    body,
  };
}

async function probeLevel(settings, effort, fetchImpl) {
  const request = buildProbeRequest(settings, effort);
  const response = await fetchImpl(request.url, {
    method: "POST",
    headers: request.headers,
    body: JSON.stringify(request.body),
  });
  await response.text();
  if (response.ok) return true;
  if ([400, 404, 422].includes(response.status)) return false;
  throw new Error(`思考强度探测失败 ${response.status}`);
}

export async function discoverReasoningCapability(settings, { fetchImpl = fetch } = {}) {
  if (!settings.apiKey) throw new Error("NO_API_KEY");
  if (!resolveModel(settings)) throw new Error("NO_MODEL");

  const known = knownReasoningCapability(settings);
  try {
    await fetchModelMetadata(settings, fetchImpl);
  } catch (error) {
    // A documented profile remains useful when a proxy omits /models or blocks
    // browser catalog requests. Unknown models must probe instead of guessing.
    if (!known) throw error;
  }
  if (known) return { ...known, detectedBy: "model-catalog", checkedAt: Date.now() };

  const candidates = probeCandidates(settings);
  const supported = (
    await Promise.all(
      candidates.map(async (effort) => ({
        effort,
        supported: await probeLevel(settings, effort, fetchImpl),
      }))
    )
  )
    .filter((item) => item.supported)
    .map((item) => item.effort);

  return makeCapability(settings, {
    protocol: settings.provider || "openai",
    levels: supported.length ? supported : ["default"],
    note: supported.length
      ? "已通过一次性兼容探测识别可用档位；更换模型或接口后会重新探测。"
      : "接口未接受可调思考参数，将使用模型默认行为。",
    detectedBy: "probe",
  });
}

export async function getCachedReasoningCapability(settings) {
  const stored = await chrome.storage.local.get(REASONING_CAPABILITY_CACHE_KEY);
  return stored[REASONING_CAPABILITY_CACHE_KEY]?.[reasoningCapabilityKey(settings)] || null;
}

export async function saveReasoningCapability(capability) {
  const stored = await chrome.storage.local.get(REASONING_CAPABILITY_CACHE_KEY);
  const all = stored[REASONING_CAPABILITY_CACHE_KEY] || {};
  all[capability.key] = capability;
  await chrome.storage.local.set({ [REASONING_CAPABILITY_CACHE_KEY]: all });
}

export async function ensureReasoningCapability(settings, { force = false } = {}) {
  if (!force) {
    const cached = await getCachedReasoningCapability(settings);
    if (cached) return cached;
  }
  const capability = await discoverReasoningCapability(settings);
  await saveReasoningCapability(capability);
  return capability;
}
