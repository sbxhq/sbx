import { viewedOrganization } from "../shared/viewed-organization.ts";

const storageKey = () => `sbx-get-started-skipped:${viewedOrganization() ?? ""}`;

/**
 * Whether the person left Get started for the app in the organization this tab shows. Kept in this
 * browser, like the setup they follow.
 */
export const skippedGetStarted = () => {
  try {
    return localStorage.getItem(storageKey()) !== null;
  } catch {
    return false;
  }
};

export const skipGetStarted = () => {
  try {
    localStorage.setItem(storageKey(), "true");
  } catch {
    // Without storage, the organization's address keeps opening Get started.
  }
};
