import {
  failedStepOf,
  fullNameOf,
  isTransientSandboxState,
  patienceMinutesOf,
  sandboxFixPromptOf,
  type SandboxDetails,
  SandboxStatuses,
} from "@sbx/contract";
import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import { BusyButton } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import { Tray, TrayRow, TrayRowCode, TrayRowText } from "@sbx/ui/components/tray";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { useSlug } from "../organizations/use-slug.ts";
import { useRepositories } from "../repositories/use-repositories.ts";
import { ConfirmDialog } from "../shared/confirm-dialog.tsx";
import { CopyButton } from "../shared/copy-button.tsx";
import { duration } from "../shared/relative-time.ts";
import { runApi } from "../shared/run-api.ts";
import { useNow } from "../shared/use-now.ts";
import { sandboxStatusOf } from "./sandbox-status-of.ts";
import { showSandbox } from "./show-sandbox.ts";
import { useSandboxAccess } from "./use-sandbox-access.ts";
import { useSandboxAction } from "./use-sandbox-action.ts";
import { useSandboxHistory } from "./use-sandbox.ts";

const MINUTE = 60_000;

/**
 * A card for a sandbox that failed, or has been on its way for longer than any start takes: the
 * whole error, trying again, and a prompt that has the person's coding agent fix it. Nothing for
 * any other sandbox, so it goes wherever one is shown. Starting over opens the new sandbox's page,
 * unless `staysOnPage`: Get started follows the sandbox where it is.
 */
export function SandboxTrouble(props: { sandbox: SandboxDetails; staysOnPage?: boolean }) {
  const { sandbox } = props;
  const access = useSandboxAccess(sandbox);
  const repositories = useRepositories();
  const repository = repositories.data?.find((each) => each.id === sandbox.repositoryId);
  const patienceMinutes = patienceMinutesOf(sandbox.status);
  const now = useNow(patienceMinutes !== null);
  const history = useSandboxHistory(sandbox.id, isTransientSandboxState(sandbox.state));
  const runAction = useSandboxAction(sandbox);
  const [startingOver, setStartingOver] = useState(false);
  const { tone, problem } = sandboxStatusOf(sandbox, now);
  // Its newest entry is when it got to where it is, unless its start reached a step since. The step
  // may be an earlier start's until this one gets going.
  const movedAt = [history.data?.at(-1)?.createdAt, sandbox.startProgress?.since]
    .filter((movedOn) => movedOn !== undefined)
    .toSorted((one, other) => one.getTime() - other.getTime())
    .at(-1);
  const overdue =
    patienceMinutes !== null &&
    history.data !== undefined &&
    movedAt !== undefined &&
    now - movedAt.getTime() > patienceMinutes * MINUTE;
  // Deleting it ends the trouble, but the dialog has yet to start the next one.
  if (tone !== "danger" && !overdue && !startingOver) return null;
  const canRestart = access.actsOnIt && sandbox.actions.includes("restart");
  // Nothing was ever done in one that was never up. An agent's or a pull request's is theirs to start.
  const canStartOver =
    overdue &&
    access.creatorName === "You" &&
    sandbox.status === SandboxStatuses.Creating &&
    sandbox.agentVendorId === null &&
    sandbox.repositoryId !== null;
  let title = failedStepOf(sandbox) ?? "What went wrong";
  let detail: string | undefined;
  if (overdue) {
    title = "This is taking too long";
    detail = `No progress for ${duration(movedAt, now)}. sbx may be stuck.`;
  }
  return (
    <Tray render={<div />}>
      <TrayRow render={<div />} variant="panel">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <TrayRowText title={title} detail={detail} />
          <span className="flex flex-wrap items-center gap-2">
            {access.letsYouIn && repository !== undefined && (
              <CopyButton
                value={sandboxFixPromptOf(sandbox, fullNameOf(repository))}
                label="Copy prompt for your agent"
                onCopied={() => captureAnalyticsEvent("sandbox fix prompt copied")}
              />
            )}
            {canRestart && (
              <BusyButton
                variant="outline"
                onAction={() => runAction("restart")}
                onError={(error) => toast.error(errorMessage(error))}
              >
                Restart
              </BusyButton>
            )}
            {canStartOver && (
              <Button variant="outline" onClick={() => setStartingOver(true)}>
                Start over
              </Button>
            )}
          </span>
        </div>
        {problem !== null && (
          <TrayRowCode className="max-h-64 overflow-auto">{problem.trimEnd()}</TrayRowCode>
        )}
        <StartOverDialog
          sandbox={sandbox}
          open={startingOver}
          onOpenChange={setStartingOver}
          staysOnPage={props.staysOnPage === true}
        />
      </TrayRow>
    </Tray>
  );
}

/** Deletes a sandbox that never came up, which frees its place in the plan, and starts it again. */
function StartOverDialog(props: {
  sandbox: SandboxDetails;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  staysOnPage: boolean;
}) {
  const { sandbox } = props;
  const slug = useSlug();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const runAction = useSandboxAction(sandbox);
  const startOver = async () => {
    const { repositoryId, branch, name, idleTimeoutMinutes } = sandbox;
    if (repositoryId === null || branch === null) return;
    await runAction("delete");
    const replacement = await runApi((client) =>
      client.sandbox.create({ payload: { repositoryId, branch, name, idleTimeoutMinutes } }),
    );
    showSandbox(queryClient, replacement);
    if (props.staysOnPage) return;
    await navigate({
      to: "/$slug/sandboxes/$sandboxId",
      params: { slug, sandboxId: replacement.id },
    });
  };
  return (
    <ConfirmDialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={`Start ${sandbox.name} over?`}
      description="sbx deletes this sandbox and starts another on the same branch."
      confirmLabel="Delete and start again"
      onConfirm={startOver}
    />
  );
}
