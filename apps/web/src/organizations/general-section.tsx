import type { OrganizationId } from "@sbx/contract";
import { Tray } from "@sbx/ui/components/tray";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Fragment } from "react";

import { authCall, authClient } from "../account/auth-client.ts";
import { useAllows } from "../account/use-allows.ts";
import { currentAccountQuery, useCurrentAccount } from "../account/use-current-account.ts";
import { DefaultConnectionRow } from "../connections/default-connection-row.tsx";
import { SavingInput } from "../shared/saving-input.tsx";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { SettingControl } from "../shared/setting-control.tsx";
import { SettingLabel } from "../shared/setting-label.tsx";
import { SettingRow } from "../shared/setting-row.tsx";
import { SlugInput } from "./slug-input.tsx";
import { TeamDangerZone } from "./team-danger-zone.tsx";

/**
 * The organization's own settings: its name, its slug (the first part of its pages' paths), where
 * its agents' sandboxes without a repository run, and for a team, leaving or deleting it.
 */
export function GeneralSection() {
  const currentAccount = useCurrentAccount();
  const organization = currentAccount.data?.currentOrganization;
  return (
    <>
      <Section>
        <SectionHeader title="General" hideTitle />
        <Tray render={<div />} aria-label="General">
          {organization !== undefined && (
            <Fragment key={organization.id}>
              <NameRow
                id={organization.id}
                name={organization.name}
                personal={organization.personal}
              />
              <SlugRow id={organization.id} slug={organization.slug} />
            </Fragment>
          )}
          <DefaultConnectionRow />
        </Tray>
      </Section>
      {currentAccount.data !== undefined && !currentAccount.data.currentOrganization.personal && (
        <TeamDangerZone
          key={currentAccount.data.currentOrganization.id}
          organizationId={currentAccount.data.currentOrganization.id}
          name={currentAccount.data.currentOrganization.name}
          role={currentAccount.data.role}
          userId={currentAccount.data.user.id}
        />
      )}
    </>
  );
}

function NameRow(props: { id: OrganizationId; name: string; personal: boolean }) {
  const queryClient = useQueryClient();
  const renameTeam = useAllows("renameTeam");
  const saveName = useMutation({
    mutationFn: (newName: string) =>
      authCall(
        authClient.organization.update({ organizationId: props.id, data: { name: newName } }),
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: currentAccountQuery.queryKey }),
  });
  let label = "Team name";
  if (props.personal) label = "Workspace name";
  return (
    <SettingRow>
      <SettingLabel label={label} htmlFor="organization-name" />
      <SettingControl>
        <SavingInput
          id="organization-name"
          value={props.name}
          disabled={!renameTeam.allowed}
          onSave={saveName.mutateAsync}
        />
      </SettingControl>
    </SettingRow>
  );
}

function SlugRow(props: { id: OrganizationId; slug: string }) {
  const changeSlug = useAllows("changeSlug");
  let note: string | undefined;
  if (!changeSlug.allowed) note = changeSlug.whoMayChangeThis;
  return (
    <SettingRow>
      <SettingLabel label="Slug" htmlFor="organization-slug">
        {note}
      </SettingLabel>
      <SettingControl>
        <SlugInput
          id="organization-slug"
          organizationId={props.id}
          slug={props.slug}
          disabled={!changeSlug.allowed}
        />
      </SettingControl>
    </SettingRow>
  );
}
