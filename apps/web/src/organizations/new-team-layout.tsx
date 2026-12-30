import { type ReactNode, useState } from "react";

import { SbxWordmark } from "../shared/sbx-wordmark.tsx";
import { SplitAside } from "../shared/split-aside.tsx";
import { SplitLayout } from "../shared/split-layout.tsx";
import { keptTeamName } from "./kept-team-name.ts";
import { NewTeam } from "./new-team.ts";
import { NewTeamOrder } from "./new-team-order.tsx";

/**
 * Creating a team, split as Get started is: its name, and once it is paid the wait for it,
 * on the left, and what is being bought on the right.
 */
export function NewTeamLayout(props: { children: ReactNode }) {
  const [name, setName] = useState(keptTeamName);
  return (
    <SplitLayout>
      <div className="flex flex-col gap-10 p-6 md:p-10">
        <header className="flex [&>a]:mb-0">
          <SbxWordmark />
        </header>
        <NewTeam value={{ name, setName }}>{props.children}</NewTeam>
      </div>
      <SplitAside>
        <NewTeamOrder name={name} />
      </SplitAside>
    </SplitLayout>
  );
}
