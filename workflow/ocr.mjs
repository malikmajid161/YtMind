/** Local-process English/Urdu OCR. Receives bounded image tiles on stdin.
 * Reuses installed Tesseract assets and terminates its worker after every batch.
 */
import { createWorker } from "tesseract.js";
import { mkdir, copyFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const languagePath = path.join(root, "artifacts/workflow-ocr");
await mkdir(languagePath, { recursive: true });
for (const language of ["eng", "urd"]) {
  await copyFile(path.join(root, `node_modules/@tesseract.js-data/${language}/4.0.0_best_int/${language}.traineddata.gz`), path.join(languagePath, `${language}.traineddata.gz`));
}
let input = "";
for await (const chunk of process.stdin) {
  input += chunk;
  if (input.length > 5_000_000) throw new Error("OCR input exceeds budget");
}
const tiles = JSON.parse(input);
if (!Array.isArray(tiles) || tiles.length > 48) throw new Error("Invalid OCR batch");
const worker = await createWorker("eng+urd", 1, { langPath: languagePath, cachePath: languagePath, gzip: true });
try {
  const rows = [];
  for (const tile of tiles) {
    if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(tile.image) || tile.image.length > 1_000_000) throw new Error("Invalid OCR image");
    const { data } = await worker.recognize(Buffer.from(tile.image.split(",")[1], "base64"));
    if (data.text.trim()) rows.push({ startTime: tile.timestamp, text: data.text.trim().slice(0, 12000), confidence: data.confidence });
  }
  process.stdout.write(JSON.stringify({ rows, samples: tiles.length }));
} finally { await worker.terminate(); }
