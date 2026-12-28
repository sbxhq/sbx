import { BusyButton } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import { FieldError } from "@sbx/ui/components/field";
import { forgetAnalyticsUser } from "@sbx/ui/lib/analytics";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { CircleSlashIcon } from "lucide-react";
import { toast } from "sonner";

import { runApi } from "../shared/run-api.ts";
import { SignedOutHeading } from "../shared/signed-out-heading.tsx";
import { SignedOutIcon } from "../shared/signed-out-icon.tsx";
import { SignedOutMessage } from "../shared/signed-out-message.tsx";
import { errorMessage } from "./auth-client.ts";
import { useCurrentAccount } from "./use-current-account.ts";

/**
 * The link from the deletion email: one last confirmation, then the account is gone, and the
 * browser forgets it as signing out does.
 */
export function DeleteAccountPage(props: { token: string | undefined }) {
  const { token } = props;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const currentAccount = useCurrentAccount();
  const personalSlug = currentAccount.data?.organizations.find(
    (organization) => organization.personal,
  )?.slug;
  const deleteAccount = useMutation({
    mutationFn: (deletionToken: string) =>
      runApi((client) => client.account.deleteAccount({ payload: { token: deletionToken } })),
    onSuccess: async () => {
      queryClient.clear();
      forgetAnalyticsUser();
      toast.success("Your account was deleted");
      await navigate({ to: "/sign-in" });
    },
  });
  if (token === undefined) {
    return (
      <SignedOutMessage>
        <SignedOutIcon>
          <CircleSlashIcon />
        </SignedOutIcon>
        <SignedOutHeading title="This link is incomplete">
          Open the link from the email again, or ask for a new one under Settings, in Profile.
        </SignedOutHeading>
      </SignedOutMessage>
    );
  }
  return (
    <div className="grid gap-6">
      <SignedOutHeading title="Delete your account?">
        {currentAccount.data?.user.email ?? "Your account"} goes with your personal organization,
        its sandboxes, repositories, connections, services and secrets. This can&apos;t be undone.
      </SignedOutHeading>
      <div className="grid gap-2">
        <BusyButton
          variant="destructive"
          className="w-full"
          onAction={() => deleteAccount.mutateAsync(token)}
          onError={() => undefined}
        >
          Delete account
        </BusyButton>
        <Button
          variant="ghost"
          className="w-full"
          nativeButton={false}
          render={keepAccountLinkOf(personalSlug)}
        >
          Keep my account
        </Button>
        <FieldError className="text-center">
          {deleteAccount.error !== null && errorMessage(deleteAccount.error)}
        </FieldError>
      </div>
    </div>
  );
}

/** Back to Profile in the person's own workspace, or home while it isn't known yet. */
const keepAccountLinkOf = (personalSlug: string | undefined) => {
  if (personalSlug === undefined) return <Link to="/" />;
  return <Link to="/$slug/settings/$section" params={{ slug: personalSlug, section: "profile" }} />;
};
