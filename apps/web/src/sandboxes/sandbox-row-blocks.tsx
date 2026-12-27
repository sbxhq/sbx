import type * as React from "react";

/**
 * A grouped row: three blocks of two lines each, aligned down the list. Which sandbox and who
 * started it (`SandboxRowName`), its state and why (`SandboxRowState`), and when. On a phone, the
 * first two.
 */
export function SandboxRowBlocks(props: { when: string; children: React.ReactNode }) {
  return (
    <span className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1.4fr)_6rem]">
      {props.children}
      <span className="hidden text-right text-muted-foreground tabular-nums md:block">
        {props.when}
      </span>
    </span>
  );
}
