import type { RepositoryDetails } from "@sbx/contract";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@sbx/ui/components/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@sbx/ui/components/select";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { useConnections } from "../connections/use-connections.ts";
import { runApi } from "../shared/api.ts";
import { connectionIdOf, connectionItemsOf, NOT_CONNECTED } from "./connection-items.ts";

/** Where the repository runs: connecting it, or moving it, builds its template there. */
export function RunsOnField(props: { readonly repository: RepositoryDetails }) {
  const { repository } = props;
  const queryClient = useQueryClient();
  const connections = useConnections();
  const changeConnection = useMutation({
    mutationFn: (value: string) =>
      runApi((client) =>
        client.repository.changeConnection({
          params: { repositoryId: repository.id },
          payload: { connectionId: connectionIdOf(value) },
        }),
      ),
    onError: (error) => toast.error(`Could not change the connection: ${errorMessage(error)}`),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["repositories"] }),
  });
  const connectionItems = connectionItemsOf(connections.data);

  return (
    <Field orientation="horizontal">
      <FieldContent>
        <FieldLabel htmlFor="runs-on">Runs on</FieldLabel>
        <FieldDescription>
          Its template is built and its sandboxes run on this connection.
        </FieldDescription>
      </FieldContent>
      <Select
        items={connectionItems}
        value={repository.connectionId ?? NOT_CONNECTED}
        disabled={changeConnection.isPending}
        onValueChange={(value) => {
          if (value !== null) changeConnection.mutate(value);
        }}
      >
        <SelectTrigger id="runs-on" className="w-48">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {connectionItems.map((connectionItem) => (
            <SelectItem key={connectionItem.value} value={connectionItem.value}>
              {connectionItem.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}
