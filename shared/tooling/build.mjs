import { build } from "esbuild";
import {
  access,
  cp,
  mkdir,
  rm,
  readdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import { wrapBrowserCore } from "./ocr-loader.mjs";
import path from "node:path";
const extended = process.argv.includes("--extended");
const define = { EXTENDED_BUILD: JSON.stringify(extended) };
await rm("dist", { recursive: true, force: true });
await mkdir("dist", { recursive: true });
for (const folder of ["extension", "ui"]) {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (
      ["icons", "licenses", "manifest.json"].includes(entry.name) ||
      /\.(html|css|md)$/.test(entry.name)
    ) {
      if (!extended && entry.name === "counterexample-sandbox.html") continue;
      await cp(path.join(folder, entry.name), path.join("dist", entry.name), {
        recursive: true,
      });
    }
  }
}
if (!extended) {
  const manifest = JSON.parse(await readFile("dist/manifest.json", "utf8"));
  delete manifest.sandbox;
  delete manifest.content_security_policy.sandbox;
  await writeFile("dist/manifest.json", JSON.stringify(manifest, null, 2));
}
if (extended) {
  await mkdir("dist/ocr", { recursive: true });
  await mkdir("dist/runner", { recursive: true });
  for (const file of [
    "pyodide.js",
    "pyodide.asm.js",
    "pyodide.asm.wasm",
    "python_stdlib.zip",
    "pyodide-lock.json",
    "package.json",
  ]) {
    await cp(`node_modules/pyodide/${file}`, `dist/runner/${file}`);
  }
  await build({
    entryPoints: [
      "agents/counterexample-worker.js",
      "agents/counterexample-sandbox.js",
    ],
    outdir: "dist",
    bundle: true,
    format: "iife",
    target: "chrome116",
  });
}
await build({
  define,
  entryNames: "[name]",
  entryPoints: [
    "extension/background.js",
    "ui/panel.js",
    "ui/video-workspace.js",
    ...(extended ? ["cv/ocr.js"] : []),
    "extension/offscreen.js",
    "ui/print.js",
    "cv/vision.js",
    "cv/vision-image.js",
    ...(extended
      ? [
          "agents/counterexample-runner.js",
          "agents/counterexample-engine.js",
          "agents/counterexample-mutations.js",
        ]
      : []),
  ],
  outdir: "dist",
  bundle: true,
  format: "esm",
  target: "chrome116",
  minify: true,
});
await build({
  entryPoints: ["extension/content.js", "extension/web-content.js"],
  outdir: "dist",
  bundle: true,
  format: "iife",
  target: "chrome116",
  minify: true,
});
if (extended) {
  await cp(
    "node_modules/tesseract.js/dist/worker.min.js",
    "dist/ocr/worker.min.js",
  );
  for (const file of await readdir("node_modules/tesseract.js-core")) {
    if (/^tesseract-core(?:-simd)?(?:-lstm)?\.(?:js|wasm)$/.test(file))
      if (file.endsWith(".js"))
        await writeFile(
          path.join("dist/ocr", file),
          wrapBrowserCore(
            await readFile(
              path.join("node_modules/tesseract.js-core", file),
              "utf8",
            ),
          ),
        );
      else
        await cp(
          path.join("node_modules/tesseract.js-core", file),
          path.join("dist/ocr", file),
        );
  }
  await cp(
    "node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz",
    "dist/ocr/eng.traineddata.gz",
  );

  await cp(
    "node_modules/@tesseract.js-data/urd/4.0.0_best_int/urd.traineddata.gz",
    "dist/ocr/urd.traineddata.gz",
  );
}
const manifest = JSON.parse(await readFile("dist/manifest.json", "utf8"));
const pages = [
  manifest.side_panel.default_path.split("?")[0],
  "offscreen.html",
  "print.html",
  "video-workspace.html",
  ...(manifest.sandbox?.pages ?? []),
];
const files = [
  manifest.background.service_worker,
  ...manifest.content_scripts.flatMap(({ js }) => js),
];
for (const page of pages) {
  const html = await readFile(path.join("dist", page), "utf8");
  for (const match of html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g))
    files.push(match[1]);
}
await Promise.all(files.map((file) => access(path.join("dist", file))));

async function bytes(folder) {
  let total = 0;
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const file = path.join(folder, entry.name);
    total += entry.isDirectory()
      ? await bytes(file)
      : (await readFile(file)).length;
  }
  return total;
}
const size = await bytes("dist");
if (!extended && size >= 5_000_000)
  throw new Error(`Unpacked size budget exceeded: ${size} bytes`);
console.log(
  `Built ${extended ? "extended" : "standard"} unpacked extension in dist/ (${size} bytes).`,
);
