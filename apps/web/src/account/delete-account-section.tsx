import { Button } from "@sbx/ui/components/button";
import { Tray, TrayRow, TrayRowText } from "@sbx/ui/components/tray";
import { useState } from "react";

import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { DeleteAccountDialog } from "./delete-account-dialog.tsx";

/** The last section of the profile: deleting the account, which asks again by email. */
export function DeleteAccountSection(props: { email: string }) {
  const [deleting, setDeleting] = useState(false);
  return (
    <Section>
      <SectionHeader title="Delete account" />
      <Tray aria-label="Delete account">
        <TrayRow className="flex-wrap">
          <TrayRowText title="Delete your account and its data" className="min-w-48 flex-1" />
          <Button variant="destructive" onClick={() => setDeleting(true)}>
            Delete account
          </Button>
        </TrayRow>
      </Tray>
      <DeleteAccountDialog open={deleting} onOpenChange={setDeleting} email={props.email} />
    </Section>
  );
}
