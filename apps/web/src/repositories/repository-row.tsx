import type { RepositoryDetails } from "@sbx/contract";
import { Badge } from "@sbx/ui/components/badge";
import { DropdownMenuItem, DropdownMenuSeparator } from "@sbx/ui/components/dropdown-menu";
import { TableCell, TableRow } from "@sbx/ui/components/table";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { FileCodeIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { useConnections } from "../connections/use-connections.ts";
import { RowActions } from "../people/row-actions.tsx";
import { runApi } from "../shared/api.ts";
import { ConfirmDialog } from "../shared/confirm-dialog.tsx";

function RecipeSaved(props: { recipeSavedAt: Date | null }) {
  if (props.recipeSavedAt === null) return <Badge variant="outline">Not written</Badge>;
  return <>Saved {props.recipeSavedAt.toLocaleString(undefined, { dateStyle: "medium" })}</>;
}

export function RepositoryRow(props: { repository: RepositoryDetails }) {
  const { repository } = props;
  const fullName = `${repository.owner}/${repository.name}`;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const connections = useConnections();
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const removeRepository = useMutation({
    mutationFn: () =>
      runApi((client) => client.repository.remove({ params: { repositoryId: repository.id } })),
    onSuccess: () => {
      toast.success(`${fullName} removed`);
      setConfirmingRemove(false);
      return queryClient.invalidateQueries({ queryKey: ["repositories"] });
    },
    onError: (error) => toast.error(`Could not remove ${fullName}: ${errorMessage(error)}`),
  });
  const runsOn =
    connections.data?.find(
      (organizationConnection) => organizationConnection.id === repository.connectionId,
    )?.providerName ?? "Not connected";

  return (
    <TableRow>
      <TableCell>
        <div className="flex items-center gap-2">
          <Link
            to="/repositories/$repositoryId"
            params={{ repositoryId: repository.id }}
            className="font-medium underline-offset-4 hover:underline"
          >
            {fullName}
          </Link>
          {repository.private === true && repository.githubInstallationId === null && (
            <Badge variant="destructive">App can&apos;t reach it</Badge>
          )}
        </div>
      </TableCell>
      <TableCell>{repository.defaultBranch}</TableCell>
      <TableCell>{runsOn}</TableCell>
      <TableCell>
        <RecipeSaved recipeSavedAt={repository.recipeSavedAt} />
      </TableCell>
      <TableCell className="text-right">
        <RowActions label={`Actions for ${fullName}`}>
          <DropdownMenuItem
            onClick={() =>
              navigate({
                to: "/repositories/$repositoryId",
                params: { repositoryId: repository.id },
              })
            }
          >
            <FileCodeIcon />
            Edit recipe
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => setConfirmingRemove(true)}>
            <Trash2Icon />
            Remove
          </DropdownMenuItem>
        </RowActions>
        <ConfirmDialog
          open={confirmingRemove}
          onOpenChange={setConfirmingRemove}
          title={`Remove ${fullName}?`}
          description="Its recipe is removed with it. The repository on GitHub isn't touched."
          confirmLabel="Remove"
          pending={removeRepository.isPending}
          onConfirm={() => removeRepository.mutate()}
        />
      </TableCell>
    </TableRow>
  );
}
