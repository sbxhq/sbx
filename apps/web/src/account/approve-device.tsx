import { formatUserCode } from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import { Button } from "@sbx/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@sbx/ui/components/card";
import { Spinner } from "@sbx/ui/components/spinner";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { deviceAuthorizationClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import type * as React from "react";

import { authCall, errorMessage } from "./auth-client.ts";

// Its own client: with this plugin, Better Auth's types can't be named in an export's declaration.
const deviceAuthClient = createAuthClient({ plugins: [deviceAuthorizationClient()] });

/** Reading the code claims it for the signed-in person; approving lets the CLI act as them. */
export function ApproveDevice(props: {
  userCode: string;
  user: { readonly name: string; readonly email: string };
}) {
  const { userCode } = props;
  const deviceRequest = useQuery({
    queryKey: ["device", userCode],
    queryFn: () => authCall(deviceAuthClient.device({ query: { user_code: userCode } })),
    retry: false,
  });
  const approveDevice = useMutation({
    mutationFn: () => authCall(deviceAuthClient.device.approve({ userCode })),
  });
  const denyDevice = useMutation({
    mutationFn: () => authCall(deviceAuthClient.device.deny({ userCode })),
  });

  if (deviceRequest.isPending) return <Spinner />;
  if (deviceRequest.isError) {
    return (
      <Answered title="This code isn't valid" next="enter-another-code">
        It may have expired or been used already. Run <code>sbx login</code> again for a new one.
      </Answered>
    );
  }
  if (approveDevice.isSuccess || deviceRequest.data.status === "approved") {
    return (
      <Answered title="The CLI is signed in" next="see-api-keys">
        Go back to your terminal; you can close this tab.
      </Answered>
    );
  }
  if (denyDevice.isSuccess || deviceRequest.data.status === "denied") {
    return (
      <Answered title="Sign-in denied">
        The terminal's <code>sbx login</code> stops. Run it again if you meant to sign in.
      </Answered>
    );
  }
  const answerError = approveDevice.error ?? denyDevice.error;
  const answering = approveDevice.isPending || denyDevice.isPending;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sign in the sbx CLI?</CardTitle>
        <CardDescription>
          A terminal asks to act as {props.user.name} ({props.user.email}) in sbx. Approve only if
          it shows this code:
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-4">
          <p className="text-center font-mono text-2xl font-semibold tracking-widest">
            {formatUserCode(userCode)}
          </p>
          {answerError && (
            <Alert variant="destructive">
              <AlertTitle>Could not answer the sign-in</AlertTitle>
              <AlertDescription>{errorMessage(answerError)}</AlertDescription>
            </Alert>
          )}
        </div>
      </CardContent>
      <CardFooter>
        <div className="flex gap-2">
          <Button disabled={answering} onClick={() => approveDevice.mutate()}>
            Approve
          </Button>
          <Button variant="outline" disabled={answering} onClick={() => denyDevice.mutate()}>
            Deny
          </Button>
        </div>
      </CardFooter>
    </Card>
  );
}

function Answered(props: {
  title: string;
  next?: "enter-another-code" | "see-api-keys";
  children: React.ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{props.title}</CardTitle>
        <CardDescription>{props.children}</CardDescription>
      </CardHeader>
      {props.next === "enter-another-code" && (
        <CardFooter>
          <Button variant="outline" nativeButton={false} render={<Link to="/device" />}>
            Enter another code
          </Button>
        </CardFooter>
      )}
      {props.next === "see-api-keys" && (
        <CardFooter>
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link to="/" search={{ settings: "account" }} />}
          >
            See your API keys
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}
