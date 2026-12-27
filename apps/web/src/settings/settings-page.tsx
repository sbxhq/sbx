import { useState } from "react";

import { ProfileSection } from "../account/profile-section.tsx";
import { CodingAgentsSection } from "../agents/coding-agents-section.tsx";
import { BillingSection } from "../billing/billing-section.tsx";
import { ProvidersSection } from "../connections/providers-section.tsx";
import { GeneralSection } from "../organizations/general-section.tsx";
import { PeopleSection } from "../people/people-section.tsx";
import { ServicesSection } from "../services/services-section.tsx";
import { PageHeader } from "../shared/page-header.tsx";
import { PageActions } from "../shared/page-actions.tsx";
import { PageTitle } from "../shared/page-title.tsx";
import { PageTitleBar } from "../shared/page-title-bar.tsx";
import { PageMain } from "../shared/page-main.tsx";
import { HeaderActionsSlot } from "./header-actions-slot.ts";
import { labelOf, type SettingsSection } from "./settings-sections.ts";

function SectionBody(props: { section: SettingsSection }) {
  switch (props.section) {
    case "general":
      return <GeneralSection />;
    case "providers":
      return <ProvidersSection />;
    case "services":
      return <ServicesSection />;
    case "people":
      return <PeopleSection />;
    case "billing":
      return <BillingSection />;
    case "profile":
      return <ProfileSection />;
    case "coding-agents":
      return <CodingAgentsSection />;
  }
}

/**
 * A page, not a dialog: the heading is the section's name alone, since the sidebar says where it
 * sits, and the section's trays start under it on the same left edge as every page. A section puts
 * its main action in the header with `HeaderActions`.
 */
export function SettingsPage(props: { section: SettingsSection }) {
  const [actionsSlot, setActionsSlot] = useState<HTMLElement | null>(null);
  return (
    <>
      <PageHeader>
        <PageTitleBar>
          <PageTitle title={labelOf(props.section)} />
          <PageActions>
            <span ref={setActionsSlot} className="flex items-center gap-2" />
          </PageActions>
        </PageTitleBar>
      </PageHeader>
      <PageMain>
        <HeaderActionsSlot value={actionsSlot}>
          <SectionBody key={props.section} section={props.section} />
        </HeaderActionsSlot>
      </PageMain>
    </>
  );
}
