import { SkeletonRows } from "../shared/skeleton-rows.tsx";
import { SandboxRowBlocks } from "./sandbox-row-blocks.tsx";
import { SandboxRowName } from "./sandbox-row-name.tsx";
import { SandboxRowState } from "./sandbox-row-state.tsx";

/** A first visit's rows, shaped like a sandbox's, as many as the page knows of. */
export function SandboxSkeletonRows(props: { count?: number | undefined }) {
  return (
    <SkeletonRows count={props.count}>
      <SandboxRowBlocks when="2 h ago">
        <SandboxRowName startedBy="You" branch="main">
          main-dec30-1810
        </SandboxRowName>
        <SandboxRowState detail="for 2 h 14 min">Running</SandboxRowState>
      </SandboxRowBlocks>
    </SkeletonRows>
  );
}
