import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import { EmailAddress, EnteredPassword } from "@sbx/contract";
import { BusyLabel } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import { Field, FieldGroup, FieldLabel } from "@sbx/ui/components/field";
import { Text } from "@sbx/ui/components/text";
import { useForm } from "@tanstack/react-form";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { FieldInput } from "../shared/field-input.tsx";
import { SignedOutHeading } from "../shared/signed-out-heading.tsx";
import { submitForm } from "../shared/submit-form.ts";
import { authCall, authClient, errorMessage, pathInsideApp } from "./auth-client.ts";
import { ContinueWithGitHub } from "./continue-with-github.tsx";

const SignInValues = Schema.Struct({ email: EmailAddress, password: EnteredPassword });

/** Signing in, back to the page that sent you here. */
export function SignInForm(props: { redirect: string | undefined; error: string | undefined }) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const target = pathInsideApp(props.redirect);
  const form = useForm({
    defaultValues: { email: "", password: "" },
    validators: {
      onSubmit: Schema.toStandardSchemaV1(SignInValues),
      // Better Auth's answer goes on the password's line, where the person looks next.
      onSubmitAsync: async ({ value }) => {
        try {
          await authCall(authClient.signIn.email({ ...value, callbackURL: target }));
          captureAnalyticsEvent("signed in", { method: "email" });
          return undefined;
        } catch (error) {
          if (error instanceof Error) return { fields: { password: errorMessage(error) } };
          throw error;
        }
      },
    },
    onSubmit: async () => {
      // A path under /api/ is the server's, such as an OAuth consent, not a page of this app.
      if (target.startsWith("/api/")) {
        window.location.assign(target);
        return;
      }
      queryClient.clear();
      await router.invalidate();
      router.history.push(target);
    },
  });
  return (
    <div className="grid gap-6">
      <SignedOutHeading title="Sign in" />
      <ContinueWithGitHub redirect={props.redirect} error={props.error} />
      <form noValidate className="grid gap-4" onSubmit={submitForm(form, { leavesPage: true })}>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="email">Email</FieldLabel>
            <form.Field name="email">
              {(field) => <FieldInput field={field} type="email" autoComplete="email" autoFocus />}
            </form.Field>
          </Field>
          <Field>
            <div className="flex items-baseline justify-between gap-2">
              <FieldLabel htmlFor="password">Password</FieldLabel>
              <Link to="/forgot-password" className="ix-link text-sm text-muted-foreground">
                Forgot it?
              </Link>
            </div>
            <form.Field name="password">
              {(field) => (
                <FieldInput field={field} type="password" autoComplete="current-password" />
              )}
            </form.Field>
          </Field>
        </FieldGroup>
        <Button type="submit" className="w-full">
          <BusyLabel>Sign in</BusyLabel>
        </Button>
      </form>
      <Text render={<p />} className="text-center">
        New to sbx?{" "}
        <Link
          to="/sign-up"
          search={{ redirect: props.redirect }}
          className="ix-link text-foreground"
        >
          Create an account
        </Link>
      </Text>
    </div>
  );
}
