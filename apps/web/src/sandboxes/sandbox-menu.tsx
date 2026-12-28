import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import type { SandboxDetails } from "@sbx/contract";
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@sbx/ui/components/dropdown-menu";
import {
  ExternalLinkIcon,
  PauseIcon,
  PlayIcon,
  RotateCwIcon,
  TerminalIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { ConfirmDialog } from "../shared/confirm-dialog.tsx";
import { RowMenu } from "../shared/row-menu.tsx";
import { sshCommandOf } from "./ssh-command-of.ts";
import type { SandboxAccess } from "./use-sandbox-access.ts";
import { useSandboxAction } from "./use-sandbox-action.ts";
import { useSandboxNameOf } from "./use-sandbox-name-of.ts";

/** A sandbox's ⋯: its preview, pause or wake it, restart it, the SSH line, and Delete last. */
export function SandboxMenu(props: {
  sandbox: SandboxDetails;
  access: SandboxAccess;
  tabIndex?: number;
}) {
  const { sandbox, access } = props;
  const runAction = useSandboxAction(sandbox);
  const [deleting, setDeleting] = useState(false);
  const sandboxNameOf = useSandboxNameOf();
  const can = (action: SandboxDetails["actions"][number]) =>
    access.actsOnIt && sandbox.actions.includes(action);
  const act = (action: "pause" | "resume" | "restart") => {
    runAction(action).catch((error: Error) => toast.error(errorMessage(error)));
  };
  const preview = sandbox.previews[0];
  return (
    <>
      <RowMenu label={sandboxNameOf(sandbox)} tabIndex={props.tabIndex}>
        <DropdownMenuGroup>
          {preview !== undefined && (
            <DropdownMenuItem render={<a href={preview.url} target="_blank" rel="noreferrer" />}>
              <ExternalLinkIcon aria-hidden="true" />
              Open preview
            </DropdownMenuItem>
          )}
          {can("pause") && (
            <DropdownMenuItem onClick={() => act("pause")}>
              <PauseIcon aria-hidden="true" />
              Pause
            </DropdownMenuItem>
          )}
          {can("resume") && (
            <DropdownMenuItem onClick={() => act("resume")}>
              <PlayIcon aria-hidden="true" />
              Wake up
            </DropdownMenuItem>
          )}
          {can("restart") && (
            <DropdownMenuItem onClick={() => act("restart")}>
              <RotateCwIcon aria-hidden="true" />
              Restart
            </DropdownMenuItem>
          )}
          {access.letsYouIn && (
            <DropdownMenuItem
              onClick={() => {
                navigator.clipboard.writeText(sshCommandOf(sandbox)).then(
                  () => {
                    captureAnalyticsEvent("ssh command copied");
                    toast.success("SSH command copied");
                  },
                  () => toast.error("Couldn't copy. Your browser blocked it."),
                );
              }}
            >
              <TerminalIcon aria-hidden="true" />
              Copy SSH command
            </DropdownMenuItem>
          )}
        </DropdownMenuGroup>
        {can("delete") && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={() => setDeleting(true)}>
              <Trash2Icon aria-hidden="true" />
              Delete
            </DropdownMenuItem>
          </>
        )}
      </RowMenu>
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${sandboxNameOf(sandbox)}?`}
        description="Anything not pushed is lost, and so are its databases."
        confirmLabel="Delete"
        onConfirm={() => runAction("delete")}
      />
    </>
  );
}
