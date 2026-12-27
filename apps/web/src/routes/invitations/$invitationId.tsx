import { InvitationId } from "@sbx/contract";
import { noop } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useState } from "react";

import { authClient } from "../../account/auth-client.ts";
import { gitHubAppQuery } from "../../account/use-github-app.ts";
import { AnswerInvitation } from "../../invitations/answer-invitation.tsx";
import { JoinInvitation } from "../../invitations/join-invitation.tsx";
import { NoLongerValid } from "../../invitations/no-longer-valid.tsx";
import { SignedOutLayout } from "../../shared/signed-out-layout.tsx";
import { SignedOutLoading } from "../../shared/signed-out-loading.tsx";

export const Route = createFileRoute("/invitations/$invitationId")({
  validateSearch: Schema.toStandardSchemaV1(
    Schema.Struct({
      mode: Schema.optional(Schema.Literals(["sign-in", "existing-account"])),
      error: Schema.optional(Schema.String),
      key: Schema.optional(Schema.String),
    }),
  ),
  // Whether GitHub sign-in is offered; asking starts loading sbx's API client right away.
  loader: ({ context }) => void context.queryClient.query(gitHubAppQuery).catch(noop),
  component: InvitationPage,
});

function InvitationPage() {
  const { invitationId } = Route.useParams();
  const { mode, error, key } = Route.useSearch();
  const session = authClient.useSession();
  const [joining, setJoining] = useState(false);
  const signedOut = !session.isPending && (session.data === null || joining);
  return (
    <SignedOutLayout>
      {session.isPending && <SignedOutLoading />}
      {signedOut && !Schema.is(InvitationId)(invitationId) && <NoLongerValid />}
      {signedOut && Schema.is(InvitationId)(invitationId) && (
        <JoinInvitation
          key={invitationId}
          invitationId={invitationId}
          invitationKey={key}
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
    </SignedOutLayout>
  );
}
