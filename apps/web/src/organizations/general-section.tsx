import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@sbx/ui/components/input-group";
import { Tray } from "@sbx/ui/components/tray";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckIcon } from "lucide-react";
import type * as React from "react";
import { useRef, useState } from "react";
import { toast } from "sonner";

import { authCall, authClient, errorMessage } from "../account/auth-client.ts";
import { useAllows } from "../account/use-allows.ts";
import { currentAccountQuery, useCurrentAccount } from "../account/use-current-account.ts";
import { DefaultConnectionRow } from "../connections/default-connection-row.tsx";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { SettingControl } from "../shared/setting-control.tsx";
import { SettingLabel } from "../shared/setting-label.tsx";
import { SettingRow } from "../shared/setting-row.tsx";

/** The team's own settings: its name, and where its agents' sandboxes without a repository run. */
export function GeneralSection() {
  const currentAccount = useCurrentAccount();
  const organization = currentAccount.data?.currentOrganization;
  return (
    <Section>
      <SectionHeader title="General" hideTitle />
      <Tray render={<div />} aria-label="General">
        {/* A personal workspace is named after its person, who renames it in Profile. */}
        {organization !== undefined && !organization.personal && (
          <TeamNameRow key={organization.id} id={organization.id} name={organization.name} />
        )}
        <DefaultConnectionRow />
      </Tray>
    </Section>
  );
}

function TeamNameRow(props: { id: string; name: string }) {
  const queryClient = useQueryClient();
  const renameTeam = useAllows("renameTeam");
  const [name, setName] = useState(props.name);
  const [saved, setSaved] = useState(false);
  const saveName = useMutation({
    mutationFn: (newName: string) =>
      authCall(
        authClient.organization.update({ organizationId: props.id, data: { name: newName } }),
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: currentAccountQuery.queryKey });
      setSaved(true);
    },
    onError: (error) => {
      setName(props.name);
      toast.error(`Couldn't rename the team: ${errorMessage(error)}`);
    },
  });
  // Escape blurs too; this keeps that blur from saving what it put back.
  const cancelled = useRef(false);
  const commit = () => {
    if (cancelled.current) {
      cancelled.current = false;
      setName(props.name);
      return;
    }
    const trimmed = name.trim();
    if (trimmed === "" || trimmed === props.name) {
      setName(props.name);
      return;
    }
    setName(trimmed);
    saveName.mutate(trimmed);
  };
  let state: React.ReactNode = null;
  if (saveName.isPending) state = "Saving…";
  if (saved && !saveName.isPending) {
    state = (
      <>
        <CheckIcon aria-hidden="true" />
        Saved
      </>
    );
  }
  return (
    <SettingRow>
      <SettingLabel label="Name" htmlFor="team-name" />
      <SettingControl>
        <InputGroup className="w-full">
          <InputGroupInput
            id="team-name"
            value={name}
            disabled={!renameTeam.allowed}
            onChange={(event) => {
              setName(event.target.value);
              setSaved(false);
            }}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
              if (event.key === "Escape") {
                cancelled.current = true;
                event.currentTarget.blur();
              }
            }}
          />
          <InputGroupAddon align="inline-end">
            <InputGroupText aria-live="polite">{state}</InputGroupText>
          </InputGroupAddon>
        </InputGroup>
      </SettingControl>
    </SettingRow>
  );
}
