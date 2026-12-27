/** Marks a provider sbx supports but hasn't run for long, with where to send what goes wrong. */
export function Experimental(props: { provider: string }) {
  const subject = encodeURIComponent(`${props.provider} on sbx`);
  return (
    <span
      // oxlint-disable-next-line shadcn/no-unknown-classes -- Fumadocs' typography skips what sits inside .not-prose
      className="not-prose my-4 flex items-center gap-3 text-sm"
    >
      <span className="rounded-md border border-warning/40 bg-warning/10 px-2 py-0.5 font-medium text-foreground">
        Experimental
      </span>
      <a
        href={`mailto:batuhan.ckr@outlook.de?subject=${subject}`}
        className="text-muted-foreground underline underline-offset-4 hover:text-foreground"
      >
        Report a bug
      </a>
    </span>
  );
}
