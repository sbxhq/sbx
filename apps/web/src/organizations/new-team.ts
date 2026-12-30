import { createContext } from "react";

/** The new team's name as it is typed: the form sets it, the order beside it shows it. */
export const NewTeam = createContext<{
  readonly name: string;
  readonly setName: (name: string) => void;
}>({ name: "", setName: () => undefined });
