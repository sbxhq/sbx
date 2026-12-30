/** Kept in the tab while the person pays on the provider's page, so every way back knows the name. */
const KEY = "sbx-new-team-name";

export const keptTeamName = () => window.sessionStorage.getItem(KEY) ?? "";
export const keepTeamName = (name: string) => window.sessionStorage.setItem(KEY, name);
export const forgetTeamName = () => window.sessionStorage.removeItem(KEY);
