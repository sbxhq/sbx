import { Avatar, AvatarFallback } from "@sbx/ui/components/avatar";
import { Badge } from "@sbx/ui/components/badge";
import { DropdownMenuItem } from "@sbx/ui/components/dropdown-menu";
import { TableCell, TableRow } from "@sbx/ui/components/table";
import { MailIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { ConfirmDialog } from "../shared/confirm-dialog.tsx";
import type { Invitation } from "./people-types.ts";
import { RowActions } from "./row-actions.tsx";

export function InvitationRow(props: {
  invitation: Invitation;
  cancelling: boolean;
  onCancel: (done: () => void) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  return (
    <TableRow>
      <TableCell>
        <div className="flex items-center gap-2 text-muted-foreground">
          <Avatar size="sm">
            <AvatarFallback>
              <MailIcon className="size-3.5" />
            </AvatarFallback>
          </Avatar>
          Not joined yet
        </div>
      </TableCell>
      <TableCell>{props.invitation.email}</TableCell>
      <TableCell>
        <Badge variant="secondary">
          Invited until {new Date(props.invitation.expiresAt).toLocaleDateString()}
        </Badge>
      </TableCell>
      <TableCell className="text-right">
        <RowActions label={`Actions for ${props.invitation.email}`}>
          <DropdownMenuItem variant="destructive" onClick={() => setConfirming(true)}>
            <XIcon />
            Cancel invitation
          </DropdownMenuItem>
        </RowActions>
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title={`Cancel the invitation to ${props.invitation.email}?`}
          description="The link in their email stops working. You can send a new invitation later."
          confirmLabel="Cancel invitation"
          cancelLabel="Keep it"
          pending={props.cancelling}
          onConfirm={() => props.onCancel(() => setConfirming(false))}
        />
      </TableCell>
    </TableRow>
  );
}
