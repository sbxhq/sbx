import type { RepositoryDetails } from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import { Tray, TrayRowText } from "@sbx/ui/components/tray";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { useConnections } from "../connections/use-connections.ts";
import { runApi } from "../shared/run-api.ts";
import { RowMessage } from "../shared/row-message.tsx";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { SettingControl } from "../shared/setting-control.tsx";
import { SettingLabel } from "../shared/setting-label.tsx";
import { SettingRow } from "../shared/setting-row.tsx";
import { SettingSelect } from "../shared/setting-select.tsx";
import { SkeletonRows } from "../shared/skeleton-rows.tsx";
import { repositoriesQuery } from "./use-repositories.ts";
import { useSlug } from "../organizations/use-slug.ts";

/** Only providers the team connected; with none, the way to connect one. */
export function RunsOn(props: { repository: RepositoryDetails }) {
  const slug = useSlug();
  const queryClient = useQueryClient();
  const connections = useConnections();
  const changeConnection = useMutation({
    mutationFn: (connectionId: RepositoryDetails["connectionId"]) =>
      runApi((client) =>
        client.repository.changeConnection({
          params: { repositoryId: props.repository.id },
          payload: { connectionId },
        }),
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: repositoriesQuery.queryKey }),
    onError: (error) => toast.error(`Couldn't change it: ${errorMessage(error)}`),
  });
  const providerChoices = (connections.data ?? []).map((each) => ({
    value: String(each.id),
    label: each.providerName,
  }));
  return (
    <Section>
      <SectionHeader title="Where it runs" />
      <Tray render={<div />}>
        {connections.isPending && (
          <SkeletonRows>
            <TrayRowText title="Runs on" />
          </SkeletonRows>
        )}
        {connections.data?.length === 0 && (
          <RowMessage title="Connect a provider first">
            <Button
              variant="outline"
              nativeButton={false}
              render={
                <Link to="/$slug/settings/$section" params={{ slug, section: "providers" }} />
              }
            >
              Open providers
            </Button>
          </RowMessage>
        )}
        {providerChoices.length > 0 && (
          <SettingRow>
            <SettingLabel label="Runs on" htmlFor="setup-runs-on" />
            <SettingControl>
              <SettingSelect
                id="setup-runs-on"
                items={providerChoices}
                value={String(changeConnection.variables ?? props.repository.connectionId ?? "")}
                placeholder="Pick a provider"
                disabled={changeConnection.isPending}
                onChange={(value) => {
                  const picked = connections.data?.find((each) => each.id === value);
                  if (picked !== undefined) changeConnection.mutate(picked.id);
                }}
              />
            </SettingControl>
          </SettingRow>
        )}
      </Tray>
    </Section>
  );
}
