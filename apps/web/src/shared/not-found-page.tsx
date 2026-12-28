import { Button } from "@sbx/ui/components/button";
import { Link } from "@tanstack/react-router";
import { CompassIcon } from "lucide-react";

import { SbxWordmark } from "./sbx-wordmark.tsx";
import { SignedOutActions } from "./signed-out-actions.tsx";
import { SignedOutHeading } from "./signed-out-heading.tsx";
import { SignedOutIcon } from "./signed-out-icon.tsx";
import { SignedOutMessage } from "./signed-out-message.tsx";

/**
 * An address with nothing at it: a path no page has, or the slug of a team the person isn't in,
 * which looks the same so an address doesn't tell who has a team there.
 */
export function NotFoundPage() {
  return (
    <div className="flex min-h-svh items-center justify-center p-6 md:p-10">
      <div className="grid w-full max-w-sm gap-8">
        <SbxWordmark />
        <SignedOutMessage>
          <SignedOutIcon>
            <CompassIcon />
          </SignedOutIcon>
          <SignedOutHeading title="Nothing here">
            No page has this address, or it belongs to a team you're not in. Ask the team to invite
            you.
          </SignedOutHeading>
          <SignedOutActions>
            <Button variant="outline" nativeButton={false} render={<Link to="/" />}>
              Go to sbx
            </Button>
          </SignedOutActions>
        </SignedOutMessage>
      </div>
    </div>
  );
}
