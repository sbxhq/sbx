import { CheckIcon, CopyIcon } from "lucide-react";

import { useCopy } from "./use-copy.ts";

/** A value inside a sentence that copies itself when pressed; its icon turns into a check for a moment. */
export function CopyText(props: { value: string }) {
  const { copied, copy } = useCopy(props.value);
  return (
    <>
      <button
        type="button"
        aria-label={`Copy ${props.value}`}
        onClick={copy}
        className="group -ms-1 cursor-pointer rounded-md px-1 text-start wrap-anywhere hover:bg-muted"
      >
        {props.value}
        {!copied && (
          <CopyIcon
            aria-hidden="true"
            className="ms-1 inline size-3 text-muted-foreground group-hover:text-foreground"
          />
        )}
        {copied && <CheckIcon aria-hidden="true" className="ms-1 inline size-3" />}
      </button>
      {/* Outside the button, whose own label would hide it from a screen reader. */}
      <span role="status" className="sr-only">
        {copied && "Copied"}
      </span>
    </>
  );
}
