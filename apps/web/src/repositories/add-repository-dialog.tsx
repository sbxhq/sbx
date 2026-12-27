import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@sbx/ui/components/dialog";
import { useNavigate } from "@tanstack/react-router";

import { useConnections } from "../connections/use-connections.ts";
import { RepositoryPicker } from "./repository-picker.tsx";

/** Picks a repository on GitHub, then opens its page, where its setup starts. */
export function AddRepositoryDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const navigate = useNavigate();
  const connections = useConnections();
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent size="xl">
        <DialogHeader>
          <DialogTitle>Add repository</DialogTitle>
        </DialogHeader>
        <RepositoryPicker
          connectionId={connections.data?.[0]?.id ?? null}
          returnPath="/repositories?add=repository"
          onAdded={async (repository) => {
            await navigate({
              to: "/repositories/$repositoryId",
              params: { repositoryId: repository.id },
            });
            props.onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
