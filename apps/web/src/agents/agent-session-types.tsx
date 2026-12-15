import type { AgentAccountDetails, AgentVendorDetails } from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@sbx/ui/components/empty";
import { Item, ItemActions, ItemContent, ItemGroup, ItemTitle } from "@sbx/ui/components/item";
import { CopyIcon, GitBranchIcon } from "lucide-react";
import { toast } from "sonner";

const copySessionType = (name: string) =>
  navigator.clipboard.writeText(name).then(
    () => toast.success(`Copied ${name}`),
    () => toast.error("Could not copy; select it and copy it."),
  );

export function AgentSessionTypes(props: {
  readonly agentVendor: AgentVendorDetails;
  readonly agentAccount: AgentAccountDetails;
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-medium">
          {props.agentVendor.name} {props.agentVendor.sessionTypeLabel.toLowerCase()}
        </h3>
        <p className="text-muted-foreground">{props.agentVendor.sessionTypeHelp}</p>
      </div>
      {props.agentAccount.sessionTypes.length === 0 && (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <GitBranchIcon />
            </EmptyMedia>
            <EmptyTitle>No repositories yet</EmptyTitle>
            <EmptyDescription>
              Each repository the team adds to sbx becomes one, named after it.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {props.agentAccount.sessionTypes.length > 0 && (
        <ItemGroup>
          {props.agentAccount.sessionTypes.map((sessionType) => (
            <Item key={sessionType.repositoryId} variant="outline" size="sm">
              <ItemContent>
                <ItemTitle>
                  <code>{sessionType.name}</code>
                </ItemTitle>
              </ItemContent>
              <ItemActions>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Copy ${sessionType.name}, for ${sessionType.repositoryFullName}`}
                  onClick={() => copySessionType(sessionType.name)}
                >
                  <CopyIcon />
                </Button>
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
      )}
    </div>
  );
}
