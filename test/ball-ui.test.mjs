import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("floating ball uses the accessible brand icon and restrained interaction states", async () => {
  const [manifestText, source, background] = await Promise.all([
    readFile(new URL("../manifest.json", import.meta.url), "utf8"),
    readFile(new URL("../ball-ui.js", import.meta.url), "utf8"),
    readFile(new URL("../background.js", import.meta.url), "utf8"),
  ]);
  const manifest = JSON.parse(manifestText);
  const publicResources = manifest.web_accessible_resources.flatMap((entry) => entry.resources);

  assert.ok(publicResources.includes("icons/icon48.png"));
  assert.match(source, /chrome\.runtime\.getURL\("icons\/icon48\.png"\)/);
  assert.match(source, /const REST_OPACITY = "0\.58"/);
  assert.match(source, /const INTERACTIVE_OPACITY = "0\.96"/);
  assert.match(source, /const SIZE = 44/);
  assert.match(source, /const REST_OFFSET_X = 21/);
  assert.match(source, /width: "26px"/);
  assert.match(source, /height: "26px"/);
  assert.match(source, /transform: `translateX\(\$\{REST_OFFSET_X\}px\)`/);
  assert.match(source, /const dock = \(\) => setDocked\(REST_OFFSET_X, REST_OPACITY, "0\.78", false\)/);
  assert.match(source, /const slideOut = \(\) => setDocked\(0, INTERACTIVE_OPACITY, "1", true\)/);
  assert.match(source, /hasEdgeBacking \? `\$\{RADIUS\}px 0 0 \$\{RADIUS\}px` : "50%"/);
  assert.match(source, /const EDGE_BACKING_BORDER = "1px solid transparent"/);
  assert.match(source, /hasEdgeBacking \? EDGE_BACKING_BORDER : BORDER/);
  assert.doesNotMatch(source, /PILL_REST_W|PILL_HOVER_W/);
  assert.doesNotMatch(source, /icon\.style\.(?:width|height|transform)\s*=/);
  assert.doesNotMatch(source, /background: "#2563eb"/);
  assert.doesNotMatch(source, /chrome\.storage\.local/);
  assert.match(source, /chrome\.runtime\.sendMessage/);
  assert.match(background, /setAccessLevel\(\{ accessLevel: "TRUSTED_CONTEXTS" \}\)/);
  assert.match(background, /BALL_MESSAGE_GET_STATE/);
});
