import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import { GitHubLinkBroken } from "@sbx/contract";
import { BusyButton } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@sbx/ui/components/input-group";
import { Input } from "@sbx/ui/components/input";
import { Label } from "@sbx/ui/components/label";
import { Tray, TrayRow } from "@sbx/ui/components/tray";
import { Text } from "@sbx/ui/components/text";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter, useSearch } from "@tanstack/react-router";
import { CheckIcon } from "lucide-react";
import type * as React from "react";
import { useRef, useState } from "react";
import { toast } from "sonner";

import { LinkedEmailsSection } from "../agents/linked-emails-section.tsx";
import { ConfirmDialog } from "../shared/confirm-dialog.tsx";
import { RetryButton } from "../shared/retry-button.tsx";
import { RowMessage } from "../shared/row-message.tsx";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { ApiKeysSection } from "./api-keys-section.tsx";
import { authCall, authClient, errorMessage } from "./auth-client.ts";
import { ChangePasswordDialog } from "./change-password-dialog.tsx";
import { githubSignInErrorMessage } from "./github-sign-in-error-message.ts";
import { currentAccountQuery, useCurrentAccount } from "./use-current-account.ts";
import { useGitHubApp } from "./use-github-app.ts";
import { useLinkGitHub } from "./use-link-github.ts";
import { signInMethodsQuery, useSignInMethods } from "./use-sign-in-methods.ts";
import { linkedGitHubAccountQuery, useLinkedGitHubAccount } from "./use-linked-github-account.ts";

/**
 * Who you are to your teams and how you sign in, in one block, then your linked agent emails and
 * where the CLI is signed in.
 */
export function ProfileSection() {
  const currentAccount = useCurrentAccount();
  const githubApp = useGitHubApp();
  return (
    <>
      <Section>
        <SectionHeader title="Profile" hideTitle />
        <Tray render={<div />} aria-label="Profile">
          {currentAccount.data === undefined && (
            <>
              <ProfileRow label="Name" skeleton>
                <Input readOnly tabIndex={-1} className="w-full" />
              </ProfileRow>
              <ProfileRow label="Email" skeleton>
                <span className="flex-1 px-2.5">you@example.com</span>
              </ProfileRow>
              <PasswordSkeleton />
            </>
          )}
          {currentAccount.data !== undefined && (
            <>
              <NameRow key={currentAccount.data.user.id} name={currentAccount.data.user.name} />
              <ProfileRow label="Email">
                <span className="flex-1 truncate px-2.5">{currentAccount.data.user.email}</span>
              </ProfileRow>
              <PasswordRow email={currentAccount.data.user.email} />
            </>
          )}
          {githubApp.data !== null && githubApp.data !== undefined && <GitHubRow />}
        </Tray>
      </Section>
      <LinkedEmailsSection />
      <ApiKeysSection />
    </>
  );
}

/**
 * One setting on one line: its label on the left, its value in the column every row shares. The
 * value line is a control's height, so a row of text and a row with an input or a button match.
 */
function ProfileRow(props: {
  label: string;
  htmlFor?: string;
  skeleton?: boolean;
  children: React.ReactNode;
}) {
  return (
    <TrayRow variant="field" skeleton={props.skeleton === true}>
      <Label htmlFor={props.htmlFor}>{props.label}</Label>
      <div className="flex min-w-0 items-center gap-2">{props.children}</div>
    </TrayRow>
  );
}

/**
 * Your name: it saves when you leave the field or press Enter, as the repository's settings save
 * when picked; Escape puts it back. Its state shows inside the field, so nothing moves.
 */
function NameRow(props: { name: string }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(props.name);
  const [saved, setSaved] = useState(false);
  const saveName = useMutation({
    mutationFn: (newName: string) => authCall(authClient.updateUser({ name: newName })),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: currentAccountQuery.queryKey });
      setSaved(true);
    },
    onError: (error) => {
      setName(props.name);
      toast.error(`Couldn't save your name: ${errorMessage(error)}`);
    },
  });
  // Escape blurs too; this keeps that blur from saving what it put back.
  const cancelled = useRef(false);
  const commit = () => {
    if (cancelled.current) {
      cancelled.current = false;
      setName(props.name);
      return;
    }
    const trimmed = name.trim();
    if (trimmed === "" || trimmed === props.name) {
      setName(props.name);
      return;
    }
    setName(trimmed);
    saveName.mutate(trimmed);
  };
  let state: React.ReactNode = null;
  if (saveName.isPending) state = "Saving…";
  if (saved && !saveName.isPending) {
    state = (
      <>
        <CheckIcon aria-hidden="true" />
        Saved
      </>
    );
  }
  return (
    <ProfileRow label="Name" htmlFor="name">
      <InputGroup className="w-full">
        <InputGroupInput
          id="name"
          autoComplete="name"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setSaved(false);
          }}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") {
              cancelled.current = true;
              event.currentTarget.blur();
            }
          }}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupText aria-live="polite">{state}</InputGroupText>
        </InputGroupAddon>
      </InputGroup>
    </ProfileRow>
  );
}

