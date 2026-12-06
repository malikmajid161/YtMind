/** Local-process English/Urdu OCR. Receives bounded image tiles on stdin.
 * Reuses installed Tesseract assets and terminates its worker after every batch.
 */
import { createWorker, PSM } from "tesseract.js";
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
const nameplate = tiles.length > 0 && tiles.every((tile) => tile.nameplate === true);
if (tiles.some((tile) => !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(tile.image) || tile.image.length > 1_000_000))
  throw new Error("Invalid OCR image");

async function readTiles(language) {
  const worker = await createWorker(language, 1, { langPath: languagePath, cachePath: languagePath, gzip: true });
  try {
    if (nameplate) await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_LINE });
    const rows = [];
    for (const tile of tiles) {
      const { data } = await worker.recognize(Buffer.from(tile.image.split(",")[1], "base64"));
      if (data.text.trim()) rows.push({ startTime: tile.timestamp, text: data.text.trim().slice(0, 12000), confidence: data.confidence, language });
    }
    return rows;
  } finally {
    await worker.terminate();
  }
}

const readings = await Promise.all((nameplate ? ["eng", "urd"] : ["eng+urd"]).map(readTiles));
process.stdout.write(JSON.stringify({ rows: readings.flat(), samples: tiles.length }));
