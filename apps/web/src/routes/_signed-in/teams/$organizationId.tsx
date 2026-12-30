import { OrganizationId } from "@sbx/contract";
import { createFileRoute, notFound, rootRouteId } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { OpenPaidTeam } from "../../../organizations/open-paid-team.tsx";
import { SignedOutLayout } from "../../../shared/signed-out-layout.tsx";

/** Where the payment provider's checkout for a new team sends the person after paying. */
export const Route = createFileRoute("/_signed-in/teams/$organizationId")({
  params: {
    parse: (params) =>
      Option.match(Schema.decodeOption(OrganizationId)(params.organizationId), {
        onNone: () => {
          throw notFound({ routeId: rootRouteId });
        },
        onSome: (organizationId) => ({ organizationId }),
      }),
  },
  component: PaidTeamPage,
});

function PaidTeamPage() {
  const { organizationId } = Route.useParams();
  return (
    <SignedOutLayout>
      <OpenPaidTeam organizationId={organizationId} />
    </SignedOutLayout>
  );
}