function GitHubRow() {
  const queryClient = useQueryClient();
  const { error } = useSearch({ from: "/_signed-in/settings/$section" });
  const linked = useLinkedGitHubAccount(true);
  const router = useRouter();
  const linkGitHub = useLinkGitHub(
    router.buildLocation({ to: "/settings/$section", params: { section: "profile" } }).href,
  );
  const signInMethods = useSignInMethods();
  const [unlinking, setUnlinking] = useState(false);
  const unlinkGitHub = useMutation({
    mutationFn: async () => {
      const accounts = await authCall(authClient.listAccounts());
      const github = accounts.find((account) => account.providerId === "github");
      if (github === undefined) return;
      await authCall(authClient.unlinkAccount({ accountId: github.id }));
      captureAnalyticsEvent("github unlinked");
    },
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: linkedGitHubAccountQuery.queryKey });
      await queryClient.invalidateQueries({ queryKey: signInMethodsQuery.queryKey });
    },
  });
  // Without a password GitHub is the only way in, and unlinking it would lock the person out.
  const onlyWayIn =
    signInMethods.data !== undefined &&
    !signInMethods.data.some((account) => account.providerId === "credential");
  const link = (label: string) => (
    <BusyButton variant="outline" onAction={() => linkGitHub.mutateAsync().then(() => undefined)}>
      {label}
    </BusyButton>
  );
  if (linked.isPending) {
    return (
      <ProfileRow label="GitHub" skeleton>
        <span className="flex-1 px-2.5">Linked as you.</span>
        <Button variant="outline">Unlink</Button>
      </ProfileRow>
    );
  }
  if (linked.error instanceof GitHubLinkBroken) {
    return (
      <ProfileRow label="GitHub">
        <span className="flex-1 px-2.5 text-muted-foreground">
          GitHub dropped the link. Sandboxes can clone but not push.
        </span>
        {link("Link again")}
      </ProfileRow>
    );
  }
  if (linked.isError) {
    return (
      <RowMessage alert title="Couldn't reach GitHub" detail={errorMessage(linked.error)}>
        <RetryButton onRetry={() => linked.refetch()} />
      </RowMessage>
    );
  }
  let failure: string | null = null;
  if (error !== undefined) failure = githubSignInErrorMessage(error);
  if (linked.data === null) {
    return (
      <ProfileRow label="GitHub">
        {/* oxlint-disable-next-line sbx/no-raw-error-line -- the row's one muted line holds the note or why linking failed, announced when it changes; FieldError would turn the note red */}
        <span role="alert" className="flex-1 px-2.5 text-muted-foreground">
          {failure ?? "Not linked. Sandboxes can clone but not push."}
        </span>
        {link("Link")}
      </ProfileRow>
    );
  }
  let note = `Linked as ${linked.data.login}. Sandboxes push as you.`;
  if (onlyWayIn) note = `Linked as ${linked.data.login}. Set a password before you unlink it.`;
  return (
    <ProfileRow label="GitHub">
      <span className="flex-1 px-2.5 text-muted-foreground">{note}</span>
      <Button variant="outline" disabled={onlyWayIn} onClick={() => setUnlinking(true)}>
        Unlink
      </Button>
      <ConfirmDialog
        open={unlinking}
        onOpenChange={setUnlinking}
        title="Unlink GitHub?"
        description="Your sandboxes stop pushing as you, and GitHub sign-in stops working."
        confirmLabel="Unlink"
        onConfirm={() => unlinkGitHub.mutateAsync()}
      />
    </ProfileRow>
  );
}

/** The password row with its text as bars. */
function PasswordSkeleton() {
  return (
    <ProfileRow label="Password" skeleton>
      <span className="flex-1 px-2.5">••••••••</span>
      <Button variant="outline">Change</Button>
    </ProfileRow>
  );
}

/**
 * Someone with a password changes it; someone who signs in only with GitHub sets one through the
 * reset link, which also adds a password.
 */
function PasswordRow(props: { email: string }) {
  const [changing, setChanging] = useState(false);
  const [sent, setSent] = useState(false);
  const signInMethods = useSignInMethods();
  if (signInMethods.isPending) {
    return <PasswordSkeleton />;
  }
  const hasPassword =
    signInMethods.data?.some((account) => account.providerId === "credential") ?? true;
  if (hasPassword) {
    return (
      <ProfileRow label="Password">
        <Text variant="secret" aria-hidden="true" className="flex-1 px-2.5">
          ••••••••
        </Text>
        <Button variant="outline" onClick={() => setChanging(true)}>
          Change
        </Button>
        <ChangePasswordDialog open={changing} onOpenChange={setChanging} />
      </ProfileRow>
    );
  }
  let note = "None yet. You sign in with GitHub.";
  if (sent) note = `Sent to ${props.email}. The link works for an hour.`;
  return (
    <ProfileRow label="Password">
      <span aria-live="polite" className="flex-1 px-2.5 text-muted-foreground">
        {note}
      </span>
      <BusyButton
        variant="outline"
        disabled={sent}
        done="Sent"
        onAction={() =>
          authCall(
            authClient.requestPasswordReset({ email: props.email, redirectTo: "/reset-password" }),
          ).then(() => setSent(true))
        }
      >
        Set a password
      </BusyButton>
    </ProfileRow>
  );
}
