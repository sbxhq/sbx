import type { ServiceAccountDetails, ServiceDetails } from "@sbx/contract";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@sbx/ui/components/dialog";

import { ServiceAccountForm } from "./service-account-form.tsx";

/** Connects a service, or edits an account, in a dialog. */
export function ServiceAccountDialog(props: {
  service: ServiceDetails;
  serviceAccount: ServiceAccountDetails | null;
  onOpenChange: (open: boolean) => void;
}) {
  let title = `Connect ${props.service.name}`;
  if (props.serviceAccount !== null) title = props.service.name;
  return (
    <Dialog open onOpenChange={props.onOpenChange}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <ServiceAccountForm
          service={props.service}
          serviceAccount={props.serviceAccount}
          footer="dialog"
          onDone={() => props.onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}
