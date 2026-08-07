import { createHash } from "node:crypto";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = fileURLToPath(new URL("../", import.meta.url));
const manifest = JSON.parse(await readFile(resolve(root, "manifest.json"), "utf8"));
const packageJson = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
const packageLock = JSON.parse(await readFile(resolve(root, "package-lock.json"), "utf8"));

if (manifest.manifest_version !== 3) throw new Error("manifest.json must use Manifest V3");
if (Array.from(manifest.description || "").length > 132) {
  throw new Error("manifest description exceeds the Chrome Web Store 132-character limit");
}
const versions = [manifest.version, packageJson.version, packageLock.packages?.[""]?.version];
if (!versions.every((version) => version === versions[0])) {
  throw new Error(`version mismatch: ${versions.join(" / ")}`);
}

const runtimeEntries = [
  "manifest.json",
  "LICENSE",
  "PRIVACY.md",
  "background.js",
  "ball-ui.js",
  "config.js",
  "figures.js",
  "markdown.js",
  "options.css",
  "options.html",
  "options.js",
  "pdfball.js",
  "popup.css",
  "popup.html",
  "popup.js",
  "reading-order.js",
  "reasoning.js",
  "source-access.js",
  "translate.js",
  "translation-quality.js",
  "viewer.css",
  "viewer.html",
  "viewer.js",
  "icons/icon16.png",
  "icons/icon32.png",
  "icons/icon48.png",
  "icons/icon128.png",
  "lib",
];

const manifestPaths = [
  manifest.background?.service_worker,
  manifest.action?.default_popup,
  manifest.options_page,
  ...Object.values(manifest.action?.default_icon || {}),
  ...Object.values(manifest.icons || {}),
  ...(manifest.content_scripts || []).flatMap((entry) => entry.js || []),
  ...(manifest.web_accessible_resources || []).flatMap((entry) => entry.resources || []),
].filter(Boolean);

for (const relativePath of new Set([...runtimeEntries, ...manifestPaths])) {
  if (relativePath.includes("*")) continue;
  await access(resolve(root, relativePath));
}

const outputDir = resolve(root, "release/chrome-web-store");
const output = resolve(outputDir, `pdf-sui-shou-yi-${manifest.version}.zip`);
const checksumOutput = `${output}.sha256`;
await mkdir(outputDir, { recursive: true });
await rm(output, { force: true });
await rm(checksumOutput, { force: true });

const zipped = spawnSync("zip", ["-X", "-q", "-r", output, ...runtimeEntries], {
  cwd: root,
  encoding: "utf8",
});
if (zipped.status !== 0) {
  throw new Error(`zip failed: ${zipped.stderr || zipped.stdout || `exit ${zipped.status}`}`);
}

const inspected = spawnSync("unzip", ["-Z1", output], { encoding: "utf8" });
if (inspected.status !== 0) throw new Error(`cannot inspect package: ${inspected.stderr}`);
const entries = inspected.stdout.split(/\r?\n/).filter(Boolean);
if (!entries.includes("manifest.json")) throw new Error("manifest.json is not at ZIP root");
const forbidden = entries.filter(
  (entry) =>
    entry.startsWith("../") ||
    entry.includes("/.DS_Store") ||
    entry === ".DS_Store" ||
    entry.startsWith("node_modules/") ||
    entry.startsWith("test/") ||
    entry.startsWith("docs/") ||
    entry.startsWith("release/") ||
    entry === "package.json" ||
    entry === "package-lock.json"
);
if (forbidden.length) throw new Error(`forbidden package entries: ${forbidden.join(", ")}`);

const archive = await readFile(output);
const sha256 = createHash("sha256").update(archive).digest("hex");
await writeFile(checksumOutput, `${sha256}  ${basename(output)}\n`);

console.log(`Created ${output}`);
console.log(`Files: ${entries.filter((entry) => !entry.endsWith("/")).length}`);
console.log(`Bytes: ${archive.byteLength}`);
console.log(`SHA-256: ${sha256}`);
