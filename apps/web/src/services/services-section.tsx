import type { ServiceAccountDetails, ServiceDetails } from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import { Button } from "@sbx/ui/components/button";
import { Spinner } from "@sbx/ui/components/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@sbx/ui/components/table";
import { useState } from "react";

import { errorMessage } from "../account/auth-client.ts";
import { ServiceAccountDialog } from "./service-account-dialog.tsx";
import { serviceAccountStatusOf } from "./service-account-status.ts";
import { ServiceAccountStatusBadge } from "./service-account-status-badge.tsx";
import { useServiceAccounts } from "./use-service-accounts.ts";
import { useServices } from "./use-services.ts";

export function ServicesSection() {
  const offeredServices = useServices();
  const serviceAccounts = useServiceAccounts();
  const [openService, setOpenService] = useState<ServiceDetails | null>(null);

  if (offeredServices.isPending || serviceAccounts.isPending) return <Spinner />;
  if (offeredServices.isError) return <LoadFailure error={offeredServices.error} />;
  if (serviceAccounts.isError) return <LoadFailure error={serviceAccounts.error} />;
  const accountOf = (serviceDetails: ServiceDetails): ServiceAccountDetails | null =>
    serviceAccounts.data.find((serviceAccount) => serviceAccount.serviceId === serviceDetails.id) ??
    null;
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        sbx makes each sandbox its own resources at these services, with the organization's key, so
        a sandbox's setup never touches another's data.
      </p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Service</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {offeredServices.data.map((offeredService) => {
            const serviceAccount = accountOf(offeredService);
            let actionLabel = "Add";
            if (serviceAccount !== null) actionLabel = "Manage";
            return (
              <TableRow key={offeredService.id}>
                <TableCell>{offeredService.name}</TableCell>
                <TableCell>
                  <ServiceAccountStatusBadge status={serviceAccountStatusOf(serviceAccount)} />
                </TableCell>
                <TableCell className="text-right">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setOpenService(offeredService)}
                  >
                    {actionLabel}
                  </Button>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {openService !== null && (
        <ServiceAccountDialog
          key={openService.id}
          service={openService}
          onOpenChange={(open) => {
            if (!open) setOpenService(null);
          }}
        />
      )}
    </div>
  );
}

function LoadFailure(props: { readonly error: Error }) {
  return (
    <Alert variant="destructive">
      <AlertTitle>Could not load services</AlertTitle>
      <AlertDescription>{errorMessage(props.error)}</AlertDescription>
    </Alert>
  );
}
