import { formatUserCode } from "@sbx/contract";
import { BusyButton } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import { FieldError } from "@sbx/ui/components/field";
import { DisplayCode } from "@sbx/ui/components/text";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CircleSlashIcon } from "lucide-react";

import { SignedOutHeading } from "../shared/signed-out-heading.tsx";
import { SignedOutMessage } from "../shared/signed-out-message.tsx";
import { SignedOutActions } from "../shared/signed-out-actions.tsx";
import { SignedOutIcon } from "../shared/signed-out-icon.tsx";
import { errorMessage } from "./auth-client.ts";
import { DeviceApproved } from "./device-approved.tsx";
import { approveClaimedDevice, denyDevice, deviceRequestQuery } from "./device-requests.ts";
import { SignedOutLoading } from "../shared/signed-out-loading.tsx";

/** Reading the code claims it for you; approving lets the CLI act as you. */
export function ApproveDevice(props: {
  userCode: string;
  user: { readonly name: string; readonly email: string };
}) {
  const { userCode } = props;
  const deviceRequest = useQuery(deviceRequestQuery(userCode));
  const approveDevice = useMutation({
    mutationFn: () => approveClaimedDevice(userCode),
  });
  const refuseDevice = useMutation({
    mutationFn: () => denyDevice(userCode),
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
    return <DeviceApproved />;
  }
  if (refuseDevice.isSuccess || deviceRequest.data.status === "denied") {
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
  const failure = approveDevice.error ?? refuseDevice.error;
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
          onAction={() => refuseDevice.mutateAsync().then(() => undefined)}
          onError={() => undefined}
        >
          Deny
        </BusyButton>
        <FieldError className="text-center">{failure !== null && errorMessage(failure)}</FieldError>
      </div>
    </div>
  );
}
