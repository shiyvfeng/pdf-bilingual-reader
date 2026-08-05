import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULTS,
  PROVIDER_DEFAULTS,
  resolveBaseUrl,
  resolveModel,
} from "../config.js";
import { buildSystemPrompt, translateText } from "../translate.js";

test("models are always user supplied instead of falling back per provider", () => {
  assert.equal(DEFAULTS.model, "");
  for (const provider of Object.values(PROVIDER_DEFAULTS)) {
    assert.equal(Object.hasOwn(provider, "model"), false);
  }
  assert.equal(resolveModel({ provider: "openai", model: "" }), "");
  assert.equal(
    resolveModel({ provider: "anthropic", model: "  custom-model  " }),
    "custom-model"
  );
});

test("provider base URL defaults remain available", () => {
  assert.equal(
    resolveBaseUrl({ provider: "openai", baseUrl: "" }),
    "https://api.openai.com/v1"
  );
});

test("translation rejects a missing model before making a request", async () => {
  await assert.rejects(
    translateText("Hello", { provider: "openai", apiKey: "test-key", model: "" }),
    /NO_MODEL/
  );
});

test("strict completeness retry explicitly forbids another marker-only response", () => {
  const settings = { targetLang: "中文", sourceLang: "auto" };
  const normal = buildSystemPrompt(settings);
  const strict = buildSystemPrompt(settings, { strictCompleteness: true });

  assert.match(normal, /response consisting only of figure placeholders is invalid/);
  assert.doesNotMatch(normal, /previous result for this same page was rejected/);
  assert.match(strict, /previous result for this same page was rejected/);
  assert.match(strict, /translate the entire supplied page from beginning to end/);
});
