import { Button } from "@sbx/ui/components/button";
import { Link } from "@tanstack/react-router";
import { MailXIcon } from "lucide-react";

import { SignedOutMessage } from "../shared/signed-out-message.tsx";
import { SignedOutActions } from "../shared/signed-out-actions.tsx";
import { SignedOutHeading } from "../shared/signed-out-heading.tsx";
import { SignedOutIcon } from "../shared/signed-out-icon.tsx";

/** An invitation that expired, was revoked or was already answered. */
export function NoLongerValid() {
  return (
    <SignedOutMessage>
      <SignedOutIcon>
        <MailXIcon />
      </SignedOutIcon>
      <SignedOutHeading title="This invitation no longer works">
        It expired, was revoked or was already answered. Ask for a new one.
      </SignedOutHeading>
      <SignedOutActions>
        <Button variant="outline" nativeButton={false} render={<Link to="/" />}>
          Go to sbx
        </Button>
      </SignedOutActions>
    </SignedOutMessage>
  );
}
