import * as Schema from "effect/Schema";
import {
  BotIcon,
  CreditCardIcon,
  SettingsIcon,
  PuzzleIcon,
  ServerIcon,
  UserIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react";

/** A settings section, by the last part of its path: `/<slug>/settings/<section>`. */
export const SettingsSection = Schema.Literals([
  "general",
  "providers",
  "services",
  "people",
  "billing",
  "profile",
  "coding-agents",
]);
export type SettingsSection = typeof SettingsSection.Type;

export const isSettingsSection = Schema.is(SettingsSection);

export type SettingsEntry = { section: SettingsSection; label: string; icon: LucideIcon };

/** The team's sections, the same for everyone in it. */
export const TEAM_SECTIONS: ReadonlyArray<SettingsEntry> = [
  { section: "general", label: "General", icon: SettingsIcon },
  { section: "providers", label: "Providers", icon: ServerIcon },
  { section: "services", label: "Services", icon: PuzzleIcon },
  { section: "people", label: "People", icon: UsersIcon },
  { section: "billing", label: "Plan and billing", icon: CreditCardIcon },
  { section: "coding-agents", label: "Coding agents", icon: BotIcon },
];

/** The person's own sections, which follow them into every team. */
export const PERSONAL_SECTIONS: ReadonlyArray<SettingsEntry> = [
  { section: "profile", label: "Profile", icon: UserIcon },
];

export const labelOf = (settingsSection: SettingsSection) =>
  [...TEAM_SECTIONS, ...PERSONAL_SECTIONS].find((entry) => entry.section === settingsSection)
    ?.label ?? "";
