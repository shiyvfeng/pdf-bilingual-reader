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
      messages: [
        { role: "system", content: buildSystemPrompt(settings, options) },
        { role: "user", content: text },
      ],
    },
    settings,
    options.reasoningEffort
  );
}

async function callOpenAI(text, settings, options) {
  const url = `${resolveBaseUrl(settings)}/chat/completions`;
  const res = await fetch(url, {
    method: "POST",
    signal: options.signal,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${settings.apiKey}`,
    },
    body: JSON.stringify(buildOpenAIRequestBody(text, settings, options)),
  });
  if (!res.ok) throw new Error(`OpenAI ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return (data.choices?.[0]?.message?.content || "").trim();
}

export function buildAnthropicRequestBody(text, settings, options = {}) {
  return applyReasoningToAnthropic(
    {
      model: resolveModel(settings),
      max_tokens: 8192,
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
      "x-api-key": settings.apiKey,
      "anthropic-version": "2023-06-01",
      // Required for calling the Anthropic API directly from a browser (handoff §F).
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify(buildAnthropicRequestBody(text, settings, options)),
  });
  if (!res.ok) throw new Error(`Anthropic ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return (data.content || [])
    .map((b) => b.text || "")
    .join("")
    .trim();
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
  const url = `${resolveBaseUrl(settings)}/models/${model}:generateContent?key=${encodeURIComponent(
    settings.apiKey
  )}`;
  const res = await fetch(url, {
    method: "POST",
    signal: options.signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(buildGeminiRequestBody(text, settings, options)),
  });
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return (data.candidates?.[0]?.content?.parts || [])
    .map((p) => p.text || "")
    .join("")
    .trim();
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
