import { type DeadLetterAction, DeadLetterActions, type DeadLetterDetails } from "@sbx/contract";
import { Badge } from "@sbx/ui/components/badge";
import { DropdownMenuItem } from "@sbx/ui/components/dropdown-menu";
import { Spinner } from "@sbx/ui/components/spinner";
import { TableCell, TableRow } from "@sbx/ui/components/table";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RotateCwIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { RowActions } from "../people/row-actions.tsx";
import { runApi } from "../shared/api.ts";
import { ConfirmDialog } from "../shared/confirm-dialog.tsx";

const ACTION_LABELS: { readonly [Action in DeadLetterAction]: string } = {
  [DeadLetterActions.DestroyProviderSandbox]: "Destroy VM",
  [DeadLetterActions.DeleteServiceResource]: "Delete resource",
  [DeadLetterActions.RunJob]: "Run job",
};

/** What dismissing leaves behind, and where a person checks it is gone. */
const dismissDescriptionOf = (deadLetterDetails: DeadLetterDetails) => {
  if (deadLetterDetails.target._tag === "Job") {
    return `sbx stops trying to run ${deadLetterDetails.subject}. Dismiss it only when what it did no longer needs doing.`;
  }
  if (deadLetterDetails.target._tag === "ServiceAccount") {
    return `sbx stops tracking the ${deadLetterDetails.target.name} resource ${deadLetterDetails.subject} of ${deadLetterDetails.sandboxId ?? "a deleted sandbox"}. Dismiss it only when the resource is gone at ${deadLetterDetails.target.name}, or you deleted it there yourself.`;
  }
  return `sbx stops tracking ${deadLetterDetails.subject}. Dismiss it only when the VM is gone at ${deadLetterDetails.target.name}, or you removed it there yourself.`;
};

const attemptsLabel = (attempts: number) => {
  if (attempts === 1) return "1 attempt";
  return `${attempts} attempts`;
};

export function DeadLetterRow(props: { deadLetter: DeadLetterDetails }) {
  const { deadLetter } = props;
  const queryClient = useQueryClient();
  const [confirmingDismiss, setConfirmingDismiss] = useState(false);
  const params = { params: { deadLetterId: deadLetter.id } };
  const retryDeadLetter = useMutation({
    mutationFn: () => runApi((client) => client.deadLetter.retry(params)),
    onSuccess: () => {
      toast.info(`Retrying: ${ACTION_LABELS[deadLetter.action]} on ${deadLetter.target.name}`);
      return queryClient.invalidateQueries({ queryKey: ["dead-letters"] });
    },
    onError: (error) => toast.error(`Could not retry: ${errorMessage(error)}`),
  });
  const dismissDeadLetter = useMutation({
    mutationFn: () => runApi((client) => client.deadLetter.dismiss(params)),
    onSuccess: () => {
      toast.success("Dismissed");
      setConfirmingDismiss(false);
      return queryClient.invalidateQueries({ queryKey: ["dead-letters"] });
    },
    onError: (error) => {
      setConfirmingDismiss(false);
      toast.error(`Could not dismiss: ${errorMessage(error)}`);
    },
  });

  return (
    <TableRow>
      <TableCell className="whitespace-normal">
        <div>{ACTION_LABELS[deadLetter.action]}</div>
        <div className="break-all text-muted-foreground">{deadLetter.subject}</div>
      </TableCell>
      <TableCell>
        <Badge variant="outline">{deadLetter.target.name}</Badge>
      </TableCell>
      <TableCell className="whitespace-normal">
        <div className="flex items-center gap-1">
          {deadLetter.retrying && <Spinner />}
          {deadLetter.retrying && "Retrying"}
          {!deadLetter.retrying && attemptsLabel(deadLetter.attempts)}
        </div>
        <div className="line-clamp-2 break-words">{deadLetter.error}</div>
      </TableCell>
      <TableCell className="text-right">
        <RowActions label={`Actions for the dead letter of ${deadLetter.subject}`}>
          <DropdownMenuItem
            disabled={deadLetter.retrying || retryDeadLetter.isPending}
            onClick={() => retryDeadLetter.mutate()}
          >
            <RotateCwIcon />
            Retry
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onClick={() => setConfirmingDismiss(true)}>
            <XIcon />
            Dismiss
          </DropdownMenuItem>
        </RowActions>
        <ConfirmDialog
          open={confirmingDismiss}
          onOpenChange={setConfirmingDismiss}
          title="Dismiss this dead letter?"
          description={dismissDescriptionOf(deadLetter)}
          confirmLabel="Dismiss"
          pending={dismissDeadLetter.isPending}
          onConfirm={() => dismissDeadLetter.mutate()}
        />
      </TableCell>
    </TableRow>
  );
}
