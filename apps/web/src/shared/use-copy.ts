import { useEffect, useState } from "react";
import { toast } from "sonner";

/** Copies a value; `copied` holds for a moment after. */
export function useCopy(value: string, onCopied?: () => void) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = () => {
    navigator.clipboard.writeText(value).then(
      () => {
        setCopied(true);
        onCopied?.();
      },
      () => toast.error("Couldn't copy. Your browser blocked it."),
    );
  };
  return { copied, copy };
}
