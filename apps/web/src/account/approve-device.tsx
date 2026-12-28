import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import { formatUserCode } from "@sbx/contract";
import { BusyButton } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import { FieldError } from "@sbx/ui/components/field";
import { DisplayCode } from "@sbx/ui/components/text";
import { queryOptions, useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { deviceAuthorizationClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import { CircleCheckIcon, CircleSlashIcon } from "lucide-react";

import { useSetupRepository } from "../onboarding/setup-repository.ts";
import { SignedOutHeading } from "../shared/signed-out-heading.tsx";
import { SignedOutMessage } from "../shared/signed-out-message.tsx";
import { SignedOutActions } from "../shared/signed-out-actions.tsx";
import { SignedOutIcon } from "../shared/signed-out-icon.tsx";
import { authCall, errorMessage } from "./auth-client.ts";
import { useCurrentAccount } from "./use-current-account.ts";
import { SignedOutLoading } from "../shared/signed-out-loading.tsx";

// Its own client: with this plugin Better Auth's types can't be named in an export.
const deviceAuthClient = createAuthClient({ plugins: [deviceAuthorizationClient()] });

const deviceRequestQuery = (userCode: string) =>
  queryOptions({
    queryKey: ["device", userCode],
    queryFn: () => authCall(deviceAuthClient.device({ query: { user_code: userCode } })),
    retry: false,
  });

/** Reading the code claims it for you; approving lets the CLI act as you. */
export function ApproveDevice(props: {
  userCode: string;
  user: { readonly name: string; readonly email: string };
}) {
  const { userCode } = props;
  const setupRepository = useSetupRepository();
  const currentAccount = useCurrentAccount();
  const deviceRequest = useQuery(deviceRequestQuery(userCode));
  const approveDevice = useMutation({
    mutationFn: () => authCall(deviceAuthClient.device.approve({ userCode })),
    onSuccess: () => captureAnalyticsEvent("cli login approved"),
  });
  const denyDevice = useMutation({
    mutationFn: () => authCall(deviceAuthClient.device.deny({ userCode })),
  });
  if (deviceRequest.isPending) {
    return <SignedOutLoading />;
  }
  if (deviceRequest.isError) {
    return (
      <SignedOutMessage>
        <SignedOutIcon>
          <CircleSlashIcon />
        </SignedOutIcon>
        <SignedOutHeading title="This code doesn't work">
          It expired or was used. Run <code className="font-mono">sbx login</code> again.
        </SignedOutHeading>
        <SignedOutActions>
          <Button variant="outline" nativeButton={false} render={<Link to="/device" />}>
            Enter another code
          </Button>
        </SignedOutActions>
      </SignedOutMessage>
    );
  }
  if (approveDevice.isSuccess || deviceRequest.data.status === "approved") {
    // During setup the agent signed in, so the person goes back to following it.
    const slug = currentAccount.data?.currentOrganization.slug;
    if (setupRepository !== null && !setupRepository.dismissed && slug !== undefined) {
      return (
        <SignedOutMessage>
          <SignedOutIcon>
            <CircleCheckIcon />
          </SignedOutIcon>
          <SignedOutHeading title="The CLI is signed in">Your agent carries on.</SignedOutHeading>
          <SignedOutActions>
            <Button
              nativeButton={false}
              render={<Link to="/$slug/get-started" params={{ slug }} />}
            >
              Back to setup
            </Button>
          </SignedOutActions>
        </SignedOutMessage>
      );
    }
    return (
      <SignedOutMessage>
        <SignedOutIcon>
          <CircleCheckIcon />
        </SignedOutIcon>
        <SignedOutHeading title="The CLI is signed in">
          Go back to your terminal. You can close this tab.
        </SignedOutHeading>
      </SignedOutMessage>
    );
  }
  if (denyDevice.isSuccess || deviceRequest.data.status === "denied") {
    return (
      <SignedOutMessage>
        <SignedOutIcon>
          <CircleSlashIcon />
        </SignedOutIcon>
        <SignedOutHeading title="Sign-in denied">
          <code className="font-mono">sbx login</code> stops in your terminal.
        </SignedOutHeading>
      </SignedOutMessage>
    );
  }
  const failure = approveDevice.error ?? denyDevice.error;
  return (
    <div className="grid gap-6">
      <SignedOutHeading title="Sign in the sbx CLI">
        Approve only if your terminal shows this code. It acts as {props.user.email}.
      </SignedOutHeading>
      <DisplayCode>{formatUserCode(userCode)}</DisplayCode>
      <div className="grid gap-2">
        {/* A failure shows below the buttons. */}
        <BusyButton
          className="w-full"
          onAction={() => approveDevice.mutateAsync().then(() => undefined)}
          onError={() => undefined}
        >
          Approve
        </BusyButton>
        <BusyButton
          variant="outline"
          className="w-full"
          onAction={() => denyDevice.mutateAsync().then(() => undefined)}
          onError={() => undefined}
        >
          Deny
        </BusyButton>
        <FieldError className="text-center">{failure !== null && errorMessage(failure)}</FieldError>
      </div>
    </div>
  );
}
