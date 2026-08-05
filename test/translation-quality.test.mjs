import assert from "node:assert/strict";
import test from "node:test";

import {
  assessTranslationCompleteness,
  countTranslationUnits,
} from "../translation-quality.js";

test("figure placeholders do not count as translated prose", () => {
  assert.equal(countTranslationUnits("{{FIGURE_1}}\n{{ FIGURE 2 }}"), 0);
});

test("rejects a marker-only response for a substantive PDF page", () => {
  const source =
    `${"MerchantBench evaluates autonomous payment agents across realistic merchant tasks. ".repeat(35)}` +
    "\n{{FIGURE_1}}\n" +
    `${"The introduction explains the benchmark design and experimental findings. ".repeat(20)}`;
  const quality = assessTranslationCompleteness(source, "{{FIGURE_1}}");

  assert.equal(quality.complete, false);
  assert.equal(quality.translatedUnits, 0);
  assert.ok(quality.minimumUnits >= 90);
});

test("rejects a title-only response for a long page", () => {
  const source = "A complete academic paragraph with several concrete findings. ".repeat(100);
  const quality = assessTranslationCompleteness(source, "# 论文标题\n\n{{FIGURE_1}}");

  assert.equal(quality.complete, false);
});

test("accepts a reasonably shorter cross-language translation", () => {
  const source =
    "The benchmark measures planning, tool use, verification, recovery, and transaction safety. ".repeat(45);
  const translated =
    "该基准评估规划、工具使用、验证、恢复与交易安全，并报告每项任务的实验结果。".repeat(24);
  const quality = assessTranslationCompleteness(source, translated);

  assert.equal(quality.complete, true);
  assert.ok(quality.translatedUnits >= quality.minimumUnits);
});

test("does not block genuine figure-only pages or short translated snippets", () => {
  assert.equal(assessTranslationCompleteness("{{FIGURE_1}}", "{{FIGURE_1}}").complete, true);
  assert.equal(assessTranslationCompleteness("Abstract", "摘要").complete, true);
});
