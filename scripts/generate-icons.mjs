// Exports every Chrome extension icon size from the image-generated brand
// master. Keeping one master makes the silhouette and color treatment identical
// across the toolbar and extension-management surfaces. Run: npm run icons
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createCanvas, loadImage } from "@napi-rs/canvas";

const source = new URL("../icons/icon-master.png", import.meta.url);
const outputDir = new URL("../icons/", import.meta.url);
const sizes = [16, 32, 48, 128];

const master = await loadImage(fileURLToPath(source));
if (master.width !== master.height) {
  throw new Error(`Icon master must be square, got ${master.width}x${master.height}`);
}

await mkdir(outputDir, { recursive: true });

for (const size of sizes) {
  const canvas = createCanvas(size, size);
  const context = canvas.getContext("2d");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.clearRect(0, 0, size, size);
  context.drawImage(master, 0, 0, size, size);

  const output = new URL(`icon${size}.png`, outputDir);
  await writeFile(output, await canvas.encode("png"));
}

console.log(`icons written from icon-master.png: ${sizes.join(", ")}`);
