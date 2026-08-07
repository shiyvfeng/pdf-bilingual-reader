import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvas, loadImage } from "@napi-rs/canvas";

const root = fileURLToPath(new URL("../", import.meta.url));
const sourceDir = resolve(root, "docs/images/product-preview");
const outputDir = resolve(root, "release/chrome-web-store/assets");
const screenshotDir = resolve(outputDir, "screenshots");
await mkdir(screenshotDir, { recursive: true });

const screenshots = [
  ["v2-01-immersive-streaming.png", "01-immersive-streaming-1280x800.png", 50],
  ["v2-03-mainstream-api-reasoning.png", "02-api-reasoning-1280x800.png", 70],
  ["v2-04-no-upload-takeover.png", "03-no-upload-takeover-1280x800.png", 60],
];

for (const [inputName, outputName, cropX] of screenshots) {
  const image = await loadImage(resolve(sourceDir, inputName));
  if (image.width !== 1600 || image.height !== 900) {
    throw new Error(`${inputName} must be 1600x900, got ${image.width}x${image.height}`);
  }
  const canvas = createCanvas(1280, 800);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, cropX, 0, 1440, 900, 0, 0, 1280, 800);
  await writeFile(resolve(screenshotDir, outputName), await canvas.encode("png"));
}

function drawBrandBackground(ctx, width, height) {
  const gradient = ctx.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, "#fffaf2");
  gradient.addColorStop(0.52, "#edf5fb");
  gradient.addColorStop(1, "#b8d8ea");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = "rgba(255,255,255,0.48)";
  ctx.beginPath();
  ctx.arc(width * 0.08, height * 0.18, height * 0.72, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "rgba(78,158,184,0.16)";
  ctx.beginPath();
  ctx.arc(width * 0.92, height * 0.78, height * 0.88, 0, Math.PI * 2);
  ctx.fill();
}

async function renderPromo(width, height, filename, iconSize) {
  const icon = await loadImage(resolve(root, "icons/icon128.png"));
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  drawBrandBackground(ctx, width, height);
  const x = (width - iconSize) / 2;
  const y = (height - iconSize) / 2;
  ctx.save();
  ctx.shadowColor = "rgba(48,75,105,0.24)";
  ctx.shadowBlur = Math.max(16, iconSize * 0.12);
  ctx.shadowOffsetY = Math.max(6, iconSize * 0.04);
  ctx.drawImage(icon, x, y, iconSize, iconSize);
  ctx.restore();
  await writeFile(resolve(outputDir, filename), await canvas.encode("png"));
}

await copyFile(resolve(root, "icons/icon128.png"), resolve(outputDir, "icon-128.png"));
await renderPromo(440, 280, "small-promo-440x280.png", 152);
await renderPromo(1400, 560, "marquee-promo-1400x560.png", 270);

console.log(`Created Chrome Web Store assets in ${outputDir}`);
