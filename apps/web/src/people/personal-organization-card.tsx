import { Button } from "@sbx/ui/components/button";
import { Card, CardContent } from "@sbx/ui/components/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@sbx/ui/components/empty";
import { PlusIcon, UserIcon } from "lucide-react";
import { useState } from "react";

import { CreateTeamDialog } from "../organizations/create-team-dialog.tsx";

export function PersonalOrganizationCard() {
  const [creatingTeam, setCreatingTeam] = useState(false);
  return (
    <Card>
      <CardContent>
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <UserIcon />
            </EmptyMedia>
            <EmptyTitle>This is your personal organization</EmptyTitle>
            <EmptyDescription>
              It&apos;s just you. Create a team to invite people and work together.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={() => setCreatingTeam(true)}>
              <PlusIcon />
              Create team
            </Button>
          </EmptyContent>
        </Empty>
      </CardContent>
      <CreateTeamDialog open={creatingTeam} onOpenChange={setCreatingTeam} />
    </Card>
  );
}
