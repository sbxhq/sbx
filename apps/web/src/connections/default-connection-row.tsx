import type { ConnectionDetails } from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { useAllows } from "../account/use-allows.ts";
import { runApi } from "../shared/run-api.ts";
import { RowMessage } from "../shared/row-message.tsx";
import { SettingControl } from "../shared/setting-control.tsx";
import { SettingLabel } from "../shared/setting-label.tsx";
import { SettingRow } from "../shared/setting-row.tsx";
import { SettingSelect } from "../shared/setting-select.tsx";
import { connectionsQuery, useConnections } from "./use-connections.ts";
import { useSlug } from "../organizations/use-slug.ts";

/** Where an agent's sandbox runs when sbx doesn't know its repository. */
export function DefaultConnectionRow() {
  const slug = useSlug();
  const queryClient = useQueryClient();
  const connections = useConnections();
  const manage = useAllows("manageConnections");
  const setDefaultConnection = useMutation({
    mutationFn: (connectionId: ConnectionDetails["id"]) =>
      runApi((client) => client.connection.setDefaultConnection({ params: { connectionId } })),
    onSettled: () => queryClient.invalidateQueries({ queryKey: connectionsQuery.queryKey }),
    onError: (error) => toast.error(`Couldn't change it: ${errorMessage(error)}`),
  });
  if (connections.data?.length === 0) {
    return (
      <RowMessage title="Connect a provider first">
        <Button
          variant="outline"
          nativeButton={false}
          render={<Link to="/$slug/settings/$section" params={{ slug, section: "providers" }} />}
        >
          Open providers
        </Button>
      </RowMessage>
    );
  }
  const current = connections.data?.find((connection) => connection.isDefault);
  return (
    <SettingRow>
      <SettingLabel label="Agent sandboxes run on" htmlFor="default-connection" />
      <SettingControl>
        <SettingSelect
          id="default-connection"
          items={(connections.data ?? []).map((connection) => ({
            value: String(connection.id),
            label: connection.providerName,
          }))}
          value={String(setDefaultConnection.variables ?? current?.id ?? "")}
          disabled={!manage.allowed || setDefaultConnection.isPending}
          onChange={(value) => {
            const picked = connections.data?.find((connection) => connection.id === value);
            if (picked !== undefined) setDefaultConnection.mutate(picked.id);
          }}
        />
      </SettingControl>
    </SettingRow>
  );
}
