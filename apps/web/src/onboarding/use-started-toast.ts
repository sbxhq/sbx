import type { SandboxDetails, SandboxId } from "@sbx/contract";
import { useEffect, useEffectEvent, useRef } from "react";
import { toast } from "sonner";

import { sandboxStatusOf } from "../sandboxes/sandbox-status-of.ts";

/** Tells someone who went on while their sandbox started how it ended, with one way back to it. */
export const useStartedToast = (
  sandboxDetails: SandboxDetails | undefined,
  action: { readonly label: string; readonly onClick: (sandboxId: SandboxId) => void },
) => {
  const tone = sandboxDetails && sandboxStatusOf(sandboxDetails, 0).tone;
  const earlierTone = useRef(tone);
  const announce = useEffectEvent(() => {
    if (sandboxDetails === undefined) return;
    const toastAction = {
      label: action.label,
      onClick: () => action.onClick(sandboxDetails.id),
    };
    if (tone === "success") toast.success("Your sandbox is running", { action: toastAction });
    if (tone === "danger") {
      toast.error("Your sandbox didn't start", { action: { ...toastAction, label: "Open" } });
    }
  });
  useEffect(() => {
    if (earlierTone.current === "progress" && tone !== "progress") announce();
    earlierTone.current = tone;
  }, [tone]);
};
