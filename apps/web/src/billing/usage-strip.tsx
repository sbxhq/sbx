import { PLAN_NAMES, Plans } from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import { Meter } from "@sbx/ui/components/meter";
import { StripCard } from "@sbx/ui/components/strip";
import { Text } from "@sbx/ui/components/text";
import { Link } from "@tanstack/react-router";

import { useAllows } from "../account/use-allows.ts";
import { useBilling } from "./use-billing.ts";
import { useSlug } from "../organizations/use-slug.ts";

const DAY = 24 * 60 * 60 * 1000;

/**
 * On Free or its trial, and only for who pays: running sandboxes against the limit, the trial's
 * days left, and the way past them.
 */
export function UsageStrip() {
  const slug = useSlug();
  const { allowed } = useAllows("manageBilling");
  const billing = useBilling({ enabled: allowed });
  if (!allowed || billing.data === undefined) return null;
  const { plan, usage, limits, subscription } = billing.data;
  const trialing = subscription?.status === "trialing";
  if (plan !== Plans.Free && !trialing) return null;
  let title = PLAN_NAMES[plan];
  if (subscription !== null && trialing) {
    // Counted from when it was read: a page opened before the trial started would count a day more.
    const msLeft = subscription.currentPeriodEnd.getTime() - billing.dataUpdatedAt;
    const daysLeft = Math.max(1, Math.ceil(msLeft / DAY));
    title = `${PLAN_NAMES[plan]} trial, ${daysLeft} days left`;
    if (daysLeft === 1) title = `${PLAN_NAMES[plan]} trial, 1 day left`;
  }
  return (
    <StripCard>
      <span className="flex items-center justify-between gap-2">
        <span className="grid">
          <Text variant="title">{title}</Text>
          <Text variant="detail" className="tabular-nums">
            {usage.runningSandboxes.toLocaleString()} of {limits.runningSandboxes.toLocaleString()}{" "}
            running
          </Text>
        </span>
        <Button
          size="sm"
          variant="outline"
          nativeButton={false}
          render={<Link to="/$slug/settings/$section" params={{ slug, section: "billing" }} />}
        >
          Upgrade
        </Button>
      </span>
      <Meter
        value={usage.runningSandboxes}
        max={limits.runningSandboxes}
        track="strip"
        aria-label="Running sandboxes"
      />
    </StripCard>
  );
}
