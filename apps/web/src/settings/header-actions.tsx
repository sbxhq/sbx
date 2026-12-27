import type * as React from "react";
import { use } from "react";
import { createPortal } from "react-dom";

import { HeaderActionsSlot } from "./header-actions-slot.ts";

/**
 * A settings section's main action, drawn in the page header as Repositories and Sandboxes draw
 * theirs. It stays in the section's tree, so it keeps the section's state.
 */
export function HeaderActions(props: { children: React.ReactNode }) {
  const slot = use(HeaderActionsSlot);
  if (slot === null) return null;
  return createPortal(props.children, slot);
}
