// Translation backend. One small function per provider, behind translateText().
// Each call goes directly from the browser to the user's chosen endpoint using
// the user's own key (handoff §F). host_permissions in the manifest let these
// cross-origin fetches bypass CORS for the three known providers.

import { resolveBaseUrl, resolveModel } from "./config.js";

function buildSystemPrompt(settings) {
  const target = settings.targetLang || "中文";
  const src =
    settings.sourceLang && settings.sourceLang !== "auto"
      ? `from ${settings.sourceLang} `
      : "";
  return (
    `You are a professional academic translator. Translate the user's text ${src}into ${target}. ` +
    `The text is extracted from a single page of a scholarly PDF and may contain hard line breaks, ` +
    `hyphenated word splits, or interleaved columns — silently reconstruct natural, correctly ordered paragraphs. ` +
    `Keep ALL mathematical notation and LaTeX ($...$, $$...$$, \\(...\\), \\[...\\]), inline code, ` +
    `citation markers such as [12], URLs, and numbers EXACTLY as in the source; never translate inside math. ` +
    `Preserve document structure using Markdown (headings, lists). ` +
    `Output ONLY the translation as clean Markdown — no preamble, no explanations, no surrounding code fences.`
  );
}

async function callOpenAI(text, settings) {
  const url = `${resolveBaseUrl(settings)}/chat/completions`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${settings.apiKey}`,
    },
    body: JSON.stringify({
      model: resolveModel(settings),
      temperature: 0.2,
      messages: [
        { role: "system", content: buildSystemPrompt(settings) },
        { role: "user", content: text },
      ],
    }),
  });
  if (!res.ok) throw new Error(`OpenAI ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return (data.choices?.[0]?.message?.content || "").trim();
}

async function callAnthropic(text, settings) {
  const url = `${resolveBaseUrl(settings)}/messages`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": settings.apiKey,
      "anthropic-version": "2023-06-01",
      // Required for calling the Anthropic API directly from a browser (handoff §F).
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify({
      model: resolveModel(settings),
      max_tokens: 8192,
      system: buildSystemPrompt(settings),
      messages: [{ role: "user", content: text }],
    }),
  });
  if (!res.ok) throw new Error(`Anthropic ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return (data.content || [])
    .map((b) => b.text || "")
    .join("")
    .trim();
}

async function callGemini(text, settings) {
  const model = resolveModel(settings);
  const url = `${resolveBaseUrl(settings)}/models/${model}:generateContent?key=${encodeURIComponent(
    settings.apiKey
  )}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: buildSystemPrompt(settings) }] },
      contents: [{ role: "user", parts: [{ text }] }],
      generationConfig: { temperature: 0.2 },
    }),
  });
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return (data.candidates?.[0]?.content?.parts || [])
    .map((p) => p.text || "")
    .join("")
    .trim();
}

export async function translateText(text, settings) {
  if (!settings.apiKey) throw new Error("NO_API_KEY");
  switch (settings.provider) {
    case "anthropic":
      return callAnthropic(text, settings);
    case "gemini":
      return callGemini(text, settings);
    case "openai":
    default:
      return callOpenAI(text, settings);
  }
}
