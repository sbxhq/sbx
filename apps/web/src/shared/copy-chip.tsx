import { Button } from "@sbx/ui/components/button";
import { Text } from "@sbx/ui/components/text";
import { CheckIcon, CopyIcon } from "lucide-react";

import { useCopy } from "./use-copy.ts";

/** A name to type or paste, set in its sentence as a chip with its own copy icon. */
export function CopyChip(props: { value: string }) {
  const { copied, copy } = useCopy(props.value);
  let label = `Copy ${props.value}`;
  if (copied) label = "Copied";
  return (
    <span className="inline-flex max-w-full items-center gap-0.5 rounded-md bg-muted ps-1.5">
      <Text variant="code" className="min-w-0 wrap-anywhere">
        {props.value}
      </Text>
      <Button variant="ghost" size="icon-xs" aria-label={label} title={label} onClick={copy}>
        {!copied && <CopyIcon aria-hidden="true" />}
        {copied && <CheckIcon aria-hidden="true" />}
      </Button>
      <span role="status" className="sr-only">
        {copied && "Copied"}
      </span>
    </span>
  );
}
