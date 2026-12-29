import { PLAN_NAMES, Plans } from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import { Link } from "@tanstack/react-router";

import { useAllows } from "../account/use-allows.ts";
import { useCurrentAccount } from "../account/use-current-account.ts";
import { useSlug } from "../organizations/use-slug.ts";
import { RowMessage } from "../shared/row-message.tsx";

/**
 * The first row of a list the organization's plan doesn't have: the plan that does, and the way
 * there for who pays. A member is told who can upgrade instead.
 */
export function NeedsPaidPlanRow(props: { what: string }) {
  const slug = useSlug();
  const manageBilling = useAllows("manageBilling");
  const currentAccount = useCurrentAccount();
  let paidPlan: string = PLAN_NAMES[Plans.Team];
  if (currentAccount.data?.currentOrganization.personal === true) paidPlan = PLAN_NAMES[Plans.Pro];
  const title = `${props.what} need the ${paidPlan} plan`;
  if (!manageBilling.allowed) return <RowMessage title={title} detail={manageBilling.whoMay} />;
  return (
    <RowMessage title={title}>
      <Button
        variant="outline"
        nativeButton={false}
        render={<Link to="/$slug/settings/$section" params={{ slug, section: "billing" }} />}
      >
        Upgrade to {paidPlan}
      </Button>
    </RowMessage>
  );
}
