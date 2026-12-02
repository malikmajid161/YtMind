import { analyzeVisualFrame } from "./vision.js";

export async function analyzeImage(image) {
  const decoded = new Image();
  decoded.src = image;
  await decoded.decode();
  const ratio = 320 / Math.max(decoded.naturalWidth, decoded.naturalHeight);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(8, Math.round(decoded.naturalWidth * ratio));
  canvas.height = Math.max(8, Math.round(decoded.naturalHeight * ratio));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(decoded, 0, 0, canvas.width, canvas.height);
  return analyzeVisualFrame(
    context.getImageData(0, 0, canvas.width, canvas.height).data,
    canvas.width,
    canvas.height,
  );
}

export function prepareOCRImage(decoded) {
  const canvas = document.createElement("canvas");
  const area = decoded.naturalWidth * decoded.naturalHeight;
  const scale = Math.min(
    2,
    Math.max(1, 1200 / decoded.naturalWidth),
    Math.sqrt(4000000 / area),
  );
  canvas.width = Math.max(3, Math.round(decoded.naturalWidth * scale));
  canvas.height = Math.max(3, Math.round(decoded.naturalHeight * scale));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.fillStyle = "white";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(decoded, 0, 0, canvas.width, canvas.height);
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  const histogram = new Uint32Array(256);
  let sum = 0;
  for (let i = 0; i < image.data.length; i += 4) {
    const gray = Math.round(
      0.2126 * image.data[i] +
        0.7152 * image.data[i + 1] +
        0.0722 * image.data[i + 2],
    );
    image.data[i] = gray;
    histogram[gray]++;
    sum += gray;
  }
  const count = image.data.length / 4;
  const quantile = (q) => {
    let n = 0;
    for (let i = 0; i < 256; i++) {
      n += histogram[i];
      if (n >= count * q) return i;
    }
    return 255;
  };
  const low = quantile(0.001),
    high = quantile(0.999),
    invert = sum / count < 115;
  if (high - low < 8) return null;
  for (let i = 0; i < image.data.length; i += 4) {
    const value = Math.round(
      Math.min(255, Math.max(0, ((image.data[i] - low) * 255) / (high - low))),
    );
    image.data[i] =
      image.data[i + 1] =
      image.data[i + 2] =
        invert ? 255 - value : value;
    image.data[i + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  return {
    image: canvas.toDataURL("image/png"),
    method: `grayscale + percentile contrast${invert ? " + dark-background inversion" : ""}`,
    scale,
  };
}
