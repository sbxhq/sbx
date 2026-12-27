import screenshots from "./screenshots.json";

type ScreenshotName = keyof typeof screenshots;

/**
 * A screen of the web app, taken at twice its size in light and in dark (apps/docs/AGENTS.md says
 * how), shown at its own size on a quiet frame and in the reader's theme.
 */
export function Screenshot(props: { name: ScreenshotName; alt: string }) {
  const { width, height } = screenshots[props.name];
  const source = `/docs/screenshots/${props.name}`;
  return (
    <span
      // oxlint-disable-next-line shadcn/no-unknown-classes -- Fumadocs' typography skips what sits inside .not-prose
      className="not-prose my-6 flex justify-center rounded-xl border bg-muted/50 p-3 sm:p-5"
    >
      <img
        src={`${source}-light.webp`}
        alt={props.alt}
        width={width / 2}
        height={height / 2}
        loading="lazy"
        className="block h-auto max-w-full rounded-lg shadow-sm dark:hidden"
      />
      <img
        src={`${source}-dark.webp`}
        alt={props.alt}
        width={width / 2}
        height={height / 2}
        loading="lazy"
        className="hidden h-auto max-w-full rounded-lg shadow-sm dark:block"
      />
    </span>
  );
}
