import { EmailAddress, EnteredPassword } from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@sbx/ui/components/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@sbx/ui/components/field";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { FieldInput } from "../shared/field-input.tsx";
import { submitForm } from "../shared/submit-form.ts";
import { authCall, authClient, pathInsideApp } from "./auth-client.ts";
import { ContinueWithGitHub } from "./continue-with-github.tsx";
import { SignInStatus } from "./sign-in-status.tsx";

const SignInValues = Schema.Struct({ email: EmailAddress, password: EnteredPassword });

export function SignInForm({
  redirect,
  error,
}: {
  redirect: string | undefined;
  error: string | undefined;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const target = pathInsideApp(redirect);
  const signIn = useMutation({
    mutationFn: (values: typeof SignInValues.Type) =>
      authCall(authClient.signIn.email({ ...values, callbackURL: target })),
    onSuccess: async () => {
      // The server answers `/api` itself (signing in to a private preview starts there).
      if (target.startsWith("/api/")) return window.location.assign(target);
      queryClient.clear();
      await router.invalidate();
      router.history.push(target);
    },
  });
  const form = useForm({
    defaultValues: { email: "", password: "" },
    validators: { onSubmit: Schema.toStandardSchemaV1(SignInValues) },
    onSubmit: ({ value }) => signIn.mutate(value),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Sign in to sbx</CardTitle>
        <CardDescription>Welcome back.</CardDescription>
      </CardHeader>
      <CardContent>
        <form noValidate onSubmit={submitForm(form)}>
          <FieldGroup>
            <ContinueWithGitHub redirect={redirect} error={error} />
            <Field>
              <FieldLabel htmlFor="email">Email</FieldLabel>
              <form.Field name="email">
                {(field) => <FieldInput field={field} type="email" autoComplete="email" />}
              </form.Field>
            </Field>
            <Field>
              <div className="flex items-center">
                <FieldLabel htmlFor="password">Password</FieldLabel>
                <Link
                  to="/forgot-password"
                  className="ml-auto text-xs text-muted-foreground underline underline-offset-4 hover:text-primary"
                >
                  Forgot your password?
                </Link>
              </div>
              <form.Field name="password">
                {(field) => (
                  <FieldInput field={field} type="password" autoComplete="current-password" />
                )}
              </form.Field>
            </Field>
            <SignInStatus error={signIn.error} />
            <Field>
              <Button type="submit" disabled={signIn.isPending}>
                Sign in
              </Button>
              <FieldDescription className="text-center">
                Don&apos;t have an account?{" "}
                <Link to="/sign-up" search={{ redirect }}>
                  Sign up
                </Link>
              </FieldDescription>
            </Field>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  );
}
