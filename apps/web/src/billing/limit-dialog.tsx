import { PLAN_LIMITS, PLAN_NAMES, type Plan, Plans } from "@sbx/contract";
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
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import type * as React from "react";

import { useAllows } from "../account/use-allows.ts";
import { CreateTeamDialog } from "../organizations/create-team-dialog.tsx";
import { useSlug } from "../organizations/use-slug.ts";

export type LimitReached = {
  kind: "running-sandboxes" | "repositories";
  plan: Plan;
  limit: number;
};

const NEXT_PLAN: { readonly [Name in Plan]: Plan | null } = {
  [Plans.Free]: Plans.Pro,
  [Plans.Pro]: Plans.Team,
  [Plans.Team]: null,
};

const titleOf = (limitReached: LimitReached) => {
  const plan = PLAN_NAMES[limitReached.plan];
  if (limitReached.kind === "running-sandboxes") {
    if (limitReached.limit === 1) return `${plan} runs 1 sandbox at a time`;
    return `${plan} runs ${limitReached.limit} sandboxes at a time`;
  }
  if (limitReached.limit === 1) return `${plan} has 1 repository`;
  return `${plan} has ${limitReached.limit} repositories`;
};

const nextPlanOffers = (limitReached: LimitReached, plan: Plan) => {
  const limits = PLAN_LIMITS[plan];
  if (limitReached.kind === "running-sandboxes") {
    return `${PLAN_NAMES[plan]} runs ${limits.runningSandboxes}.`;
  }
  if (limits.repositories === null) return `${PLAN_NAMES[plan]} has no limit.`;
  return `${PLAN_NAMES[plan]} has ${limits.repositories}.`;
};

/**
 * The plan's limit, asked at the moment someone needs more: what makes room without paying, the
 * children (Close when there's none), and the upgrade for who pays. A member is told who can
 * upgrade instead.
 */
export function LimitDialog(props: {
  limitReached: LimitReached | null;
  onOpenChange: (open: boolean) => void;
  children?: React.ReactNode;
}) {
  const slug = useSlug();
  const manageBilling = useAllows("manageBilling");
  const { limitReached } = props;
  const [creatingTeam, setCreatingTeam] = useState(false);
  let detail = "";
  let upgrade: React.ReactNode = null;
  let nextPlan: Plan | null = null;
  if (limitReached !== null) nextPlan = NEXT_PLAN[limitReached.plan];
  if (limitReached !== null && nextPlan !== null && manageBilling.allowed) {
    detail = nextPlanOffers(limitReached, nextPlan);
    upgrade = (
      <Button
        nativeButton={false}
        render={<Link to="/$slug/settings/$section" params={{ slug, section: "billing" }} />}
        onClick={() => props.onOpenChange(false)}
      >
        Upgrade to {PLAN_NAMES[nextPlan]}
      </Button>
    );
  }
  // Pro is only ever a person's own: Team is a new team beside it, not a bigger plan for this one.
  if (upgrade !== null && nextPlan === Plans.Team) {
    upgrade = (
      <Button
        onClick={() => {
          props.onOpenChange(false);
          setCreatingTeam(true);
        }}
      >
        Create a team
      </Button>
    );
  }
  if (nextPlan !== null && !manageBilling.allowed) detail = `${manageBilling.whoMay} Ask them.`;
  return (
    <>
      <Dialog open={limitReached !== null} onOpenChange={props.onOpenChange}>
        <DialogContent size="md">
          <DialogHeader>
            <DialogTitle>{limitReached !== null && titleOf(limitReached)}</DialogTitle>
            <DialogDescription>{detail}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            {props.children ?? (
              <DialogClose render={<Button variant="outline" />}>Close</DialogClose>
            )}
            {upgrade}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <CreateTeamDialog open={creatingTeam} onOpenChange={setCreatingTeam} />
    </>
  );
}
