// Translation backend. One small function per provider, behind translateText().
// Each call goes directly from the browser to the user's chosen endpoint using
// the user's own key (handoff §F). host_permissions in the manifest let these
// cross-origin fetches bypass CORS for the three known providers.

import { resolveBaseUrl, resolveModel } from "./config.js";
import {
  applyReasoningToAnthropic,
  applyReasoningToGemini,
  applyReasoningToOpenAI,
} from "./reasoning.js";

export function buildSystemPrompt(settings, { strictCompleteness = false } = {}) {
  const target = settings.targetLang || "中文";
  const src =
    settings.sourceLang && settings.sourceLang !== "auto"
      ? `from ${settings.sourceLang} `
      : "";
  const completenessRetry = strictCompleteness
    ? `A previous result for this same page was rejected because it omitted almost all prose. ` +
      `This is a completeness retry: translate the entire supplied page from beginning to end, and verify that substantial ` +
      `prose appears before responding. `
    : "";
  return (
    `You are a professional academic translator. Translate the user's text ${src}into ${target}. ` +
    `The text is extracted from a single page of a scholarly PDF and may contain hard line breaks, ` +
    `hyphenated word splits, or interleaved columns — silently reconstruct natural, correctly ordered paragraphs. ` +
    // Pages are translated one at a time, so a page may begin or end mid-sentence:
    // translate the fragment fully anyway and NEVER leave source-language text in the output.
    `Translate every piece of natural-language prose into ${target}; even if the page starts or ends mid-sentence, ` +
    `render that fragment in ${target} and never leave any source-language text untranslated. ` +
    // Don't let running headers/footers, the standalone page number, or the arXiv/DOI
    // stamp leak into the prose (a recurring failure when they get fed in with the text).
    `Ignore page furniture: running headers/footers, a standalone page number, and arXiv/DOI submission stamps ` +
    `(e.g. "arXiv:1234.56789v1 [cs.CV]") — do not emit them as text. ` +
    `Keep ALL mathematical notation and LaTeX ($...$, $$...$$, \\(...\\), \\[...\\]), inline code, ` +
    `citation markers such as [12], URLs, file paths, and numbers EXACTLY as in the source; never translate inside math or code. ` +
    // Code/JSON listings and literal model tokens must survive verbatim — translating
    // </silence> to </沉默> or a JSON key is wrong; they are literal strings, not prose.
    `Reproduce code blocks, JSON, and structured listings verbatim inside a fenced code block, and do NOT translate ` +
    `their keys or special/literal tokens such as </silence>, </response>, </delegation>, <image>, or <12.0 seconds>. ` +
    // Figure/table placeholders the viewer injected at the spot where a cropped image
    // will be re-inserted. They MUST survive verbatim, each alone on its own line, in
    // the same reading position — the viewer swaps them back to images after translation.
    `If you see placeholder tokens of the exact form {{FIGURE_1}}, {{FIGURE_2}}, … keep each one verbatim on its own ` +
    `line at the same position in the text; never translate, renumber, merge, drop, or add such tokens. ` +
    `Never summarize or omit the surrounding prose; a response consisting only of figure placeholders is invalid. ` +
    // References must stay searchable: transliterating an author name into the target
    // script produces wrong, unsearchable names.
    `For bibliography/reference entries (lines starting with "[n]"), keep author names, paper/venue titles, URLs, and ` +
    `identifiers verbatim in the source language — do not translate or transliterate them. ` +
    `Keep proper nouns (product, model, company, library, and person names) in their original form unless a widely ` +
    `established ${target} name exists, and render any given term consistently within the page. ` +
    completenessRetry +
    `Preserve document structure using Markdown (headings, lists, bold run-in headings). ` +
    `Output ONLY the translation as clean Markdown — no preamble, no explanations, no surrounding code fences.`
  );
}

export function buildOpenAIRequestBody(text, settings, options = {}) {
  return applyReasoningToOpenAI(
    {
      model: resolveModel(settings),
      temperature: 0.2,
      stream: true,
      messages: [
        { role: "system", content: buildSystemPrompt(settings, options) },
        { role: "user", content: text },
      ],
    },
    settings,
    options.reasoningEffort
  );
}

function contentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (typeof part === "string" ? part : part?.text || part?.content || ""))
    .join("");
}

function responseError(label, data) {
  const error = data?.error;
  if (!error) return null;
  const detail = typeof error === "string" ? error : error.message || JSON.stringify(error);
  return new Error(`${label} 流式响应失败：${detail}`);
}

function appendProgress(state, delta, onProgress) {
  const text = contentText(delta);
  if (!text) return;
  state.text += text;
  onProgress?.(state.text, { delta: text });
}

function dispatchSseBlock(block, onEvent) {
  const lines = block.replace(/^\uFEFF/, "").split(/\r?\n/);
  const event = lines.find((line) => line.startsWith("event:"))?.slice(6).trim() || "message";
  const data = lines
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).replace(/^ /, ""))
    .join("\n");
  if (!data) return true;
  if (data.trim() === "[DONE]") return false;

  let parsed;
  try {
    parsed = JSON.parse(data);
  } catch {
    throw new Error("流式响应格式错误：收到无法解析的 SSE 数据");
  }
  onEvent(parsed, event);
  return true;
}

