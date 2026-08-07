import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULTS } from "../config.js";
import {
  discoverReasoningCapability,
  ensureReasoningCapability,
  knownReasoningCapability,
  normalizeReasoningEffort,
} from "../reasoning.js";
import {
  buildAnthropicRequestBody,
  buildGeminiRequestBody,
  buildOpenAIRequestBody,
  translateText,
} from "../translate.js";

const deepseek = {
  provider: "openai",
  apiKey: "test-key",
  baseUrl: "https://api.deepseek.com",
  model: "deepseek-v4-flash",
  targetLang: "中文",
  sourceLang: "auto",
};

test("reasoning defaults to off and uses the lowest level only when off is unsupported", () => {
  assert.equal(DEFAULTS.reasoningEffort, "off");
  assert.equal(normalizeReasoningEffort("off", ["off", "high", "max"]), "off");
  assert.equal(normalizeReasoningEffort("off", ["medium", "high"]), "medium");
});

test("DeepSeek V4 exposes only its real off, high, and max levels", () => {
  const capability = knownReasoningCapability(deepseek);
  assert.deepEqual(capability.levels, ["off", "high", "max"]);
  assert.equal(capability.protocol, "deepseek-openai");
  assert.match(capability.note, /不支持低\/中档/);
});

test("DeepSeek request bodies default to off and retain explicit thinking levels", () => {
  const defaults = buildOpenAIRequestBody("Hello", deepseek);
  assert.deepEqual(defaults.thinking, { type: "disabled" });
  assert.equal(Object.hasOwn(defaults, "reasoning_effort"), false);
  assert.equal(defaults.temperature, 0.2);

  const low = buildOpenAIRequestBody("Hello", { ...deepseek, reasoningEffort: "low" });
  assert.deepEqual(low.thinking, { type: "enabled" });
  assert.equal(low.reasoning_effort, "high");
  assert.equal(Object.hasOwn(low, "temperature"), false);

  const off = buildOpenAIRequestBody("Hello", { ...deepseek, reasoningEffort: "off" });
  assert.deepEqual(off.thinking, { type: "disabled" });
  assert.equal(Object.hasOwn(off, "reasoning_effort"), false);
  assert.equal(off.temperature, 0.2);

  const max = buildOpenAIRequestBody("Hello", { ...deepseek, reasoningEffort: "max" });
  assert.deepEqual(max.thinking, { type: "enabled" });
  assert.equal(max.reasoning_effort, "max");
});

test("provider-specific request bodies use their native reasoning controls", () => {
  const openai = buildOpenAIRequestBody("Hello", {
    provider: "openai",
    model: "custom-reasoning-model",
    reasoningEffort: "low",
  });
  assert.equal(openai.stream, true);
  assert.equal(openai.reasoning_effort, "low");

  const anthropic = buildAnthropicRequestBody("Hello", {
    provider: "anthropic",
    model: "claude-test",
    reasoningEffort: "medium",
  });
  assert.equal(anthropic.stream, true);
  assert.deepEqual(anthropic.output_config, { effort: "medium" });
  const anthropicOff = buildAnthropicRequestBody("Hello", {
    provider: "anthropic",
    model: "claude-test",
    reasoningEffort: "off",
  });
  assert.deepEqual(anthropicOff.thinking, { type: "disabled" });

  const gemini = buildGeminiRequestBody("Hello", {
    provider: "gemini",
    model: "gemini-3.6-flash",
    reasoningEffort: "low",
  });
  assert.deepEqual(gemini.generationConfig.thinkingConfig, { thinkingLevel: "low" });
  const geminiOff = buildGeminiRequestBody("Hello", {
    provider: "gemini",
    model: "gemini-2.5-flash",
    reasoningEffort: "off",
  });
  assert.deepEqual(geminiOff.generationConfig.thinkingConfig, { thinkingBudget: 0 });
});

test("known DeepSeek capability performs one model lookup without paid effort probes", async () => {
  const calls = [];
  const capability = await discoverReasoningCapability(deepseek, {
    fetchImpl: async (url, init = {}) => {
      calls.push({ url, init });
      return new Response(
        JSON.stringify({
          object: "list",
          data: [{ id: "deepseek-v4-flash", object: "model", owned_by: "deepseek" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    },
  });

  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/models$/);
  assert.equal(calls[0].init.method, undefined);
  assert.deepEqual(capability.levels, ["off", "high", "max"]);
  assert.equal(capability.detectedBy, "model-catalog");
});

test("Gemini model discovery keeps the API key out of the URL", async () => {
  const calls = [];
  const settings = {
    provider: "gemini",
    apiKey: "test-key",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    model: "gemini-2.5-flash",
  };
  await discoverReasoningCapability(settings, {
    fetchImpl: async (url, init = {}) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ name: "models/gemini-2.5-flash" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  });

  assert.equal(calls.length, 1);
  assert.doesNotMatch(calls[0].url, /key=/);
  assert.equal(calls[0].init.headers["x-goog-api-key"], "test-key");
});

test("unknown OpenAI-compatible models are probed once and keep only accepted levels", async () => {
  const calls = [];
  const settings = {
    provider: "openai",
    apiKey: "test-key",
    baseUrl: "https://example.test/v1",
    model: "custom-model",
  };
  const capability = await discoverReasoningCapability(settings, {
    fetchImpl: async (url, init = {}) => {
      calls.push({ url, init });
      if (!init.method) {
        return new Response(
          JSON.stringify({ data: [{ id: "custom-model", object: "model" }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      const body = JSON.parse(init.body);
      const accepted = ["low", "high"].includes(body.reasoning_effort);
      return new Response(accepted ? "{}" : "unsupported", { status: accepted ? 200 : 400 });
    },
  });

  assert.equal(calls.length, 7);
  assert.deepEqual(capability.levels, ["low", "high"]);
  assert.equal(capability.detectedBy, "probe");
});

test("capability discovery is cached per provider, endpoint, and model", async () => {
  const originalChrome = globalThis.chrome;
  const originalFetch = globalThis.fetch;
  const storage = {};
  let fetchCount = 0;
  globalThis.chrome = {
    storage: {
      local: {
        async get(key) {
          return { [key]: storage[key] };
        },
        async set(value) {
          Object.assign(storage, value);
        },
      },
    },
  };
  globalThis.fetch = async () => {
    fetchCount++;
    return new Response(
      JSON.stringify({ data: [{ id: "deepseek-v4-flash", owned_by: "deepseek" }] }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };
  try {
    const first = await ensureReasoningCapability(deepseek);
    const second = await ensureReasoningCapability(deepseek);
    assert.equal(fetchCount, 1);
    assert.deepEqual(second.levels, first.levels);
  } finally {
    globalThis.chrome = originalChrome;
    globalThis.fetch = originalFetch;
  }
});

test("translation forwards AbortSignal to the provider request", async () => {
  const originalFetch = globalThis.fetch;
  const controller = new AbortController();
  let receivedSignal;
  let receivedBody;
  globalThis.fetch = async (_url, init) => {
    receivedSignal = init.signal;
    receivedBody = JSON.parse(init.body);
    return new Response(
      JSON.stringify({ choices: [{ message: { content: "你好" } }] }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };
  try {
    const translated = await translateText("Hello", deepseek, { signal: controller.signal });
    assert.equal(translated, "你好");
    assert.equal(receivedSignal, controller.signal);
    assert.equal(receivedBody.stream, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
