import { useEffect, useRef } from "react";

import { ditherInto, inkFor } from "./dither.ts";

// `scene` takes the drawing in greys, `accent` in white where the sandboxes glow tangerine.
export type FigureFrame = {
  scene: CanvasRenderingContext2D;
  accent: CanvasRenderingContext2D;
  width: number;
  height: number;
  seconds: number;
};

// A small drawing in the hero's dots. It moves only while on screen and holds one frame for visitors
// who turn motion off; a drawing that `seconds` doesn't change is drawn once per resize or theme.
export function DitherFigure(props: {
  draw: (figureFrame: FigureFrame) => void;
  className?: string;
  moving?: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { draw } = props;
  const moving = props.moving === true;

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
    let pixels = new ImageData(2, 2);

    const resize = () => {
      const width = Math.max(2, Math.ceil(canvas.clientWidth / 3));
      const height = Math.max(2, Math.ceil(canvas.clientHeight / 3));
      for (const each of [canvas, sceneCanvas, accentCanvas]) {
        each.width = width;
        each.height = height;
      }
      pixels = new ImageData(width, height);
    };

    const render = (seconds: number) => {
      const { width, height } = pixels;
      scene.fillStyle = "white";
      scene.fillRect(0, 0, width, height);
      accent.clearRect(0, 0, width, height);
      accent.fillStyle = "white";
      accent.globalAlpha = 1;
      draw({ scene, accent, width, height, seconds });
      const light = scene.getImageData(0, 0, width, height).data;
      const glowing = accent.getImageData(0, 0, width, height).data;
      ditherInto(pixels, light, glowing, ditherInk);
      output.putImageData(pixels, 0, 0);
    };

    const stillMotion = !moving || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const started = performance.now();
    const now = () => (performance.now() - started) / 1000 + 2;
    const renderStill = () => {
      if (stillMotion) render(2);
    };

    resize();
    renderStill();
    const resizeObserver = new ResizeObserver(() => {
      resize();
      renderStill();
    });
    resizeObserver.observe(canvas);
    const themeObserver = new MutationObserver(() => {
      ditherInk = inkFor(canvas);
      renderStill();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    let visible = true;
    const visibilityObserver = new IntersectionObserver((entries) => {
      visible = entries.some((entry) => entry.isIntersecting);
    });
    visibilityObserver.observe(canvas);
    let frameRequest = 0;
    const tick = () => {
      if (visible) render(now());
      frameRequest = requestAnimationFrame(tick);
    };
    if (!stillMotion) frameRequest = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(frameRequest);
      resizeObserver.disconnect();
      themeObserver.disconnect();
      visibilityObserver.disconnect();
    };
  }, [draw, moving]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={props.className}
      style={{ imageRendering: "pixelated" }}
    />
  );
}
