import { GitHubLinkBroken, type LinkedGitHubAccount } from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@sbx/ui/components/avatar";
import { Button } from "@sbx/ui/components/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@sbx/ui/components/item";
import { Spinner } from "@sbx/ui/components/spinner";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useLocation, useSearch } from "@tanstack/react-router";
import { CircleUserIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "../shared/confirm-dialog.tsx";
import { ApiKeys } from "./api-keys.tsx";
import { authCall, authClient, errorMessage } from "./auth-client.ts";
import { githubSignInErrorMessage } from "./github-sign-in-error.ts";
import { GitHubMark } from "./github-mark.tsx";
import { useCurrentAccount } from "./use-current-account.ts";
import { useGitHubApp } from "./use-github-app.ts";
import { useLinkGitHub } from "./use-link-github.ts";
import { LINKED_GITHUB_ACCOUNT_KEY, useLinkedGitHubAccount } from "./use-linked-github-account.ts";

/**
 * The person's own settings: who they are, the GitHub account their sandboxes act as, and the API
 * keys that act as them.
 */
export function AccountSection() {
  const currentAccount = useCurrentAccount();
  const githubApp = useGitHubApp();

  return (
    <div className="flex flex-col gap-6">
      <ItemGroup>
        <Item variant="outline">
          <ItemMedia variant="icon">
            <CircleUserIcon />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{currentAccount.data?.user.name}</ItemTitle>
            <ItemDescription>{currentAccount.data?.user.email}</ItemDescription>
          </ItemContent>
        </Item>
      </ItemGroup>
      {githubApp.data && <GitHubLink />}
      <ApiKeys />
    </div>
  );
}

function GitHubLink() {
  const queryClient = useQueryClient();
  const { pathname } = useLocation();
  const { error } = useSearch({ from: "/_signed-in" });
  const linkedGitHubAccount = useLinkedGitHubAccount(true);
  const [confirmingUnlink, setConfirmingUnlink] = useState(false);
  const linkGitHub = useLinkGitHub(`${pathname}?settings=account`);
  const unlinkGitHub = useMutation({
    mutationFn: async () => {
      const linkedAccounts = await authCall(authClient.listAccounts());
      const githubAccount = linkedAccounts.find((account) => account.providerId === "github");
      if (githubAccount === undefined) return;
      await authCall(authClient.unlinkAccount({ accountId: githubAccount.id }));
    },
    onSuccess: () => {
      setConfirmingUnlink(false);
      toast.success("GitHub unlinked");
      return queryClient.invalidateQueries({ queryKey: LINKED_GITHUB_ACCOUNT_KEY });
    },
    onError: (unlinkError) => toast.error(`Could not unlink GitHub: ${errorMessage(unlinkError)}`),
  });
  const linkButton = (label: string) => (
    <Button
      variant="outline"
      size="sm"
      disabled={linkGitHub.isPending || linkGitHub.isSuccess}
      onClick={() => linkGitHub.mutate()}
    >
      <GitHubMark />
      {label}
    </Button>
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-medium">GitHub</h3>
        <p className="text-muted-foreground">
          Your sandboxes push, open pull requests and run gh as this GitHub account, and you can add
          the private repositories it can push to.
        </p>
      </div>
      {error !== undefined && (
        <Alert variant="destructive">
          <AlertTitle>GitHub wasn&apos;t linked</AlertTitle>
          <AlertDescription>{githubSignInErrorMessage(error)}</AlertDescription>
        </Alert>
      )}
      {linkGitHub.isError && (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage(linkGitHub.error)}</AlertDescription>
        </Alert>
      )}
      {linkedGitHubAccount.isPending && <Spinner />}
      {linkedGitHubAccount.error instanceof GitHubLinkBroken && (
        <Item variant="outline">
          <ItemMedia variant="icon">
            <GitHubMark />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>GitHub no longer accepts the link</ItemTitle>
            <ItemDescription>
              Link it again; until then your sandboxes can clone but not push.
            </ItemDescription>
          </ItemContent>
          <ItemActions>{linkButton("Link again")}</ItemActions>
        </Item>
      )}
      {linkedGitHubAccount.isError && !(linkedGitHubAccount.error instanceof GitHubLinkBroken) && (
        <Alert variant="destructive">
          <AlertTitle>Could not reach GitHub</AlertTitle>
          <AlertDescription>{errorMessage(linkedGitHubAccount.error)}</AlertDescription>
        </Alert>
      )}
      {linkedGitHubAccount.data === null && (
        <Item variant="outline">
          <ItemMedia variant="icon">
            <GitHubMark />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>Not linked</ItemTitle>
            <ItemDescription>
              Without it, your sandboxes clone repositories but can&apos;t push.
            </ItemDescription>
          </ItemContent>
          <ItemActions>{linkButton("Link GitHub")}</ItemActions>
        </Item>
      )}
      {linkedGitHubAccount.data && (
        <LinkedAccount
          linkedGitHubAccount={linkedGitHubAccount.data}
          onUnlink={() => setConfirmingUnlink(true)}
        />
      )}
      <ConfirmDialog
        open={confirmingUnlink}
        onOpenChange={setConfirmingUnlink}
        title="Unlink GitHub?"
        description="Your sandboxes stop pushing as you, and you can't sign in with GitHub until you link it again."
        confirmLabel="Unlink"
        pending={unlinkGitHub.isPending}
        onConfirm={() => unlinkGitHub.mutate()}
      />
    </div>
  );
}

function LinkedAccount(props: { linkedGitHubAccount: LinkedGitHubAccount; onUnlink: () => void }) {
  const { login, name, avatarUrl } = props.linkedGitHubAccount;
  return (
    <Item variant="outline">
      <ItemMedia>
        <Avatar>
          <AvatarImage src={avatarUrl} alt="" />
          <AvatarFallback>{login.slice(0, 2).toUpperCase()}</AvatarFallback>
        </Avatar>
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{name ?? login}</ItemTitle>
        <ItemDescription>@{login}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <Button variant="outline" size="sm" onClick={props.onUnlink}>
          Unlink
        </Button>
      </ItemActions>
    </Item>
  );
}
