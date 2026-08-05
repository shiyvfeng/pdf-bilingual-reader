// Conservative client-side guard against accepting an empty or severely
// truncated model response as a successful page translation.
//
// Character counts are a poor cross-language signal (English words often
// become far fewer Chinese characters), so compare lexical units instead:
// each CJK character or non-CJK word/number counts as one unit. Figure markers
// are deliberately ignored because a marker-only response is the failure this
// guard is meant to catch.

const FIGURE_MARKER_RE = /\{\{\s*FIGURE[_ ]?\d+\s*\}\}/gi;
const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const WORD_RE = /[\p{L}\p{N}]+(?:['’._-][\p{L}\p{N}]+)*/gu;

export function countTranslationUnits(value) {
  const text = String(value ?? "").replace(FIGURE_MARKER_RE, " ");
  const cjk = text.match(CJK_RE)?.length || 0;
  const nonCjkWords = text.replace(CJK_RE, " ").match(WORD_RE)?.length || 0;
  return cjk + nonCjkWords;
}

export function assessTranslationCompleteness(source, translated) {
  const sourceUnits = countTranslationUnits(source);
  const translatedUnits = countTranslationUnits(translated);

  // Figure-only/scanned pages are handled without an API call in viewer.js.
  // Treating an empty source as complete also keeps this helper safe in other
  // callers without turning the guard into a false-positive factory.
  if (sourceUnits === 0) {
    return { complete: true, sourceUnits, translatedUnits, minimumUnits: 0 };
  }

  // Short snippets only need some lexical output. For substantive pages,
  // require a deliberately low 20% floor: loose enough for language-length
  // differences, but high enough to reject marker-only/title-only responses.
  const minimumUnits =
    sourceUnits < 40 ? 1 : Math.max(12, Math.ceil(sourceUnits * 0.2));

  return {
    complete: translatedUnits >= minimumUnits,
    sourceUnits,
    translatedUnits,
    minimumUnits,
  };
}
