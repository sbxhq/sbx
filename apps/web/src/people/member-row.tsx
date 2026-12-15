import { Avatar, AvatarFallback } from "@sbx/ui/components/avatar";
import { Badge } from "@sbx/ui/components/badge";
import { DropdownMenuItem } from "@sbx/ui/components/dropdown-menu";
import { TableCell, TableRow } from "@sbx/ui/components/table";
import { UserMinusIcon } from "lucide-react";
import { useState } from "react";

import { ConfirmDialog } from "../shared/confirm-dialog.tsx";
import { initials } from "../shared/initials.ts";
import type { Member } from "./people-types.ts";
import { RowActions } from "./row-actions.tsx";

export function MemberRow(props: {
  member: Member;
  isYou: boolean;
  removing: boolean;
  onRemove: (done: () => void) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  return (
    <TableRow>
      <TableCell>
        <div className="flex items-center gap-2">
          <Avatar size="sm">
            <AvatarFallback>{initials(props.member.user.name)}</AvatarFallback>
          </Avatar>
          {props.member.user.name}
          {props.isYou && <Badge variant="secondary">You</Badge>}
        </div>
      </TableCell>
      <TableCell>{props.member.user.email}</TableCell>
      <TableCell>
        <Badge variant="outline">Member</Badge>
      </TableCell>
      <TableCell className="text-right">
        {!props.isYou && (
          <RowActions label={`Actions for ${props.member.user.name}`}>
            <DropdownMenuItem variant="destructive" onClick={() => setConfirming(true)}>
              <UserMinusIcon />
              Remove from organization
            </DropdownMenuItem>
          </RowActions>
        )}
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title={`Remove ${props.member.user.name}?`}
          description={`${props.member.user.name} (${props.member.user.email}) loses access to this organization right away. You can invite them again later.`}
          confirmLabel="Remove"
          pending={props.removing}
          onConfirm={() => props.onRemove(() => setConfirming(false))}
        />
      </TableCell>
    </TableRow>
  );
}
