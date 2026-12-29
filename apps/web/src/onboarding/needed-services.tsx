import { KeyStatuses, type ServiceAccountDetails, type ServiceDetails } from "@sbx/contract";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@sbx/ui/components/collapsible";
import { StatusDot } from "@sbx/ui/components/status-dot";
import { Text } from "@sbx/ui/components/text";
import { Tray, TrayRow, TrayRowLink, TrayRowMark, TrayRowText } from "@sbx/ui/components/tray";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { useAllows } from "../account/use-allows.ts";
import { ServiceAccountForm } from "../services/service-account-form.tsx";
import { serviceAccountStatusOf } from "../services/service-account-status-of.ts";
import { Logo } from "../shared/logo.tsx";

type NeededService = {
  service: ServiceDetails;
  serviceAccount: ServiceAccountDetails | null;
};

/**
 * Every service the recipe names, connected or not, so the person sees all the keys they need
 * before they start. Connecting one keeps its row, checked, and the agent waits for the rest.
 */
export function NeededServices(props: { neededServices: ReadonlyArray<NeededService> }) {
  const manage = useAllows("manageServiceAccounts");
  return (
    <div className="grid gap-3">
      <Text role="status" className="flex items-center gap-2">
        <StatusDot tone="progress" />
        Your agent waits for these.
      </Text>
      <Tray aria-label="Services your app uses">
        {props.neededServices.map(({ service, serviceAccount }) => (
          <NeededServiceRow
            key={service.id}
            service={service}
            serviceAccount={serviceAccount}
            canConnect={manage.allowed}
          />
        ))}
      </Tray>
      {!manage.allowed && <Text variant="note">{manage.whoMay}</Text>}
    </div>
  );
}

/** One service, which opens its form in its row. Rows open apart, so opening one keeps another's key. */
function NeededServiceRow(props: NeededService & { canConnect: boolean }) {
  const { service, serviceAccount } = props;
  const [opened, setOpened] = useState(false);
  const connected = serviceAccount?.keyStatus === KeyStatuses.Accepted;
  const opens = props.canConnect && !connected;
  const open = opened && opens;
  let Chevron = ChevronRightIcon;
  if (open) Chevron = ChevronDownIcon;
  const problem = serviceAccount && serviceAccountStatusOf(serviceAccount);
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpened}
      disabled={!opens}
      render={<TrayRow variant="expandable" />}
    >
      <CollapsibleTrigger
        render={
          <TrayRowLink
            render={<button type="button" />}
            className="text-start disabled:pointer-events-none"
          />
        }
      >
        <span className="flex items-center gap-3">
          <TrayRowMark>
            <Logo id={service.id} />
          </TrayRowMark>
          <TrayRowText className="flex-1" title={service.name} detail={problem?.label} />
          {connected && <CheckIcon aria-label="Connected" className="size-4 shrink-0" />}
          {opens && (
            <Chevron aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          )}
        </span>
      </CollapsibleTrigger>
      {/* The panel unmounts once it has shrunk shut, which forgets the key. */}
      <CollapsibleContent>
        <div className="px-3 pt-1 pb-3">
          <ServiceAccountForm
            service={service}
            serviceAccount={serviceAccount}
            footer="inline"
            onDone={() => setOpened(false)}
          />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
