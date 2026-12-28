import { Button } from "@sbx/ui/components/button";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

/** Copies a value; its label says "Copied" for a moment, in the same width. */
export function CopyButton(props: {
  value: string;
  label?: string;
  size?: "default" | "sm";
  onCopied?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const label = props.label ?? "Copy";
  return (
    <Button
      variant="outline"
      size={props.size ?? "default"}
      onClick={() => {
        navigator.clipboard.writeText(props.value).then(
          () => {
            setCopied(true);
            props.onCopied?.();
          },
          () => toast.error("Couldn't copy. Your browser blocked it."),
        );
      }}
    >
      {!copied && <CopyIcon aria-hidden="true" />}
      {copied && <CheckIcon aria-hidden="true" />}
      <span className="grid">
        <span className="col-start-1 row-start-1 data-[hidden=true]:invisible" data-hidden={copied}>
          {label}
        </span>
        <span
          aria-live="polite"
          className="col-start-1 row-start-1 data-[hidden=true]:invisible"
          data-hidden={!copied}
        >
          Copied
        </span>
      </span>
    </Button>
  );
}
