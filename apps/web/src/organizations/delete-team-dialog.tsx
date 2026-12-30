import type { OrganizationId } from "@sbx/contract";
import { toast } from "sonner";

import { runApi } from "../shared/run-api.ts";
import { TypeNameDialog } from "../shared/type-name-dialog.tsx";
import { useOpenOwnOrganization } from "./use-open-own-organization.ts";

/**
 * Deletes the team once its name is typed, since nothing in it comes back. The person moves to
 * their own workspace while the team empties.
 */
export function DeleteTeamDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  organizationId: OrganizationId;
  name: string;
  /** When a canceled plan would still run to: deleting the team ends it now. */
  paidUntil: Date | null;
}) {
  const openOwnOrganization = useOpenOwnOrganization();
  let description = "Everything in it is gone for good.";
  if (props.paidUntil !== null) {
    description += ` Its plan ends today, not ${props.paidUntil.toLocaleDateString(undefined, { day: "numeric", month: "long" })}.`;
  }
  return (
    <TypeNameDialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      name={props.name}
      title={`Delete ${props.name}`}
      description={description}
      confirmLabel="Delete team"
      onConfirm={async () => {
        await runApi((client) =>
          client.organization.deleteTeam({ params: { organizationId: props.organizationId } }),
        );
        // Opening another organization drops what was cached of the team.
        await openOwnOrganization();
        toast.success(`${props.name} was deleted`);
      }}
    />
  );
}
