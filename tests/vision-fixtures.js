export function fixtureFrame(
  kind = "slide",
  edit = false,
  width = 320,
  height = 180,
) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  const dark = kind === "code";
  const background = dark ? 25 : 245;
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = pixels[i + 1] = pixels[i + 2] = background;
    pixels[i + 3] = 255;
  }
  const rect = (x, y, w, h, color) => {
    for (let yy = Math.max(0, y); yy < Math.min(height, y + h); yy++)
      for (let xx = Math.max(0, x); xx < Math.min(width, x + w); xx++) {
        const i = (yy * width + xx) * 4;
        const values = Array.isArray(color) ? color : [color, color, color];
        pixels[i] = values[0];
        pixels[i + 1] = values[1];
        pixels[i + 2] = values[2];
      }
  };
  if (kind === "blank") return { pixels, width, height };
  if (kind === "red") {
    rect(0, 0, width, height, [220, 25, 25]);
    return { pixels, width, height };
  }
  if (kind === "diagram") {
    for (const [x, y, w, h] of [[50, 30, 100, 80]]) {
      rect(x, y, w, 3, 30);
      rect(x, y + h, w, 3, 30);
      rect(x, y, 3, h, 30);
      rect(x + w, y, 3, h, 30);
    }
    return { pixels, width, height };
  }
  for (let row = 0; row < 7; row++)
    for (let word = 0; word < 7; word++) {
      const x = 30 + word * 32 + (dark && row % 2 ? 10 : 0),
        y = 24 + row * 18;
      rect(x, y, 21, 5, dark ? 220 : 30);
    }
  if (edit) rect(35, 140, 120, 8, dark ? 220 : 30);
  return { pixels, width, height };
}