function consumeSseText(text, onEvent) {
  let buffer = text;
  while (buffer) {
    const boundary = /\r?\n\r?\n/.exec(buffer);
    if (!boundary) break;
    const block = buffer.slice(0, boundary.index);
    buffer = buffer.slice(boundary.index + boundary[0].length);
    if (!dispatchSseBlock(block, onEvent)) return;
  }
  if (buffer.trim()) dispatchSseBlock(buffer, onEvent);
}

async function consumeSse(response, onEvent) {
  if (!response.body?.getReader) {
    consumeSseText(await response.text(), onEvent);
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done });

    let boundary;
    while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
      const block = buffer.slice(0, boundary.index);
      buffer = buffer.slice(boundary.index + boundary[0].length);
      if (!dispatchSseBlock(block, onEvent)) {
        await reader.cancel();
        return;
      }
    }
    if (done) break;
  }
  if (buffer.trim()) dispatchSseBlock(buffer, onEvent);
}

async function readProviderResponse(
  response,
  { label, onProgress, textFromJson, textFromEvent }
) {
  if (!response.ok) throw new Error(`${label} ${response.status}: ${await response.text()}`);

  const state = { text: "" };
  const acceptData = (data, event = "message") => {
    const error = responseError(label, data);
    if (error) throw error;
    appendProgress(state, textFromEvent(data, event), onProgress);
  };
  const contentType = response.headers.get("Content-Type") || "";

  if (/text\/event-stream/i.test(contentType)) {
    await consumeSse(response, acceptData);
  } else {
    // A few OpenAI-compatible proxies ignore `stream: true` and still return a
    // normal JSON response. Keep them working; malformed/mislabeled SSE falls
    // back to complete parsing, though it cannot provide progressive updates.
    const raw = await response.text();
    try {
      const data = JSON.parse(raw);
      const error = responseError(label, data);
      if (error) throw error;
      appendProgress(state, textFromJson(data), onProgress);
    } catch (error) {
      if (!/(?:^|\r?\n)(?:data|event):/.test(raw)) throw error;
      consumeSseText(raw, acceptData);
    }
  }

  return state.text.trim();
}

async function callOpenAI(text, settings, options) {
  const url = `${resolveBaseUrl(settings)}/chat/completions`;
  const res = await fetch(url, {
    method: "POST",
    signal: options.signal,
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      Authorization: `Bearer ${settings.apiKey}`,
    },
    body: JSON.stringify(buildOpenAIRequestBody(text, settings, options)),
  });
  return readProviderResponse(res, {
    label: "OpenAI",
    onProgress: options.onProgress,
    textFromJson: (data) => data.choices?.[0]?.message?.content || "",
    textFromEvent: (data) => data.choices?.[0]?.delta?.content || "",
  });
}

export function buildAnthropicRequestBody(text, settings, options = {}) {
  return applyReasoningToAnthropic(
    {
      model: resolveModel(settings),
      max_tokens: 8192,
      stream: true,
      system: buildSystemPrompt(settings, options),
      messages: [{ role: "user", content: text }],
    },
    settings,
    options.reasoningEffort
  );
}

async function callAnthropic(text, settings, options) {
  const url = `${resolveBaseUrl(settings)}/messages`;
  const res = await fetch(url, {
    method: "POST",
    signal: options.signal,
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "x-api-key": settings.apiKey,
      "anthropic-version": "2023-06-01",
      // Required for calling the Anthropic API directly from a browser (handoff §F).
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify(buildAnthropicRequestBody(text, settings, options)),
  });
  return readProviderResponse(res, {
    label: "Anthropic",
    onProgress: options.onProgress,
    textFromJson: (data) => (data.content || []).map((block) => block.text || "").join(""),
    textFromEvent: (data) => {
      if (data.type === "content_block_start") return data.content_block?.text || "";
      if (data.type === "content_block_delta" && data.delta?.type === "text_delta") {
        return data.delta.text || "";
      }
      return "";
    },
  });
}

export function buildGeminiRequestBody(text, settings, options = {}) {
  return applyReasoningToGemini(
    {
      systemInstruction: { parts: [{ text: buildSystemPrompt(settings, options) }] },
      contents: [{ role: "user", parts: [{ text }] }],
      generationConfig: { temperature: 0.2 },
    },
    settings,
    options.reasoningEffort
  );
}

async function callGemini(text, settings, options) {
  const model = resolveModel(settings);
  const url = `${resolveBaseUrl(settings)}/models/${model}:streamGenerateContent?alt=sse`;
  const res = await fetch(url, {
    method: "POST",
    signal: options.signal,
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "x-goog-api-key": settings.apiKey,
    },
    body: JSON.stringify(buildGeminiRequestBody(text, settings, options)),
  });
  const geminiText = (data) =>
    (data.candidates?.[0]?.content?.parts || []).map((part) => part.text || "").join("");
  return readProviderResponse(res, {
    label: "Gemini",
    onProgress: options.onProgress,
    textFromJson: geminiText,
    textFromEvent: geminiText,
  });
}

export async function translateText(text, settings, options = {}) {
  if (!settings.apiKey) throw new Error("NO_API_KEY");
  if (!resolveModel(settings)) throw new Error("NO_MODEL");
  switch (settings.provider) {
    case "anthropic":
      return callAnthropic(text, settings, options);
    case "gemini":
      return callGemini(text, settings, options);
    case "openai":
    default:
      return callOpenAI(text, settings, options);
  }
}
