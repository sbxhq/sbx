import { createContext } from "react";

/** Where a settings section's header action goes: the page header's right side, once it's drawn. */
export const HeaderActionsSlot = createContext<HTMLElement | null>(null);
