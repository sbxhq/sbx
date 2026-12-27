type RecipeFile = {
  name: string;
  parts: ReadonlyArray<readonly [code: string, note: string]>;
};

/** A recipe file split into parts, each with a few words beside it on what it does. */
export function AnnotatedRecipe(props: { files: ReadonlyArray<RecipeFile> }) {
  return (
    <div
      // oxlint-disable-next-line shadcn/no-unknown-classes -- Fumadocs' typography skips what sits inside .not-prose
      className="not-prose my-6 flex flex-col gap-4"
    >
      {props.files.map((file) => (
        <figure key={file.name} className="overflow-hidden rounded-xl border bg-card">
          <figcaption className="border-b bg-muted/50 px-4 py-2 font-mono text-xs text-muted-foreground">
            {file.name}
          </figcaption>
          <div className="divide-y">
            {file.parts.map(([code, note], index) => (
              <div key={code} className="grid sm:grid-cols-[minmax(0,1fr)_15rem]">
                <pre className="overflow-x-auto px-4 py-3 font-mono text-code leading-6">
                  {code}
                </pre>
                <div className="flex items-start gap-2 border-t px-4 py-3 text-sm sm:border-t-0 sm:border-l">
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-medium text-primary">
                    {index + 1}
                  </span>
                  <span className="leading-5">{note}</span>
                </div>
              </div>
            ))}
          </div>
        </figure>
      ))}
    </div>
  );
}
