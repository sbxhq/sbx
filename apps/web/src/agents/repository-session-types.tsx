import type { RepositoryId } from "@sbx/contract";
import {
  Tray,
  TrayRow,
  TrayRowDetail,
  TrayRowMark,
  TrayRowText,
  TrayRowTitle,
} from "@sbx/ui/components/tray";

import { CopyButton } from "../shared/copy-button.tsx";
import { Logo } from "../shared/logo.tsx";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { useAgentAccounts } from "./use-agent-accounts.ts";
import { useAgentVendors } from "./use-agent-vendors.ts";

/**
 * The repository's session type at each connected agent that needs one added at the vendor, so a
 * repository added after connecting shows what to add where it was added. Nothing without one.
 */
export function RepositorySessionTypes(props: { repositoryId: RepositoryId }) {
  const vendors = useAgentVendors();
  const accounts = useAgentAccounts();
  const sessionTypesToAdd = (accounts.data ?? []).flatMap((account) => {
    const vendor = vendors.data?.find((each) => each.id === account.vendorId);
    if (vendor === undefined || vendor.sessionTypeStep === null) return [];
    const sessionType = account.sessionTypes.find(
      (each) => each.repositoryId === props.repositoryId,
    );
    if (sessionType === undefined) return [];
    return [{ vendor, sessionType }];
  });
  if (sessionTypesToAdd.length === 0) return null;
  return (
    <Section>
      <SectionHeader title="Coding agents" />
      <Tray aria-label="Coding agents">
        {sessionTypesToAdd.map(({ vendor, sessionType }) => (
          <TrayRow key={vendor.id}>
            <TrayRowMark>
              <Logo id={vendor.id} />
            </TrayRowMark>
            <TrayRowText className="flex-1">
              <TrayRowTitle mono>
                <code>{sessionType.name}</code>
              </TrayRowTitle>
              <TrayRowDetail>{`Add to ${vendor.sessionTypeLabel.toLowerCase()} in ${vendor.name}`}</TrayRowDetail>
            </TrayRowText>
            <CopyButton value={sessionType.name} />
          </TrayRow>
        ))}
      </Tray>
    </Section>
  );
}
