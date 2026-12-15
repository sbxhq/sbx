import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import { Button } from "@sbx/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@sbx/ui/components/card";
import { Spinner } from "@sbx/ui/components/spinner";
import { Link } from "@tanstack/react-router";
import { Users } from "lucide-react";

import { errorMessage } from "./auth-client.ts";
import { useCurrentAccount } from "./use-current-account.ts";

export function AccountCard() {
  const currentAccount = useCurrentAccount();

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {currentAccount.data?.currentOrganization.name ?? "Your organization"}
        </CardTitle>
        <CardDescription>
          {currentAccount.data &&
            `Signed in as ${currentAccount.data.user.name} (${currentAccount.data.user.email})`}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-4">
          {currentAccount.isPending && <Spinner />}
          {currentAccount.isError && (
            <Alert variant="destructive">
              <AlertTitle>Could not load your account</AlertTitle>
              <AlertDescription>{errorMessage(currentAccount.error)}</AlertDescription>
            </Alert>
          )}
          {currentAccount.data?.currentOrganization.personal === false && (
            <div>
              <Button variant="outline" nativeButton={false} render={<Link to="/people" />}>
                <Users />
                People
              </Button>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
