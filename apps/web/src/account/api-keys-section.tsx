import { DropdownMenuItem } from "@sbx/ui/components/dropdown-menu";
import {
  Tray,
  TrayRow,
  TrayRowDetail,
  TrayRowState,
  TrayRowText,
  TrayRowTitle,
} from "@sbx/ui/components/tray";
import { useQueryClient } from "@tanstack/react-query";
import { Trash2Icon } from "lucide-react";
import { useState } from "react";

import { ConfirmDialog } from "../shared/confirm-dialog.tsx";
import { CopyButton } from "../shared/copy-button.tsx";
import { relativeTime } from "../shared/relative-time.ts";
import { RetryButton } from "../shared/retry-button.tsx";
import { RowMenu } from "../shared/row-menu.tsx";
import { RowMessage } from "../shared/row-message.tsx";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { SkeletonRows } from "../shared/skeleton-rows.tsx";
import { useNow } from "../shared/use-now.ts";
import { errorMessage } from "./auth-client.ts";
import { apiKeysQuery, deleteApiKey, useApiKeys } from "./use-api-keys.ts";

/** Past this length a machine's name keeps its start and its last characters, as `box-node-7931…67f3`. */
const SHORT_NAME_LENGTH = 24;

const shortNameOf = (name: string) => {
  if (name.length <= SHORT_NAME_LENGTH) return name;
  return `${name.slice(0, SHORT_NAME_LENGTH - 6)}…${name.slice(-4)}`;
};

/**
 * The machines where your sbx CLI is signed in, by name: each `sbx login` makes a key that acts as
 * you, never shown again. Signing one out deletes its key.
 */
export function ApiKeysSection() {
  const queryClient = useQueryClient();
  const apiKeys = useApiKeys();
  const now = useNow(false);
  const [revoking, setRevoking] = useState<{ id: string; name: string } | null>(null);
  const login = `sbx login ${window.location.origin}`;
  return (
    <Section>
      <SectionHeader title="CLI sign-ins" />
      <Tray aria-label="CLI sign-ins">
        {apiKeys.isPending && (
          <SkeletonRows>
            <TrayRowText title="batuhan-macbook" className="flex-1" />
            <TrayRowState>Used yesterday</TrayRowState>
          </SkeletonRows>
        )}
        {apiKeys.isError && (
          <RowMessage
            alert
            title="Couldn't load your sign-ins"
            detail={errorMessage(apiKeys.error)}
          >
            <RetryButton onRetry={() => apiKeys.refetch()} />
          </RowMessage>
        )}
        {apiKeys.data?.apiKeys.length === 0 && (
          <TrayRow className="flex-wrap">
            <TrayRowText title="The CLI isn't signed in anywhere" className="min-w-48 flex-1">
              <TrayRowDetail>
                Run <code className="font-mono">{login}</code> in a terminal.
              </TrayRowDetail>
            </TrayRowText>
            <CopyButton value={login} />
          </TrayRow>
        )}
        {apiKeys.data?.apiKeys.map((apiKey) => {
          const name = apiKey.name ?? "A machine";
          let lastUsed = "Not used yet";
          if (apiKey.lastRequest !== null)
            lastUsed = `Used ${relativeTime(apiKey.lastRequest, now)}`;
          return (
            <TrayRow key={apiKey.id}>
              <TrayRowText className="flex-1">
                <TrayRowTitle>
                  <span title={name}>{shortNameOf(name)}</span>
                </TrayRowTitle>
              </TrayRowText>
              <TrayRowState>{lastUsed}</TrayRowState>
              <RowMenu label={name}>
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => setRevoking({ id: apiKey.id, name })}
                >
                  <Trash2Icon aria-hidden="true" />
                  Revoke
                </DropdownMenuItem>
              </RowMenu>
            </TrayRow>
          );
        })}
      </Tray>
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => {
          if (!open) setRevoking(null);
        }}
        title={`Revoke ${shortNameOf(revoking?.name ?? "this machine")}?`}
        description="That CLI stops working right away."
        confirmLabel="Revoke"
        onConfirm={async () => {
          if (revoking === null) return;
          await deleteApiKey(revoking.id);
          await queryClient.invalidateQueries({ queryKey: apiKeysQuery.queryKey });
        }}
      />
    </Section>
  );
}
