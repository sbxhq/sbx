// oxlint-disable sbx/no-look-on-elements -- the caption of an illustration, at the illustration's scale
/** What the picture beside a setup shows, over it. */
export function VisualCaption(props: { title: string; detail?: string | undefined }) {
  return (
    <div className="grid gap-2">
      <p className="font-heading text-2xl font-medium tracking-tight text-balance text-foreground">
        {props.title}
      </p>
      {props.detail !== undefined && (
        <p className="text-base text-pretty text-muted-foreground">{props.detail}</p>
      )}
    </div>
  );
}
