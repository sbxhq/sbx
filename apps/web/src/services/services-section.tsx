import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import {
  KeyStatuses,
  type ServiceAccountDetails,
  type ServiceDetails,
  ServiceRecipes,
} from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import { DropdownMenuItem, DropdownMenuSeparator } from "@sbx/ui/components/dropdown-menu";
import { StatusDot } from "@sbx/ui/components/status-dot";
import {
  Tray,
  TrayRow,
  TrayRowDetail,
  TrayRowMark,
  TrayRowState,
  TrayRowText,
  TrayRowTitle,
} from "@sbx/ui/components/tray";
import { Text } from "@sbx/ui/components/text";
import { useQueryClient } from "@tanstack/react-query";
import { PencilIcon, Trash2Icon } from "lucide-react";
import type * as React from "react";
import { useState } from "react";

import { Logo } from "../shared/logo.tsx";
import { errorMessage } from "../account/auth-client.ts";
import { useAllows } from "../account/use-allows.ts";
import { Cleanups } from "../dead-letters/cleanups.tsx";
import { useCleanupsLeftBehind } from "../dead-letters/use-cleanups-left-behind.ts";
import { runApi } from "../shared/run-api.ts";
import { ConfirmDialog } from "../shared/confirm-dialog.tsx";
import { RetryButton } from "../shared/retry-button.tsx";
import { RowMenu } from "../shared/row-menu.tsx";
import { RowMessage } from "../shared/row-message.tsx";
import { sandboxCountOf } from "../shared/sandbox-count-of.ts";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { SkeletonRows } from "../shared/skeleton-rows.tsx";
import { ServiceAccountDialog } from "./service-account-dialog.tsx";
import { serviceAccountStatusOf } from "./service-account-status-of.ts";
import { serviceAccountsQuery, useServiceAccounts } from "./use-service-accounts.ts";
import { useServices } from "./use-services.ts";

type Opened = { service: ServiceDetails; serviceAccount: ServiceAccountDetails | null };

/** Every service sbx makes something at for each sandbox: connected ones, then the rest. */
export function ServicesSection() {
  const services = useServices();
  const serviceAccounts = useServiceAccounts();
  const manage = useAllows("manageServiceAccounts");
  const leftBehind = useCleanupsLeftBehind("ServiceAccount");
  const [opened, setOpened] = useState<Opened | null>(null);
  const loadError = services.error ?? serviceAccounts.error;
  const connected = (services.data ?? []).flatMap((service) => {
    const serviceAccount = serviceAccounts.data?.find((each) => each.serviceId === service.id);
    if (serviceAccount === undefined) return [];
    return [{ service, serviceAccount }];
  });
  const offered = (services.data ?? []).filter(
    (service) =>
      serviceAccounts.data !== undefined &&
      !serviceAccounts.data.some((each) => each.serviceId === service.id),
  );
  return (
    <>
      <Section>
        <SectionHeader title="Services" hideTitle />
        <Tray aria-label="Services">
          {(services.isPending || serviceAccounts.isPending) && (
            <SkeletonRows count={4}>
              <TrayRowMark>N</TrayRowMark>
              <TrayRowText title="Service" detail="A database branch per sandbox" />
            </SkeletonRows>
          )}
          {loadError !== null && (
            <RowMessage alert title="Couldn't load services" detail={errorMessage(loadError)}>
              <RetryButton
                onRetry={() => Promise.all([services.refetch(), serviceAccounts.refetch()])}
              />
            </RowMessage>
          )}
          {connected.map(({ service, serviceAccount }) => (
            <AccountRow
              key={service.id}
              service={service}
              serviceAccount={serviceAccount}
              canManage={manage.allowed}
              onEdit={() => setOpened({ service, serviceAccount })}
            />
          ))}
          {offered.map((service) => (
            <TrayRow key={service.id}>
              <TrayRowMark>
                <Logo id={service.id} />
              </TrayRowMark>
              <TrayRowText
                title={service.name}
                detail={ServiceRecipes[service.id].summary}
                className="flex-1"
              />
              {manage.allowed && (
                <Button
                  variant="outline"
                  onClick={() => setOpened({ service, serviceAccount: null })}
                >
                  Connect
                </Button>
              )}
            </TrayRow>
          ))}
        </Tray>
      </Section>
      {opened !== null && (
        <ServiceAccountDialog
          key={opened.service.id}
          service={opened.service}
          serviceAccount={opened.serviceAccount}
          onOpenChange={(open) => {
            if (!open) setOpened(null);
          }}
        />
      )}
      <Cleanups deadLetters={leftBehind} />
    </>
  );
}

/** Where it makes them, by the region's name and never its id; none when it has no settings. */
const whereOf = (serviceAccountDetails: ServiceAccountDetails) =>
  serviceAccountDetails.accountSettings
    .flatMap((definition) => {
      const label = definition.fixed?.find(
        (choice) => choice.value === serviceAccountDetails.settings[definition.name],
      )?.label;
      if (label === undefined) return [];
      return [label];
    })
    .join(" · ");

function AccountRow(props: {
  service: ServiceDetails;
  serviceAccount: ServiceAccountDetails;
  canManage: boolean;
  onEdit: () => void;
}) {
  const { service, serviceAccount } = props;
  const queryClient = useQueryClient();
  const [deleting, setDeleting] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: serviceAccountsQuery.queryKey });
  const problem = serviceAccountStatusOf(serviceAccount);
  let state: React.ReactNode = problem?.label ?? null;
  if (props.canManage && serviceAccount.keyStatus === KeyStatuses.Rejected) {
    state = (
      <Button variant="outline" onClick={props.onEdit}>
        Replace key
      </Button>
    );
  }
  let inUseWhy = `${sandboxCountOf(serviceAccount.sandboxCount)} use it`;
  if (serviceAccount.sandboxCount === 1) inUseWhy = "Used by 1 sandbox";
  if (serviceAccount.sandboxCount === 0) inUseWhy = "A failed cleanup still needs it";
  return (
    <TrayRow>
      <TrayRowMark>
        <Logo id={service.id} />
      </TrayRowMark>
      <TrayRowText className="flex-1">
        <TrayRowTitle>
          <span className="flex items-center gap-2">
            <StatusDot tone={problem?.tone ?? "success"} />
            {service.name}
            <Text variant="aside" className="hidden tabular-nums sm:inline">
              · {sandboxCountOf(serviceAccount.sandboxCount)}
            </Text>
          </span>
        </TrayRowTitle>
        {whereOf(serviceAccount) !== "" && <TrayRowDetail>{whereOf(serviceAccount)}</TrayRowDetail>}
      </TrayRowText>
      {state !== null && <TrayRowState>{state}</TrayRowState>}
      {props.canManage && (
        <RowMenu label={service.name}>
          <DropdownMenuItem onClick={props.onEdit}>
            <PencilIcon aria-hidden="true" />
            Edit
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            disabled={serviceAccount.inUse !== null}
            onClick={() => setDeleting(true)}
          >
            <Trash2Icon aria-hidden="true" />
            <span className="grid">
              Delete
              {serviceAccount.inUse !== null && <Text variant="detail">{inUseWhy}</Text>}
            </span>
          </DropdownMenuItem>
        </RowMenu>
      )}
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${service.name}?`}
        description={`Your ${service.name} account isn't touched.`}
        confirmLabel="Delete"
        onConfirm={() =>
          runApi((client) =>
            client.service.removeAccount({ params: { serviceAccountId: serviceAccount.id } }),
          ).then(() => {
            captureAnalyticsEvent("service removed", { service: service.id });
            return refresh();
          })
        }
      />
    </TrayRow>
  );
}
