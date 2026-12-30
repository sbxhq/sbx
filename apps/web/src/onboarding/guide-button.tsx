import { type RepositoryId, fullNameOf } from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import { Popover, PopoverContent, PopoverTrigger } from "@sbx/ui/components/popover";
import { Text } from "@sbx/ui/components/text";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { useSlug } from "../organizations/use-slug.ts";
import { hasRun } from "../sandboxes/has-run.ts";
import { ProgressRing } from "./progress-ring.tsx";
import { dismissSetup } from "./setup-repository.ts";
import { SetupStatus } from "./setup-status.tsx";
import { useStartedToast } from "./use-started-toast.ts";
import { useSetupProgress } from "./use-setup-progress.ts";

/** The Setup guide's button in the corner, and the setup's status it opens. */
export function GuideButton(props: { repositoryId: RepositoryId }) {
  const slug = useSlug();
  const [open, setOpen] = useState(false);
  const progress = useSetupProgress(props.repositoryId, false);
  const navigate = useNavigate();
  useStartedToast(progress.sandbox, {
    label: "Open",
    onClick: (sandboxId) =>
      void navigate({ to: "/$slug/sandboxes/$sandboxId", params: { slug, sandboxId } }),
  });
  // A sandbox that ran is what the setup was for: the guide goes by itself, and the toast says why.
  const over = progress.sandbox !== undefined && hasRun(progress.sandbox) && !open;
  useEffect(() => {
    if (over) dismissSetup(props.repositoryId);
  }, [over, props.repositoryId]);
  if (over) return null;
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
                to="/$slug/repositories/$repositoryId"
                params={{ slug, repositoryId: props.repositoryId }}
                search={{ tab: "setup" }}
                className="ix-link text-sm text-muted-foreground"
                onClick={() => setOpen(false)}
              >
                Open setup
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
