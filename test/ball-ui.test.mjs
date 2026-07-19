import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("floating ball uses the accessible brand icon and restrained interaction states", async () => {
  const [manifestText, source] = await Promise.all([
    readFile(new URL("../manifest.json", import.meta.url), "utf8"),
    readFile(new URL("../ball-ui.js", import.meta.url), "utf8"),
  ]);
  const manifest = JSON.parse(manifestText);
  const publicResources = manifest.web_accessible_resources.flatMap((entry) => entry.resources);

  assert.ok(publicResources.includes("icons/icon48.png"));
  assert.match(source, /chrome\.runtime\.getURL\("icons\/icon48\.png"\)/);
  assert.match(source, /const REST_OPACITY = "0\.58"/);
  assert.match(source, /const INTERACTIVE_OPACITY = "0\.96"/);
  assert.doesNotMatch(source, /background: "#2563eb"/);
});
