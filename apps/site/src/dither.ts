/* The page's one look: a grey drawing turned into ink dots by an 8×8 ordered (Bayer) dither, with
   tangerine where a second drawing marks the sandboxes. The hero's landscape and the smaller drawings
   further down share it, so they read as one set. */

const BAYER = [
  0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28,
  52, 20, 62, 30, 54, 22, 3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7,
  39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21,
].map((rank) => (rank + 0.5) / 64);

type Colour = readonly [number, number, number];

const resolveColour = (themedHTMLCanvasElement: HTMLCanvasElement, property: string): Colour => {
  const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (probe === null) return [0, 0, 0];
  probe.fillStyle = getComputedStyle(themedHTMLCanvasElement).getPropertyValue(property).trim();
  probe.fillRect(0, 0, 1, 1);
  const [red = 0, green = 0, blue = 0] = probe.getImageData(0, 0, 1, 1).data;
  return [red, green, blue];
};

export type DitherInk = { ink: Colour; density: number; glow: Colour };

// In dark mode a dark drawing would be a field of bright dots, so the ink there is the muted grey and
// only the darkest shades get a dot.
export const inkFor = (themedHTMLCanvasElement: HTMLCanvasElement): DitherInk => {
  const glow = resolveColour(themedHTMLCanvasElement, "--primary");
  if (document.documentElement.classList.contains("dark"))
    return {
      ink: resolveColour(themedHTMLCanvasElement, "--muted-foreground"),
      density: 0.6,
      glow,
    };
  return { ink: resolveColour(themedHTMLCanvasElement, "--foreground"), density: 1, glow };
};

// Grey `light` (red channel, 0 dark to 255 paper) becomes ink dots; `glowing` (alpha) becomes glow.
export const ditherInto = (
  imageData: ImageData,
  lightUint8ClampedArray: Uint8ClampedArray,
  glowingUint8ClampedArray: Uint8ClampedArray,
  ditherInk: DitherInk,
) => {
  const { width, height } = imageData;
  const bytes = imageData.data;
  for (let index = 0; index < width * height; index += 1) {
    const threshold = BAYER[(Math.floor(index / width) % 8) * 8 + ((index % width) % 8)] ?? 0.5;
    const offset = index * 4;
    let colour: Colour | undefined;
    if ((glowingUint8ClampedArray[offset + 3] ?? 0) / 255 > threshold) colour = ditherInk.glow;
    else if (
      (1 - (lightUint8ClampedArray[offset] ?? 255) / 255) * ditherInk.density >
      1 - threshold
    )
      colour = ditherInk.ink;
    if (colour === undefined) {
      bytes[offset + 3] = 0;
      continue;
    }
    bytes[offset] = colour[0];
    bytes[offset + 1] = colour[1];
    bytes[offset + 2] = colour[2];
    bytes[offset + 3] = 255;
  }
};

export const grey = (light: number) => {
  const level = Math.round(light * 255);
  return `rgb(${level},${level},${level})`;
};
