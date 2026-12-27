import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@sbx/ui/components/alert-dialog";
import { BusyButton } from "@sbx/ui/components/busy-button";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";

/**
 * Asks before something that can't be undone. Confirm stays busy while it works and closes the
 * dialog when it's done; a failure is a toast and leaves the dialog open, to try again.
 */
export function ConfirmDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  confirmLabel: string;
  onConfirm: () => Promise<unknown>;
}) {
  const confirm = async () => {
    await props.onConfirm();
    props.onOpenChange(false);
  };
  return (
    <AlertDialog open={props.open} onOpenChange={props.onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{props.title}</AlertDialogTitle>
          {props.description !== undefined && (
            <AlertDialogDescription>{props.description}</AlertDialogDescription>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <BusyButton
            variant="destructive"
            onAction={confirm}
            onError={(error) => toast.error(errorMessage(error))}
          >
            {props.confirmLabel}
          </BusyButton>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
