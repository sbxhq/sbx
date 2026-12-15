import { apiKeyClient } from "@better-auth/api-key/client";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import { Button } from "@sbx/ui/components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@sbx/ui/components/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@sbx/ui/components/item";
import { Spinner } from "@sbx/ui/components/spinner";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRoundIcon } from "lucide-react";
import { createAuthClient } from "better-auth/react";
import { useState } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "../shared/confirm-dialog.tsx";
import { authCall, errorMessage } from "./auth-client.ts";

// Its own client: with this plugin, Better Auth's types can't be named in an export's declaration.
const apiKeyAuthClient = createAuthClient({ plugins: [apiKeyClient()] });

const API_KEYS_KEY = ["api-keys"];

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

const lastUsedOf = (lastRequest: Date | null) => {
  if (lastRequest === null) return "never used";
  return `last used ${dateFormat.format(lastRequest)}`;
};

export function ApiKeys() {
  const queryClient = useQueryClient();
  const apiKeys = useQuery({
    queryKey: API_KEYS_KEY,
    queryFn: () => authCall(apiKeyAuthClient.apiKey.list()),
  });
  const [revoking, setRevoking] = useState<{ id: string; name: string } | null>(null);
  const revokeApiKey = useMutation({
    mutationFn: (keyId: string) => authCall(apiKeyAuthClient.apiKey.delete({ keyId })),
    onSuccess: () => {
      setRevoking(null);
      toast.success("API key revoked");
      return queryClient.invalidateQueries({ queryKey: API_KEYS_KEY });
    },
    onError: (error) => toast.error(`Could not revoke the key: ${errorMessage(error)}`),
  });

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-medium">API keys</h3>
        <p className="text-muted-foreground">
          <code>sbx login</code> makes one for each machine it signs in. Whatever holds a key acts
          as you, so revoke any you don't recognize.
        </p>
      </div>
      {apiKeys.isPending && <Spinner />}
      {apiKeys.isError && (
        <Alert variant="destructive">
          <AlertTitle>Could not load your API keys</AlertTitle>
          <AlertDescription>{errorMessage(apiKeys.error)}</AlertDescription>
        </Alert>
      )}
      {apiKeys.data?.apiKeys.length === 0 && (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <KeyRoundIcon />
            </EmptyMedia>
            <EmptyTitle>No API keys</EmptyTitle>
            <EmptyDescription>
              Sign the CLI in with <code>sbx login {window.location.origin}</code>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {apiKeys.data !== undefined && apiKeys.data.apiKeys.length > 0 && (
        <ItemGroup>
          {apiKeys.data.apiKeys.map((apiKey) => {
            const name = apiKey.name ?? "Unnamed key";
            return (
              <Item key={apiKey.id} variant="outline">
                <ItemMedia variant="icon">
                  <KeyRoundIcon />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{name}</ItemTitle>
                  <ItemDescription>
                    {apiKey.start ?? ""}… · created {dateFormat.format(apiKey.createdAt)} ·{" "}
                    {lastUsedOf(apiKey.lastRequest)}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setRevoking({ id: apiKey.id, name })}
                  >
                    Revoke
                  </Button>
                </ItemActions>
              </Item>
            );
          })}
        </ItemGroup>
      )}
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => {
          if (!open) setRevoking(null);
        }}
        title={`Revoke ${revoking?.name ?? "the key"}?`}
        description="The CLI or script that uses it stops working at once. Sign it in again with sbx login."
        confirmLabel="Revoke"
        pending={revokeApiKey.isPending}
        onConfirm={() => {
          if (revoking !== null) revokeApiKey.mutate(revoking.id);
        }}
      />
    </div>
  );
}
