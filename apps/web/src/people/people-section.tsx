import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import { Spinner } from "@sbx/ui/components/spinner";

import { errorMessage } from "../account/auth-client.ts";
import { useCurrentAccount } from "../account/use-current-account.ts";
import { PeopleCard } from "./people-card.tsx";
import { PersonalOrganizationCard } from "./personal-organization-card.tsx";

export function PeopleSection() {
  const currentAccount = useCurrentAccount();
  if (currentAccount.isPending) return <Spinner />;
  if (currentAccount.isError) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Could not load your organization</AlertTitle>
        <AlertDescription>{errorMessage(currentAccount.error)}</AlertDescription>
      </Alert>
    );
  }
  if (currentAccount.data.currentOrganization.personal) return <PersonalOrganizationCard />;
  return <PeopleCard organizationId={currentAccount.data.currentOrganization.id} />;
}
