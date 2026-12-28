import type { SandboxDetails } from "@sbx/contract";
import { Badge } from "@sbx/ui/components/badge";
import { StatusDot } from "@sbx/ui/components/status-dot";
import { Tray, TrayRow, TrayRowLink, TrayRowMenuSlot } from "@sbx/ui/components/tray";
import { Link } from "@tanstack/react-router";
import type * as React from "react";

import { useCurrentAccount } from "../account/use-current-account.ts";
import { relativeTime } from "../shared/relative-time.ts";
import { useNow } from "../shared/use-now.ts";
import { useRovingFocus } from "../shared/use-roving-focus.ts";
import { SandboxMenu } from "./sandbox-menu.tsx";
import { SandboxRowBlocks } from "./sandbox-row-blocks.tsx";
import { SandboxRowName } from "./sandbox-row-name.tsx";
import { SandboxRowState } from "./sandbox-row-state.tsx";
import { SandboxSkeletonRows } from "./sandbox-skeleton-rows.tsx";
import { sandboxStatusOf } from "./sandbox-status-of.ts";
import { type SandboxAccess, useSandboxAccessOf } from "./use-sandbox-access.ts";
import { useSandboxNameOf } from "./use-sandbox-name-of.ts";
import { useSlug } from "../organizations/use-slug.ts";

/** Enough skeleton rows to fill a screen; more would only cost time. */
const SKELETON_ROWS_AT_MOST = 12;

/**
 * A tray of sandboxes, yours first, then the newest; arrows move between them. Until the account
 * says which are yours its rows are skeletons, so they never reorder under the pointer.
 */
export function SandboxRows(props: {
  label: string;
  sandboxes: ReadonlyArray<SandboxDetails>;
  children?: React.ReactNode;
}) {
  const now = useNow(false);
  const currentAccount = useCurrentAccount();
  const accessOf = useSandboxAccessOf();
  const userId = currentAccount.data?.user.id;
  const sorted = props.sandboxes.toSorted((first, second) => {
    const yoursFirst =
      Number(second.createdByUserId === userId) - Number(first.createdByUserId === userId);
    if (yoursFirst !== 0) return yoursFirst;
    return second.createdAt.getTime() - first.createdAt.getTime();
  });
  const { rowLink, tabIndexOf } = useRovingFocus(sorted.length);
  if (currentAccount.isPending && sorted.length > 0) {
    return (
      <Tray aria-label={props.label}>
        {props.children}
        <SandboxSkeletonRows count={Math.min(sorted.length, SKELETON_ROWS_AT_MOST)} />
      </Tray>
    );
  }
  return (
    <Tray aria-label={props.label}>
      {props.children}
      {sorted.map((sandbox, index) => (
        <SandboxRow
          key={sandbox.id}
          sandbox={sandbox}
          access={accessOf(sandbox)}
          now={now}
          link={rowLink(index)}
          menuTabIndex={tabIndexOf(index)}
        />
      ))}
    </Tray>
  );
}

function SandboxRow(props: {
  sandbox: SandboxDetails;
  access: SandboxAccess;
  now: number;
  link: ReturnType<ReturnType<typeof useRovingFocus>["rowLink"]>;
  menuTabIndex: number;
}) {
  const slug = useSlug();
  const { sandbox, access } = props;
  const status = sandboxStatusOf(sandbox, props.now);
  const sandboxNameOf = useSandboxNameOf();
  return (
    <TrayRow variant="link" lazy>
      <TrayRowLink
        {...props.link}
        render={<Link to="/$slug/sandboxes/$sandboxId" params={{ slug, sandboxId: sandbox.id }} />}
      >
        <SandboxRowBlocks when={relativeTime(sandbox.createdAt, props.now)}>
          <SandboxRowName startedBy={access.startedBy}>
            <span className="truncate">{sandboxNameOf(sandbox)}</span>
            {access.kind !== null && <Badge variant="secondary">{access.kind}</Badge>}
          </SandboxRowName>
          <SandboxRowState detail={status.detail}>
            <StatusDot tone={status.tone} />
            {status.label}
          </SandboxRowState>
        </SandboxRowBlocks>
      </TrayRowLink>
      <TrayRowMenuSlot>
        <SandboxMenu sandbox={sandbox} access={access} tabIndex={props.menuTabIndex} />
      </TrayRowMenuSlot>
    </TrayRow>
  );
}
