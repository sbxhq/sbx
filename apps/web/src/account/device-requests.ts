import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import { queryOptions } from "@tanstack/react-query";
import { deviceAuthorizationClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

import { authCall } from "./auth-client.ts";

// Its own client: with this plugin Better Auth's types can't be named in an export.
const deviceAuthClient = createAuthClient({ plugins: [deviceAuthorizationClient()] });

/** Reading a code claims it for the person signed in, and only they can approve or deny it then. */
const claimDevice = (userCode: string) =>
  authCall(deviceAuthClient.device({ query: { user_code: userCode } }));

export const deviceRequestQuery = (userCode: string) =>
  queryOptions({
    queryKey: ["device", userCode],
    queryFn: () => claimDevice(userCode),
    retry: false,
  });

export const approveClaimedDevice = async (userCode: string) => {
  await authCall(deviceAuthClient.device.approve({ userCode }));
  captureAnalyticsEvent("cli login approved");
};

/**
 * Approves a code the person typed. Copying it from their own terminal is the check that a link
 * with the code in it, which someone else may have sent, still needs as a press of its own.
 */
export const approveTypedDevice = async (userCode: string) => {
  await claimDevice(userCode);
  await approveClaimedDevice(userCode);
};

export const denyDevice = async (userCode: string) => {
  await authCall(deviceAuthClient.device.deny({ userCode }));
};
