import { Button } from "@sbx/ui/components/button";
import { Link } from "@tanstack/react-router";
import { CircleCheckIcon } from "lucide-react";

import { useSetupRepository } from "../onboarding/setup-repository.ts";
import { SignedOutActions } from "../shared/signed-out-actions.tsx";
import { SignedOutHeading } from "../shared/signed-out-heading.tsx";
import { SignedOutIcon } from "../shared/signed-out-icon.tsx";
import { SignedOutMessage } from "../shared/signed-out-message.tsx";
import { useCurrentAccount } from "./use-current-account.ts";

/** The CLI is signed in. During setup the agent did it, so the person goes back to following it. */
export function DeviceApproved() {
  const setupRepository = useSetupRepository();
  const currentAccount = useCurrentAccount();
  const slug = currentAccount.data?.currentOrganization.slug;
  if (setupRepository !== null && !setupRepository.dismissed && slug !== undefined) {
    return (
      <SignedOutMessage>
        <SignedOutIcon>
          <CircleCheckIcon />
        </SignedOutIcon>
        <SignedOutHeading title="The CLI is signed in">Your agent carries on.</SignedOutHeading>
        <SignedOutActions>
          <Button nativeButton={false} render={<Link to="/$slug/get-started" params={{ slug }} />}>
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
