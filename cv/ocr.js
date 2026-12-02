import { createWorker } from "tesseract.js";
import { simd } from "wasm-feature-detect";
import { assessOCR } from "./ocr-quality.js";
import { prepareOCRImage } from "./vision-image.js";
const coreFile = simd().then((supported) =>
  supported ? "ocr/tesseract-core-simd-lstm.js" : "ocr/tesseract-core-lstm.js",
);
const workers = [];
const asset = (path) =>
  globalThis.chrome?.runtime?.getURL
    ? chrome.runtime.getURL(path)
    : new URL(path, location.href).href;
export async function recognize(
  image,
  slot = 0,
  language = "eng",
  options = {},
) {
  if (!["eng", "urd", "eng+urd"].includes(language))
    throw new Error("Unsupported OCR language.");
  const decoded = new Image();
  decoded.src = image;
  await decoded.decode();
  if (decoded.naturalWidth < 3 || decoded.naturalHeight < 3)
    return { text: "", confidence: 0, reason: "image-too-small" };
  const corePath = asset(await coreFile);
  if (workers[slot]?.language !== language) {
    if (workers[slot]) await (await workers[slot].promise).terminate();
    const entry = { language, promise: null };
    entry.promise = createWorker(language, 1, {
      workerPath: asset("ocr/worker.min.js"),
      corePath,
      langPath: asset("ocr/"),
      workerBlobURL: false,
      gzip: true,
    }).catch((e) => {
      if (workers[slot] === entry) workers[slot] = null;
      throw e;
    });
    workers[slot] = entry;
  }
  const worker = await workers[slot].promise;
  const { data } = await worker.recognize(
    image,
    {},
    { text: true, blocks: true },
  );
  const original = assessOCR(data);
  if (options.preprocessing === false)
    return { ...original, preprocessing: { method: "original", attempts: 1 } };
  if (original.text && original.confidence >= 75)
    return { ...original, preprocessing: { method: "original", attempts: 1 } };
  const prepared = prepareOCRImage(decoded);
  if (!prepared)
    return { ...original, preprocessing: { method: "original", attempts: 1 } };
  try {
    const result = await worker.recognize(
      prepared.image,
      {},
      { text: true, blocks: true },
    );
    const candidate = assessOCR(result.data);
    const useCandidate =
      !!candidate.text &&
      (!original.text || candidate.confidence >= original.confidence + 3);
    return {
      ...(useCandidate ? candidate : original),
      preprocessing: {
        method: useCandidate ? prepared.method : "original",
        attempts: 2,
        originalConfidence: original.confidence,
        candidateConfidence: candidate.confidence,
      },
    };
  } catch {
    // A preprocessing retry must not discard the original OCR result.
    return {
      ...original,
      preprocessing: { method: "original", attempts: 2, retryFailed: true },
    };
  }
}
