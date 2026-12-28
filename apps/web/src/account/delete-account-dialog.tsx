import { EnteredPassword } from "@sbx/contract";
import { BusyLabel } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@sbx/ui/components/dialog";
import { Field, FieldError, FieldGroup, FieldLabel } from "@sbx/ui/components/field";
import { Tray, TrayRow, TrayRowText } from "@sbx/ui/components/tray";
import { useForm } from "@tanstack/react-form";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { ArrowUpRightIcon } from "lucide-react";
import * as Schema from "effect/Schema";
import { useState } from "react";

import { useSlug } from "../organizations/use-slug.ts";
import { FieldInput } from "../shared/field-input.tsx";
import { runApi } from "../shared/run-api.ts";
import { submitForm } from "../shared/submit-form.ts";
import { AuthError, authCall, authClient, errorMessage } from "./auth-client.ts";
import { useSignInMethods } from "./use-sign-in-methods.ts";
import { useSignOut } from "./use-sign-out.ts";

const deletionCheckQuery = queryOptions({
  queryKey: ["account-deletion-check"],
  queryFn: ({ signal }) => runApi((client) => client.account.deletionCheck(), signal),
  staleTime: 0,
});

const WITH_PASSWORD = Schema.Struct({ password: EnteredPassword });
const WITHOUT_PASSWORD = Schema.Struct({ password: Schema.String });

/**
 * Asks to delete the account: sbx emails a link, and the account goes only from that link. Someone
 * with a password enters it; someone who signs in only with GitHub needs a recent sign-in. What
 * stands in the way (a team they are still in, a plan still paid for) is said before anything is
 * sent; leaving or deleting a team happens in that team, never here.
 */
export function DeleteAccountDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  email: string;
}) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent size="md">
        {props.open && <DeleteAccountForm email={props.email} />}
      </DialogContent>
    </Dialog>
  );
}

function DeleteAccountForm(props: { email: string }) {
  const deletionCheck = useQuery(deletionCheckQuery);
  const signInMethods = useSignInMethods();
  const router = useRouter();
  const slug = useSlug();
  const signOut = useSignOut(
    router.buildLocation({ to: "/$slug/settings/$section", params: { slug, section: "profile" } })
      .href,
  );
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  // Without a password field, nothing else shows why asking for the link failed.
  const [requestError, setRequestError] = useState<string | null>(null);
  const hasPassword =
    signInMethods.data?.some((account) => account.providerId === "credential") ?? false;
  let fields = WITHOUT_PASSWORD;
  if (hasPassword) fields = WITH_PASSWORD;
  const form = useForm({
    defaultValues: { password: "" },
    validators: {
      onSubmit: Schema.toStandardSchemaV1(fields),
      onSubmitAsync: async ({ value }) => {
        try {
          setRequestError(null);
          let password: { password?: string } = {};
          if (hasPassword) password = { password: value.password };
          await authCall(authClient.deleteUser({ ...password, callbackURL: "/" }));
          setSentTo(props.email);
          return undefined;
        } catch (error) {
          if (error instanceof AuthError && error.code === "session_not_fresh") {
            setNeedsSignIn(true);
            return undefined;
          }
          if (!(error instanceof Error)) throw error;
          if (!hasPassword) {
            setRequestError(errorMessage(error));
            return undefined;
          }
          return { fields: { password: errorMessage(error) } };
        }
      },
    },
  });

  const header = (
    <DialogHeader>
      <DialogTitle>Delete account</DialogTitle>
      <DialogDescription>
        Your personal organization goes with its sandboxes, repositories, connections, services and
        secrets. This can&apos;t be undone.
      </DialogDescription>
    </DialogHeader>
  );
  const closeFooter = (
    <DialogFooter>
      <DialogClose render={<Button type="button" variant="outline" />}>Close</DialogClose>
    </DialogFooter>
  );

  if (sentTo !== null) {
    return (
      <div className="grid gap-4">
        <DialogHeader>
          <DialogTitle>Check your email</DialogTitle>
          <DialogDescription>
            We sent a link to {sentTo}. Open it within an hour to delete your account.
          </DialogDescription>
        </DialogHeader>
        {closeFooter}
      </div>
    );
  }
  if (needsSignIn) {
    return (
      <div className="grid gap-4">
        <DialogHeader>
          <DialogTitle>Sign in again first</DialogTitle>
          <DialogDescription>
            You signed in a while ago. Sign in again, then come back here to delete your account.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
          <Button type="button" onClick={() => signOut.mutate()}>
            Sign in again
          </Button>
        </DialogFooter>
      </div>
    );
  }
  if (deletionCheck.isPending || signInMethods.isPending) {
    return (
      <div className="grid gap-4">
        {header}
        <DialogFooter>
          <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
          <Button type="button" variant="destructive" disabled>
            <BusyLabel>Email me a link</BusyLabel>
          </Button>
        </DialogFooter>
      </div>
    );
  }
  if (deletionCheck.isError) {
    return (
      <div className="grid gap-4">
        {header}
        <FieldError>{errorMessage(deletionCheck.error)}</FieldError>
        {closeFooter}
      </div>
    );
  }
  if (deletionCheck.data.teams.length > 0) {
    return (
      <div className="grid gap-4">
        <DialogHeader>
          <DialogTitle>Leave your teams first</DialogTitle>
          <DialogDescription>
            You&apos;re still in these teams. Leave each one, or delete it if you&apos;re its last
            member, then come back here.
          </DialogDescription>
        </DialogHeader>
        <Tray aria-label="Teams you are in">
          {deletionCheck.data.teams.map((team) => (
            <TrayRow key={team.id}>
              <TrayRowText title={team.name} className="flex-1" />
              <Button
                variant="outline"
                size="sm"
                nativeButton={false}
                render={
                  <Link
                    to="/$slug/settings/$section"
                    params={{ slug: team.slug, section: "general" }}
                    target="_blank"
                    rel="noreferrer"
                  />
                }
              >
                Open
                <ArrowUpRightIcon data-icon="inline-end" />
              </Button>
            </TrayRow>
          ))}
        </Tray>
        {deletionCheck.data.refusal !== null && (
          <FieldError>{deletionCheck.data.refusal}</FieldError>
        )}
        {closeFooter}
      </div>
    );
  }
  if (deletionCheck.data.refusal !== null) {
    return (
      <div className="grid gap-4">
        <DialogHeader>
          <DialogTitle>You can&apos;t delete your account yet</DialogTitle>
          <DialogDescription>{deletionCheck.data.refusal}</DialogDescription>
        </DialogHeader>
        {closeFooter}
      </div>
    );
  }
  return (
    <form noValidate className="grid gap-4" onSubmit={submitForm(form)}>
      {header}
      {hasPassword && (
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="password">Password</FieldLabel>
            <form.Field name="password">
              {(field) => (
                <FieldInput
                  field={field}
                  type="password"
                  autoComplete="current-password"
                  autoFocus
                  hint={`We email a link to ${props.email} to confirm.`}
                />
              )}
            </form.Field>
          </Field>
        </FieldGroup>
      )}
      {requestError !== null && <FieldError>{requestError}</FieldError>}
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" variant="destructive">
          <BusyLabel>Email me a link</BusyLabel>
        </Button>
      </DialogFooter>
    </form>
  );
}
