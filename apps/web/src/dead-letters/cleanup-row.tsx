import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import {
  type DeadLetterAction,
  DeadLetterActions,
  type DeadLetterDetails,
  DeadLetterTarget,
} from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import { DropdownMenuItem } from "@sbx/ui/components/dropdown-menu";
import { Spinner } from "@sbx/ui/components/spinner";
import {
  TrayRow,
  TrayRowDetail,
  TrayRowState,
  TrayRowText,
  TrayRowTitle,
} from "@sbx/ui/components/tray";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { XIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { deadLettersQuery } from "./use-dead-letters.ts";
import { runApi } from "../shared/run-api.ts";
import { ConfirmDialog } from "../shared/confirm-dialog.tsx";
import { RowMenu } from "../shared/row-menu.tsx";
import { useNow } from "../shared/use-now.ts";

const TITLES: {
  readonly [Action in DeadLetterAction]: (deadLetterDetails: DeadLetterDetails) => string;
} = {
  [DeadLetterActions.DestroyProviderSandbox]: (deadLetterDetails) =>
    `A VM still runs at ${deadLetterDetails.target.name}`,
  [DeadLetterActions.DeleteServiceResource]: (deadLetterDetails) =>
    `${deadLetterDetails.subject} is still at ${deadLetterDetails.target.name}`,
  [DeadLetterActions.RunJob]: (deadLetterDetails) => `sbx gave up: ${deadLetterDetails.subject}`,
};

const dismissDescriptionOf = (deadLetterDetails: DeadLetterDetails) => {
  if (DeadLetterTarget.guards.Job(deadLetterDetails.target)) {
    return "sbx stops trying. Dismiss it only once it no longer needs doing.";
  }
  return `sbx stops tracking ${deadLetterDetails.subject}. Dismiss it only once it's gone at ${deadLetterDetails.target.name}.`;
};

const clockOf = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/**
 * One failed cleanup. A retry can take minutes: the row says so with a clock in a column that
 * never moves, and the person can leave. When it ends the row goes, or says it failed again.
 */
export function CleanupRow(props: { deadLetter: DeadLetterDetails; canManage: boolean }) {
  const { deadLetter } = props;
  const queryClient = useQueryClient();
  const [dismissing, setDismissing] = useState(false);
  const params = { params: { deadLetterId: deadLetter.id } };
  const refresh = () => queryClient.invalidateQueries({ queryKey: deadLettersQuery.queryKey });
  const retryDeadLetter = useMutation({
    mutationFn: () => runApi((client) => client.deadLetter.retry(params)),
    onSuccess: () => captureAnalyticsEvent("cleanup retried"),
    onError: (error) => toast.error(`Couldn't try again: ${errorMessage(error)}`),
    onSettled: refresh,
  });
  const retrying = deadLetter.retrying || retryDeadLetter.isPending;
  const now = useNow(retrying);
  const since = deadLetter.retryRequestedAt?.getTime() ?? now;
  const elapsed = Math.max(0, Math.floor((now - since) / 1000));
  let detail = deadLetter.error;
  if (deadLetter.lastAttemptAt > deadLetter.createdAt) detail = `Failed again. ${deadLetter.error}`;
  if (retrying) detail = "Trying again. This can take a few minutes.";
  return (
    <TrayRow className="flex-wrap">
      <TrayRowText className="min-w-48 flex-1">
        <TrayRowTitle>{TITLES[deadLetter.action](deadLetter)}</TrayRowTitle>
        <TrayRowDetail>
          <span aria-live="polite">{detail}</span>
        </TrayRowDetail>
      </TrayRowText>
      <TrayRowState size="wide">
        {retrying && (
          <span className="flex items-center gap-2 text-muted-foreground tabular-nums">
            <Spinner />
            {clockOf(elapsed)}
          </span>
        )}
        {!retrying && props.canManage && (
          <>
            <Button variant="outline" onClick={() => retryDeadLetter.mutate()}>
              Try again
            </Button>
            <RowMenu label={deadLetter.target.name}>
              <DropdownMenuItem onClick={() => setDismissing(true)}>
                <XIcon aria-hidden="true" />
                Dismiss
              </DropdownMenuItem>
            </RowMenu>
          </>
        )}
      </TrayRowState>
      <ConfirmDialog
        open={dismissing}
        onOpenChange={setDismissing}
        title="Dismiss this cleanup?"
        description={dismissDescriptionOf(deadLetter)}
        confirmLabel="Dismiss"
        onConfirm={() =>
          runApi((client) => client.deadLetter.dismiss(params)).then(() => {
            captureAnalyticsEvent("cleanup dismissed");
            return refresh();
          })
        }
      />
    </TrayRow>
  );
}
