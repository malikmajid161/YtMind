import { chromium, expect } from "@playwright/test";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { previewServer } from "../shared/tooling/preview.mjs";
import { fixtureFrame } from "./vision-fixtures.js";
import { analyzeVisualFrame, createVisualTracker } from "../cv/vision.js";

const tracker = createVisualTracker("benchmark");
const sequence = [
  { kind: "slide", time: 0, key: true, cut: true },
  { kind: "slide", time: 5, key: false, cut: false },
  { kind: "slide", edit: true, time: 10, key: true, cut: false },
  { kind: "code", time: 15, key: true, cut: true },
  { kind: "code", time: 20, key: false, cut: false },
  { kind: "code", edit: true, time: 25, key: true, cut: false },
  { kind: "diagram", time: 30, key: true, cut: true },
  { kind: "diagram", time: 35, key: false, cut: false },
];
const results = sequence.map((expected) => {
  const frame = fixtureFrame(expected.kind, expected.edit);
  const start = performance.now();
  const decision = tracker.sample(
    analyzeVisualFrame(frame.pixels, frame.width, frame.height),
    expected.time,
  );
  if (decision.selected) decision.commit();
  return {
    ...expected,
    selected: decision.selected,
    boundary: decision.visual.sceneBoundary,
    label: decision.visual.label,
    latencyMs: performance.now() - start,
  };
});
for (const result of results) {
  assert.equal(result.selected, result.key, `Keyframe at ${result.time}`);
  assert.equal(result.boundary, result.cut, `Boundary at ${result.time}`);
}
const server = await previewServer(0);
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    ...(process.env.TEST_BROWSER_EXE
      ? { executablePath: process.env.TEST_BROWSER_EXE }
      : {}),
  });
  const page = await browser.newPage({
    viewport: { width: 1100, height: 950 },
  });
  const errors = [],
    network = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (
      /^https?:/.test(request.url()) &&
      !request.url().startsWith(origin + "/")
    )
      network.push(request.url());
  });
  await page.goto(origin + "/panel.html?studio");
  await expect(page.locator("#settings-dialog")).toBeVisible();
  await page.evaluate(() => document.querySelector("#settings-dialog").close());
  const image = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 960;
    canvas.height = 540;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#181818";
    ctx.fillRect(0, 0, 960, 540);
    ctx.fillStyle = "white";
    ctx.font = "26px Consolas";
    const lines = [
      "function sum(a, b) {",
      "  const total = a + b;",
      "  return total;",
      "}",
      "const answer = sum(20, 22);",
      "console.log(answer);",
      "// Local vision test fixture",
    ];
    lines.forEach((line, i) => ctx.fillText(line, 45, 65 + i * 52));
    const { analyzeImage, prepareOCRImage } = await import("/vision-image.js");
    const { analyzeVisualFrame } = await import("/vision.js");
    const source = canvas.toDataURL("image/png");
    const analysis = await analyzeImage(source);
    const decoded = new Image();
    decoded.src = source;
    await decoded.decode();
    const prepared = prepareOCRImage(decoded);
    const sharp = analyzeVisualFrame(
      ctx.getImageData(0, 0, 960, 540).data,
      960,
      540,
    ).quality.sharpness;
    const blur = document.createElement("canvas");
    blur.width = 960;
    blur.height = 540;
    const bc = blur.getContext("2d");
    bc.filter = "blur(3px)";
    bc.drawImage(canvas, 0, 0);
    const soft = analyzeVisualFrame(
      bc.getImageData(0, 0, 960, 540).data,
      960,
      540,
    ).quality.sharpness;
    return {
      source,
      regions: analysis.regions.length,
      prepared: prepared.method,
      sharp,
      soft,
    };
  });
  assert.ok(image.regions > 0);
  assert.ok(
    image.soft < image.sharp,
    "Blur should reduce the measured Laplacian sharpness",
  );
  assert.match(image.prepared, /inversion/);
  await page
    .locator("#source-url")
    .fill("https://www.youtube.com/watch?v=abcdefghijk");
  await page
    .locator("#source-title")
    .fill("Computer vision pipeline demonstration");
  await page.locator("#link-auto-ingest").uncheck();
  await page.locator("#source-form button[type=submit]").click();
  await page.locator('[data-tab="vera"]').click();
  const buffer = Buffer.from(image.source.split(",")[1], "base64");
  await page.locator("#frame-files").setInputFiles([
    { name: "code-frame.png", mimeType: "image/png", buffer },
    { name: "same-text-another-keyframe.png", mimeType: "image/png", buffer },
  ]);
  await expect(page.locator(".frame")).toHaveCount(2, { timeout: 45000 });
  await expect(page.locator(".frame-meta").first()).toContainText("OCR", {
    timeout: 60000,
  });
  await expect(page.locator(".frame-meta").last()).toContainText("OCR", {
    timeout: 60000,
  });
  await expect(page.locator(".cv-overview")).toContainText("selected frames");
  const downloaded = page.waitForEvent("download");
  await page.locator("[data-export-vision]").click();
  const reportDownload = await downloaded;
  const exported = JSON.parse(
    await readFile(await reportDownload.path(), "utf8"),
  );
  assert.equal(exported.frames.length, 2);
  assert.ok(
    exported.frames.every((frame) => frame.visual.method === "classical-cv"),
  );
  assert.ok(exported.frames.every((frame) => !frame.image));
  assert.ok((await page.locator(".cv-region").count()) > 0);
  await page.locator(".cv-details summary").first().click();
  await expect(page.locator(".cv-details").first()).toContainText(
    "not a calibrated probability",
  );
  await mkdir("artifacts", { recursive: true });
  await page.screenshot({
    path: "artifacts/vision-pipeline.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 360, height: 900 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(network, []);
  const report = {
    date: new Date().toISOString(),
    scope:
      "Eight deterministic synthetic sampled frames plus authored code canvas; not a real-video benchmark or trained-classifier evaluation",
    results,
    meanAnalysisMs:
      results.reduce((n, r) => n + r.latencyMs, 0) / results.length,
    realLocalOCR: true,
    blurMeasurement: { sharp: image.sharp, blurred: image.soft },
    externalRequests: network.length,
  };
  await mkdir("docs/research/results", { recursive: true });
  await writeFile(
    "docs/research/results/vision-controlled.json",
    JSON.stringify(report, null, 2),
  );
  console.log(
    JSON.stringify({
      samples: results.length,
      keyframes: results.filter((r) => r.selected).length,
      boundaries: results.filter((r) => r.boundary).length,
      meanAnalysisMs: report.meanAnalysisMs,
      ui: "passed",
      externalRequests: network.length,
    }),
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
