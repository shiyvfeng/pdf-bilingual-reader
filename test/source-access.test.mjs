import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { accessTarget } from "../source-access.js";

test("local PDFs use Chrome's file access switch instead of host permission requests", () => {
  assert.deepEqual(accessTarget("file:///Users/stone/Google%20Drive/paper.pdf"), {
    kind: "file",
  });
});

test("web PDFs retain per-origin runtime host access", () => {
  assert.deepEqual(accessTarget("https://example.com:8443/papers/a.pdf"), {
    kind: "host",
    pattern: "https://example.com/*",
  });
});

test("the manifest declares file URL access so Chrome exposes its user toggle", async () => {
  const manifest = JSON.parse(
    await readFile(new URL("../manifest.json", import.meta.url), "utf8")
  );
  assert.ok(manifest.host_permissions.includes("file:///*"));
});
