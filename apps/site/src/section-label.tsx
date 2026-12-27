// The tangerine square is the page's sandbox, from the hero's tree down to each section's label.
export function SectionLabel(props: { children: string }) {
  return (
    <p className="mb-4 flex items-center gap-2 font-mono text-xs text-muted-foreground">
      <span aria-hidden="true" className="size-1.5 bg-primary" />
      {props.children}
    </p>
  );
}
