import { useEffect, useRef } from "react";

import { ditherInto, grey, inkFor } from "./dither.ts";

/* A sunlit hill with one big tree, drawn in grey on a small canvas and then ordered-dithered into
   ink dots. The tree sways, the grass moves in the wind, and the tips of the branches light up one
   by one as tangerine sandboxes: every branch gets a sandbox with the app running. */

// Dots are 3px; a phone gets 2px dots, so the tree keeps its branches at a small size.
const cellFor = (cssWidth: number) => {
  if (cssWidth < 640) return 2;
  return 3;
};

// The same tree and the same grass on every visit, so the prerendered page never flickers.
const hashOf = (seed: number) => {
  const value = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return value - Math.floor(value);
};

export function DitherLandscape(props: { className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const output = canvas?.getContext("2d");
    const sceneCanvas = document.createElement("canvas");
    const accentCanvas = document.createElement("canvas");
    const scene = sceneCanvas.getContext("2d", { willReadFrequently: true });
    const accent = accentCanvas.getContext("2d", { willReadFrequently: true });
    if (canvas === null || canvas === undefined) return;
    if (output === null || output === undefined || scene === null || accent === null) return;

    let ditherInk = inkFor(canvas);
    let width = 2;
    let height = 2;
    let pixels = new ImageData(2, 2);

    const resize = () => {
      width = Math.max(2, Math.ceil(canvas.clientWidth / cellFor(canvas.clientWidth)));
      height = Math.max(2, Math.ceil(canvas.clientHeight / cellFor(canvas.clientWidth)));
      for (const each of [canvas, sceneCanvas, accentCanvas]) {
        each.width = width;
        each.height = height;
      }
      pixels = new ImageData(width, height);
    };

    // A tall phone screen keeps the text in the sky at the top, so there the hill is flatter and
    // lower and the tree stands nearer the middle, under the text.
    const portrait = () => width < height;

    const groundAt = (x: number) => {
      const across = x / width;
      if (portrait()) return height * (0.88 - 0.07 * Math.sin(across * 2.2 + 0.2) ** 2);
      return (
        height * (0.8 - 0.22 * Math.sin(across * 2.2 + 0.2) ** 2 - 0.03 * Math.sin(across * 9))
      );
    };

    const treeLength = () => {
      if (portrait()) return height * 0.068;
      return Math.min(width, height * 1.6) * 0.069;
    };

    const treeAcross = () => {
      if (portrait()) return 0.58;
      return 0.74;
    };

    // The pointer, in canvas cells, eased so the tree follows it like wind rather than snapping.
    // The text sits on top of the canvas, so the pointer is read from the window.
    const pointer = { x: 0, y: 0, targetX: 0, targetY: 0, strength: 0, inside: false };
    const reach = () => treeLength() * 3;

    // A soft push away from the pointer that fades smoothly with distance and passes through zero
    // under it, so a branch never flips from one side to the other.
    const bendAt = (x: number, y: number) => {
      const across = (x - pointer.x) / reach();
      const down = (y - pointer.y) / reach();
      return -across * Math.exp(-(across * across + down * down)) * pointer.strength;
    };

    const tips: Array<readonly [number, number, number]> = [];

    const drawBranch = (
      x: number,
      y: number,
      angle: number,
      length: number,
      depth: number,
      seed: number,
      seconds: number,
    ) => {
      const sway = Math.sin(seconds * 0.9 + seed * 0.7) * 0.015 * (9 - depth);
      const direction = angle + sway + bendAt(x, y) * 0.05 * (9 - depth);
      const endX = x + Math.cos(direction) * length;
      const endY = y - Math.sin(direction) * length;
      scene.strokeStyle = grey(0.12);
      scene.lineWidth = Math.max(0.8, depth * depth * 0.09);
      scene.lineCap = "round";
      scene.beginPath();
      scene.moveTo(x, y);
      scene.lineTo(endX, endY);
      scene.stroke();
      if (depth === 0) {
        tips.push([endX, endY, seed]);
        return;
      }
      const spread = 0.32 + hashOf(seed) * 0.28;
      const shrink = 0.72 + hashOf(seed + 1) * 0.1;
      drawBranch(endX, endY, direction + spread, length * shrink, depth - 1, seed * 2 + 1, seconds);
      drawBranch(endX, endY, direction - spread, length * shrink, depth - 1, seed * 2 + 2, seconds);
    };

    // A phone has no paper to the side of the tree, so its sky is dotted from edge to edge.
    const skyShade = () => {
      if (portrait()) return 0.92;
      return 1;
    };

    const render = (seconds: number) => {
      const sky = scene.createLinearGradient(0, 0, 0, height);
      sky.addColorStop(0, grey(skyShade()));
      sky.addColorStop(1, grey(skyShade()));
      scene.fillStyle = sky;
      scene.fillRect(0, 0, width, height);
      const sun = scene.createRadialGradient(
        width * treeAcross(),
        height * 0.42,
        0,
        width * treeAcross(),
        height * 0.42,
        height * 0.5,
      );
      sun.addColorStop(0, grey(0.84));
      sun.addColorStop(1, "rgba(255,255,255,0)");
      scene.fillStyle = sun;
      scene.fillRect(0, 0, width, height);

      // A far hill behind the near one, only on a phone, where the near hill is low. On a wide
      // screen it would leave loose dots with no hill under them on the left.
      if (portrait()) {
        scene.fillStyle = grey(0.86);
        scene.beginPath();
        scene.moveTo(0, height);
        for (let x = 0; x <= width; x += 4)
          scene.lineTo(x, height * 0.7 + Math.sin((x / width) * 5 + 1.3) * height * 0.035);
        scene.lineTo(width, height);
        scene.fill();
      }

      const hill = scene.createLinearGradient(0, height * 0.55, 0, height);
      hill.addColorStop(0, grey(0.62));
      hill.addColorStop(1, grey(0.3));
      scene.fillStyle = hill;
      scene.beginPath();
      scene.moveTo(0, height);
      for (let x = 0; x <= width; x += 2) scene.lineTo(x, groundAt(x));
      scene.lineTo(width, height);
      scene.fill();

      tips.length = 0;
      const baseX = width * treeAcross();

      drawBranch(baseX, groundAt(baseX) + 2, Math.PI / 2, treeLength(), 8, 1, seconds);

      scene.strokeStyle = grey(0.06);
      scene.lineWidth = 1;
      for (let blade = 0; blade < 700; blade += 1) {
        const x = hashOf(blade + 50) * width;
        const rootY = groundAt(x) + hashOf(blade + 90) * (height - groundAt(x));
        const tall = 3 + hashOf(blade + 130) * 7 * (rootY / height);
        const lean = Math.sin(seconds * 1.6 + x * 0.04) * 2 + 1;
        scene.beginPath();
        scene.moveTo(x, rootY);
        scene.quadraticCurveTo(x + lean * 0.4, rootY - tall * 0.6, x + lean, rootY - tall);
        scene.stroke();
      }

      accent.clearRect(0, 0, width, height);
      accent.fillStyle = "white";
      tips.forEach(([x, y, seed], index) => {
        if (index % 4 !== 0) return;
        const lit = Math.sin(seconds * 0.8 + hashOf(seed) * 12);
        if (lit < -0.2) return;
        const size = 3 + Math.min(1, lit + 0.2) * 3;
        accent.globalAlpha = Math.min(1, lit + 0.6);
        accent.fillRect(x - size / 2, y - size / 2, size, size);
      });
      for (let spark = 0; spark < 40; spark += 1) {
        const x = (hashOf(spark + 400) * width + seconds * 3 * (hashOf(spark) - 0.3)) % width;
        const y = groundAt(x) + hashOf(spark + 500) * (height - groundAt(x)) * 0.8;
        accent.globalAlpha = Math.max(0, Math.sin(seconds * 1.5 + spark));
        accent.fillRect(x, y - Math.sin(seconds + spark) * 2, 1.5, 1.5);
      }
      accent.globalAlpha = 1;

      const light = scene.getImageData(0, 0, width, height).data;
      const glowing = accent.getImageData(0, 0, width, height).data;
      ditherInto(pixels, light, glowing, ditherInk);
      output.putImageData(pixels, 0, 0);
    };

    const stillMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    resize();
    const resizeObserver = new ResizeObserver(() => {
      resize();
      if (stillMotion) render(2);
    });
    resizeObserver.observe(canvas);

    const themeObserver = new MutationObserver(() => {
      ditherInk = inkFor(canvas);
      if (stillMotion) render(2);
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    if (stillMotion) {
      render(2);
      return () => {
        resizeObserver.disconnect();
        themeObserver.disconnect();
      };
    }

    let visible = true;
    const visibilityObserver = new IntersectionObserver((entries) => {
      visible = entries.some((entry) => entry.isIntersecting);
    });
    visibilityObserver.observe(canvas);

    const followPointer = (pointerEvent: PointerEvent) => {
      const bounds = canvas.getBoundingClientRect();
      const cell = cellFor(bounds.width);
      pointer.targetX = (pointerEvent.clientX - bounds.left) / cell;
      pointer.targetY = (pointerEvent.clientY - bounds.top) / cell;
      pointer.inside =
        pointerEvent.clientY >= bounds.top &&
        pointerEvent.clientY <= bounds.bottom &&
        pointerEvent.clientX >= bounds.left &&
        pointerEvent.clientX <= bounds.right;
      if (pointer.strength === 0) {
        pointer.x = pointer.targetX;
        pointer.y = pointer.targetY;
      }
    };
    const losePointer = () => {
      pointer.inside = false;
    };
    window.addEventListener("pointermove", followPointer, { passive: true });
    document.documentElement.addEventListener("pointerleave", losePointer);

    let frameRequest = 0;
    const started = performance.now();
    const tick = (now: number) => {
      pointer.x += (pointer.targetX - pointer.x) * 0.07;
      pointer.y += (pointer.targetY - pointer.y) * 0.07;
      const strengthGoal = Number(pointer.inside);
      pointer.strength += (strengthGoal - pointer.strength) * 0.04;
      if (pointer.strength < 0.001) pointer.strength = 0;
      if (visible) render((now - started) / 1000 + 2);
      frameRequest = requestAnimationFrame(tick);
    };
    frameRequest = requestAnimationFrame(tick);

    return () => {
      window.removeEventListener("pointermove", followPointer);
      document.documentElement.removeEventListener("pointerleave", losePointer);
      cancelAnimationFrame(frameRequest);
      resizeObserver.disconnect();
      themeObserver.disconnect();
      visibilityObserver.disconnect();
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={props.className}
      style={{ imageRendering: "pixelated" }}
    />
  );
}
