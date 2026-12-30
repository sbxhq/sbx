import { type RepositoryId, fullNameOf } from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import { Popover, PopoverContent, PopoverTrigger } from "@sbx/ui/components/popover";
import { Text } from "@sbx/ui/components/text";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { toast } from "sonner";

import { useSlug } from "../organizations/use-slug.ts";
import { sandboxStatusOf } from "../sandboxes/sandbox-status-of.ts";
import { ProgressRing } from "./progress-ring.tsx";
import { dismissSetup } from "./setup-repository.ts";
import { SetupStatus } from "./setup-status.tsx";
import { useSetupProgress } from "./use-setup-progress.ts";

/** The Setup guide's button in the corner, and the setup's status it opens. */
export function GuideButton(props: { repositoryId: RepositoryId }) {
  const slug = useSlug();
  const [open, setOpen] = useState(false);
  const progress = useSetupProgress(props.repositoryId, false);
  const navigate = useNavigate();
  const { sandbox } = progress;
  const tone = sandbox && sandboxStatusOf(sandbox, 0).tone;
  // Someone who went on while it started hears how it ended, on whichever page they are.
  const earlierTone = useRef(tone);
  const announce = useEffectEvent(() => {
    if (sandbox === undefined) return;
    const action = {
      label: "Open",
      onClick: () =>
        void navigate({
          to: "/$slug/sandboxes/$sandboxId",
          params: { slug, sandboxId: sandbox.id },
        }),
    };
    if (tone === "success") toast.success("Your sandbox is running", { action });
    if (tone === "danger") toast.error("Your sandbox didn't start", { action });
  });
  useEffect(() => {
    if (earlierTone.current === "progress" && tone !== "progress") announce();
    earlierTone.current = tone;
  }, [tone]);
  // Shown once it knows how far the setup is, so the ring never counts up from a guess.
  if (progress.loading || !progress.signInKnown) return null;
  const total = progress.parts.length;
  const finished = progress.done === total;
  const fullName = progress.repository && fullNameOf(progress.repository);
  let heading = "Set up your first sandbox";
  if (finished) heading = "Your sandbox is running";
  return (
    // Left of the feedback bubble, which has the corner itself.
    <div className="fixed right-18 bottom-4 z-40">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button variant="outline">
              <ProgressRing done={progress.done} total={total} />
              Setup guide
              <span className="sr-only">
                , {progress.done} of {total} done
              </span>
            </Button>
          }
        />
        <PopoverContent side="top" align="end" size="lg">
          <div className="grid gap-3">
            <div className="flex items-start justify-between gap-3">
              <div className="grid min-w-0 gap-0.5">
                <Text variant="title">{heading}</Text>
                <span className="truncate text-muted-foreground">{fullName}</span>
              </div>
              <span className="shrink-0 text-muted-foreground tabular-nums">
                {progress.done} of {total}
              </span>
            </div>
            <SetupStatus repositoryId={props.repositoryId} onLeave={() => setOpen(false)} />
            <div className="flex items-center justify-between gap-3">
              <Link
                to="/$slug/get-started"
                params={{ slug }}
                className="ix-link text-sm text-muted-foreground"
                onClick={() => setOpen(false)}
              >
                Show the prompt again
              </Link>
              <Button variant="ghost" size="sm" onClick={() => dismissSetup(props.repositoryId)}>
                {finished && "Done"}
                {!finished && "Hide guide"}
              </Button>
            </div>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
