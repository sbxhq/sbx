import { InvitationId } from "@sbx/contract";
import { Spinner } from "@sbx/ui/components/spinner";
import { createFileRoute } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useState } from "react";

import { authClient } from "../../account/auth-client.ts";
import { AnswerInvitation } from "../../invitations/answer-invitation.tsx";
import { JoinInvitation } from "../../invitations/join-invitation.tsx";
import { NoLongerValid } from "../../invitations/no-longer-valid.tsx";

export const Route = createFileRoute("/invitations/$invitationId")({
  validateSearch: Schema.toStandardSchemaV1(
    Schema.Struct({
      mode: Schema.optional(Schema.Literals(["sign-in", "existing-account"])),
      error: Schema.optional(Schema.String),
    }),
  ),
  component: InvitationPage,
});

function InvitationPage() {
  const { invitationId } = Route.useParams();
  const { mode, error } = Route.useSearch();
  const session = authClient.useSession();
  const [joining, setJoining] = useState(false);
  const signedOut = !session.isPending && (session.data === null || joining);

  return (
    <div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="w-full max-w-sm">
        {session.isPending && <Spinner />}
        {signedOut && !Schema.is(InvitationId)(invitationId) && <NoLongerValid />}
        {signedOut && Schema.is(InvitationId)(invitationId) && (
          <JoinInvitation
            key={invitationId}
            invitationId={invitationId}
            mode={mode}
            error={error}
            onJoining={setJoining}
          />
        )}
        {session.data && !joining && (
          <AnswerInvitation
            key={invitationId}
            invitationId={invitationId}
            email={session.data.user.email}
          />
        )}
      </div>
    </div>
  );
}
