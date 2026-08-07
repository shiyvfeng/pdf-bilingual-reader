import assert from "node:assert/strict";
import test from "node:test";

import { translateText } from "../translate.js";

function chunkedSse(text) {
  const bytes = new TextEncoder().encode(text);
  const firstMultibyte = bytes.findIndex((byte) => byte >= 0x80);
  const cuts = [5, 17, firstMultibyte + 1, firstMultibyte + 2, Math.floor(bytes.length / 2)]
    .filter((cut) => cut > 0 && cut < bytes.length)
    .sort((a, b) => a - b)
    .filter((cut, index, all) => index === 0 || cut !== all[index - 1]);
  const chunks = [];
  let start = 0;
  for (const end of cuts) {
    chunks.push(bytes.slice(start, end));
    start = end;
  }
  chunks.push(bytes.slice(start));

  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8" } }
  );
}

async function withFetch(mockFetch, run) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("OpenAI-compatible SSE streams visible text across arbitrary byte boundaries", async () => {
  let request;
  const progress = [];
  const settings = {
    provider: "openai",
    apiKey: "test-key",
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-v4-flash",
    reasoningEffort: "off",
    targetLang: "中文",
    sourceLang: "auto",
  };

  const result = await withFetch(
    async (url, init) => {
      request = { url, init };
      return chunkedSse(
        'data: {"choices":[{"delta":{"content":"你"}}]}\r\n\r\n' +
          'data: {"choices":[{"delta":{"content":"好"}}]}\n\n' +
          "data: [DONE]\n\n"
      );
    },
    () => translateText("Hello", settings, { onProgress: (text) => progress.push(text) })
  );

  assert.equal(result, "你好");
  assert.deepEqual(progress, ["你", "你好"]);
  assert.match(request.url, /\/chat\/completions$/);
  assert.equal(request.init.headers.Accept, "text/event-stream");
  const body = JSON.parse(request.init.body);
  assert.equal(body.stream, true);
  assert.deepEqual(body.thinking, { type: "disabled" });
});

test("Anthropic text_delta events stream without exposing thinking blocks", async () => {
  let request;
  const progress = [];
  const settings = {
    provider: "anthropic",
    apiKey: "test-key",
    baseUrl: "https://api.anthropic.com/v1",
    model: "claude-test",
    reasoningEffort: "off",
    targetLang: "中文",
    sourceLang: "auto",
  };

  const result = await withFetch(
    async (url, init) => {
      request = { url, init };
      return chunkedSse(
        'event: content_block_start\ndata: {"type":"content_block_start","content_block":{"type":"text","text":""}}\n\n' +
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"hidden"}}\n\n' +
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"早"}}\n\n' +
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"上"}}\n\n' +
          'event: message_stop\ndata: {"type":"message_stop"}\n\n'
      );
    },
    () => translateText("Morning", settings, { onProgress: (text) => progress.push(text) })
  );

  assert.equal(result, "早上");
  assert.deepEqual(progress, ["早", "早上"]);
  assert.match(request.url, /\/messages$/);
  assert.equal(JSON.parse(request.init.body).stream, true);
});

test("Gemini streamGenerateContent appends SSE candidate text", async () => {
  let request;
  const progress = [];
  const settings = {
    provider: "gemini",
    apiKey: "test-key",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    model: "gemini-2.5-flash",
    reasoningEffort: "off",
    targetLang: "中文",
    sourceLang: "auto",
  };

  const result = await withFetch(
    async (url, init) => {
      request = { url, init };
      return chunkedSse(
        'data: {"candidates":[{"content":{"parts":[{"text":"晚"}]}}]}\n\n' +
          'data: {"candidates":[{"content":{"parts":[{"text":"安"}]}}]}\n\n'
      );
    },
    () => translateText("Good night", settings, { onProgress: (text) => progress.push(text) })
  );

  assert.equal(result, "晚安");
  assert.deepEqual(progress, ["晚", "晚安"]);
  assert.match(request.url, /:streamGenerateContent\?alt=sse$/);
  assert.doesNotMatch(request.url, /key=/);
  assert.equal(request.init.headers["x-goog-api-key"], "test-key");
  assert.deepEqual(JSON.parse(request.init.body).generationConfig.thinkingConfig, {
    thinkingBudget: 0,
  });
});

test("provider stream errors fail the translation instead of returning partial text", async () => {
  const settings = {
    provider: "openai",
    apiKey: "test-key",
    baseUrl: "https://example.test/v1",
    model: "custom-model",
    reasoningEffort: "off",
  };

  await withFetch(
    async () =>
      chunkedSse(
        'data: {"choices":[{"delta":{"content":"半截"}}]}\n\n' +
          'data: {"error":{"message":"quota exceeded"}}\n\n'
      ),
    async () => {
      await assert.rejects(translateText("Hello", settings), /quota exceeded/);
    }
  );
});
