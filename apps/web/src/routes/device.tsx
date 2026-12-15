import { createFileRoute, redirect } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { ApproveDevice } from "../account/approve-device.tsx";
import { authClient } from "../account/auth-client.ts";
import { EnterDeviceCode } from "../account/enter-device-code.tsx";

export const Route = createFileRoute("/device")({
  // Better Auth names the parameter in the link `sbx login` opens (RFC 8628).
  validateSearch: Schema.toStandardSchemaV1(
    Schema.Struct({ user_code: Schema.optional(Schema.String) }),
  ),
  beforeLoad: async ({ location }) => {
    const session = await authClient.getSession();
    if (session.data === null) {
      throw redirect({ to: "/sign-in", search: { redirect: location.href } });
    }
    return { session: session.data };
  },
  component: DevicePage,
});

function DevicePage() {
  const search = Route.useSearch();
  const { session } = Route.useRouteContext();
  return (
    <div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="w-full max-w-sm">
        {search.user_code === undefined && <EnterDeviceCode />}
        {search.user_code !== undefined && (
          <ApproveDevice
            key={search.user_code}
            userCode={search.user_code}
            user={{ name: session.user.name, email: session.user.email }}
          />
        )}
      </div>
    </div>
  );
}
