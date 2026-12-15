/** A reversed column starts scrolled to its end and stays there while the log grows. */
export function BuildLog(props: { readonly log: string }) {
  return (
    <div className="flex max-h-40 flex-col-reverse overflow-auto rounded-md bg-muted p-2">
      <pre className="font-mono text-xs break-all whitespace-pre-wrap text-muted-foreground">
        {props.log}
      </pre>
    </div>
  );
}
