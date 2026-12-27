import type { FigureFrame } from "./dither-figure.tsx";
import { grey } from "./dither.ts";

/* The closing hill, in greys for the dots and white on `accent` for tangerine, drawn to the
   canvas's size in dot cells. */

const hashOf = (seed: number) => {
  const value = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return value - Math.floor(value);
};

const drawGroundBand = ({ scene, width, height, seconds }: FigureFrame, top: number) => {
  const groundAt = (x: number) =>
    height * (top + 0.06 * Math.sin((x / width) * 3.1 + 0.6) - 0.03 * Math.sin((x / width) * 9));
  const gradient = scene.createLinearGradient(0, height * (top - 0.1), 0, height);
  gradient.addColorStop(0, grey(0.7));
  gradient.addColorStop(1, grey(0.3));
  scene.fillStyle = gradient;
  scene.beginPath();
  scene.moveTo(0, height);
  for (let x = 0; x <= width; x += 2) scene.lineTo(x, groundAt(x));
  scene.lineTo(width, height);
  scene.fill();
  scene.strokeStyle = grey(0.1);
  scene.lineWidth = 1;
  for (let blade = 0; blade < width * 1.2; blade += 1) {
    const x = hashOf(blade + 50) * width;
    const rootY = groundAt(x) + hashOf(blade + 90) * (height - groundAt(x));
    const tall = 2 + hashOf(blade + 130) * 5;
    const lean = Math.sin(seconds * 1.6 + x * 0.04) * 1.5 + 0.8;
    scene.beginPath();
    scene.moveTo(x, rootY);
    scene.quadraticCurveTo(x + lean * 0.4, rootY - tall * 0.6, x + lean, rootY - tall);
    scene.stroke();
  }
  return groundAt;
};

export const drawGround = (figureFrame: FigureFrame) => {
  const { accent, width, seconds } = figureFrame;
  const groundAt = drawGroundBand(figureFrame, 0.4);
  for (let sprout = 0; sprout < Math.round(width / 60); sprout += 1) {
    const x = hashOf(sprout + 900) * width;
    const rise = (seconds * 0.35 + hashOf(sprout + 950)) % 1;
    const size = 3 + 2 * Math.sin(rise * Math.PI);
    accent.globalAlpha = Math.sin(rise * Math.PI);
    accent.fillRect(x - size / 2, groundAt(x) - 4 - rise * 10, size, size);
  }
  accent.globalAlpha = 1;
};
