import {
  type RepositoryId,
  type RepositoryVariableDetails,
  RepositoryVariableTypes,
} from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import { Badge } from "@sbx/ui/components/badge";
import { Button } from "@sbx/ui/components/button";
import { Card, CardContent } from "@sbx/ui/components/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@sbx/ui/components/dialog";
import { DropdownMenuItem } from "@sbx/ui/components/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@sbx/ui/components/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@sbx/ui/components/input-group";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@sbx/ui/components/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@sbx/ui/components/select";
import { Spinner } from "@sbx/ui/components/spinner";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Schema from "effect/Schema";
import { CodeIcon, EyeIcon, EyeOffIcon, LockIcon, SearchIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { RowActions } from "../people/row-actions.tsx";
import { runApi } from "../shared/api.ts";
import { ConfirmDialog } from "../shared/confirm-dialog.tsx";
import { VariableForm } from "./variable-form.tsx";

const HIDDEN_VALUE = "••••••••••••";

function VariableValue(props: { readonly repositoryVariable: RepositoryVariableDetails }) {
  const { repositoryVariable } = props;
  const [revealed, setRevealed] = useState(false);
  if (repositoryVariable.valueMissing) return <Badge variant="destructive">Not set</Badge>;
  if (repositoryVariable.value === null) {
    return (
      <span className="flex items-center gap-1 text-muted-foreground">
        <span className="flex size-6 items-center justify-center" title="Secret: not shown">
          <LockIcon className="size-3" />
        </span>
        <span className="font-mono text-xs">{HIDDEN_VALUE}</span>
      </span>
    );
  }
  if (!revealed) {
    return (
      <span className="flex items-center gap-1">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Show ${repositoryVariable.name}`}
          onClick={() => setRevealed(true)}
        >
          <EyeIcon />
        </Button>
        <span className="font-mono text-xs">{HIDDEN_VALUE}</span>
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`Hide ${repositoryVariable.name}`}
        onClick={() => setRevealed(false)}
      >
        <EyeOffIcon />
      </Button>
      <span className="font-mono text-xs break-all">{repositoryVariable.value}</span>
    </span>
  );
}

const VariableOrder = Schema.Literals(["updated", "name"]);
type VariableOrder = typeof VariableOrder.Type;

const VARIABLE_ORDERS = [
  { value: "updated", label: "Last Updated" },
  { value: "name", label: "Name" },
] as const;

const typeLabelOf = (repositoryVariableDetails: RepositoryVariableDetails) => {
  if (repositoryVariableDetails.type === RepositoryVariableTypes.Secret) return "Secret";
  return "Config";
};

const RELATIVE_TIME = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const RELATIVE_TIME_UNITS = [
  { unit: "year", seconds: 31_536_000 },
  { unit: "month", seconds: 2_592_000 },
  { unit: "week", seconds: 604_800 },
  { unit: "day", seconds: 86_400 },
  { unit: "hour", seconds: 3600 },
  { unit: "minute", seconds: 60 },
] as const;

/** Measured from when the list was read, so rendering stays pure. */
const updatedAgoOf = (updatedAt: Date, readAt: number) => {
  const seconds = Math.round((updatedAt.getTime() - readAt) / 1000);
  const relativeTimeUnit = RELATIVE_TIME_UNITS.find(
    ({ seconds: unitSeconds }) => Math.abs(seconds) >= unitSeconds,
  );
  if (relativeTimeUnit === undefined) return "just now";
  return RELATIVE_TIME.format(
    Math.round(seconds / relativeTimeUnit.seconds),
    relativeTimeUnit.unit,
  );
};

const orderedVariables = (
  repositoryVariables: ReadonlyArray<RepositoryVariableDetails>,
  variableOrder: VariableOrder,
) => {
  if (variableOrder === "name") {
    return repositoryVariables.toSorted((left, right) => left.name.localeCompare(right.name));
  }
  return repositoryVariables.toSorted(
    (left, right) => right.updatedAt.getTime() - left.updatedAt.getTime(),
  );
};

export function VariablesCard(props: { readonly repositoryId: RepositoryId }) {
  const { repositoryId } = props;
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [variableOrder, setVariableOrder] = useState<VariableOrder>("updated");
  const [editedVariable, setEditedVariable] = useState<RepositoryVariableDetails>();
  const [removedVariable, setRemovedVariable] = useState<RepositoryVariableDetails>();
  const repositoryVariables = useQuery({
    queryKey: ["repository-variables", repositoryId],
    queryFn: ({ signal }) =>
      runApi(
        (client) => client.repositoryVariable.repositoryVariables({ params: { repositoryId } }),
        signal,
      ),
  });
  const removeRepositoryVariable = useMutation({
    mutationFn: (name: string) =>
      runApi((client) =>
        client.repositoryVariable.removeRepositoryVariable({ params: { repositoryId, name } }),
      ),
    onSuccess: (_, name) => {
      toast.success(`Removed ${name}. Running sandboxes keep it until they restart.`);
      setRemovedVariable(undefined);
      return queryClient.invalidateQueries({ queryKey: ["repository-variables", repositoryId] });
    },
    onError: (error) => toast.error(`Could not remove: ${errorMessage(error)}`),
  });
  const shownVariables = orderedVariables(
    (repositoryVariables.data ?? []).filter(({ name }) =>
      name.toLowerCase().includes(search.trim().toLowerCase()),
    ),
    variableOrder,
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="font-heading text-sm font-medium">Environment Variables</h2>
        <p className="text-xs/relaxed text-muted-foreground">
          Every sandbox of this repository gets these in its env when it starts: keys, tokens,
          settings. The recipe&apos;s own env wins over a variable of the same name.
        </p>
      </div>
      <VariableForm repositoryId={repositoryId} />
      {repositoryVariables.isPending && <Spinner />}
      {repositoryVariables.isError && (
        <Alert variant="destructive">
          <AlertTitle>Could not load the variables</AlertTitle>
          <AlertDescription>{errorMessage(repositoryVariables.error)}</AlertDescription>
        </Alert>
      )}
      {repositoryVariables.isSuccess && repositoryVariables.data.length === 0 && (
        <Card>
          <CardContent>
            <Empty>
              <EmptyHeader>
                <EmptyTitle>No variables yet</EmptyTitle>
                <EmptyDescription>
                  Add them above, or run sbx env import with a .env from a terminal.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </CardContent>
        </Card>
      )}
      {repositoryVariables.isSuccess && repositoryVariables.data.length > 0 && (
        <div className="flex flex-col gap-3">
          <div className="flex gap-2">
            <InputGroup>
              <InputGroupInput
                placeholder="Search..."
                aria-label="Search variables"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <InputGroupAddon>
                <SearchIcon />
              </InputGroupAddon>
            </InputGroup>
            <Select
              items={VARIABLE_ORDERS}
              value={variableOrder}
              onValueChange={(value) => {
                if (Schema.is(VariableOrder)(value)) setVariableOrder(value);
              }}
            >
              <SelectTrigger aria-label="Order" className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {VARIABLE_ORDERS.map((order) => (
                  <SelectItem key={order.value} value={order.value}>
                    {order.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Card size="sm">
            <CardContent>
              <ItemGroup variant="divided">
                {shownVariables.map((repositoryVariable) => (
                  <Item key={repositoryVariable.id} size="xs">
                    <ItemMedia variant="icon">
                      <CodeIcon />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>
                        <span className="font-mono">{repositoryVariable.name}</span>
                      </ItemTitle>
                      <ItemDescription>{typeLabelOf(repositoryVariable)}</ItemDescription>
                    </ItemContent>
                    <div className="min-w-0 flex-1">
                      <VariableValue repositoryVariable={repositoryVariable} />
                    </div>
                    <ItemActions>
                      <ItemDescription title={repositoryVariable.updatedAt.toLocaleString()}>
                        Updated{" "}
                        {updatedAgoOf(
                          repositoryVariable.updatedAt,
                          repositoryVariables.dataUpdatedAt,
                        )}
                      </ItemDescription>
                      <RowActions label={`Actions for ${repositoryVariable.name}`}>
                        <DropdownMenuItem onClick={() => setEditedVariable(repositoryVariable)}>
                          Edit
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          variant="destructive"
                          onClick={() => setRemovedVariable(repositoryVariable)}
                        >
                          Remove
                        </DropdownMenuItem>
                      </RowActions>
                    </ItemActions>
                  </Item>
                ))}
              </ItemGroup>
            </CardContent>
          </Card>
        </div>
      )}
      <Dialog
        open={editedVariable !== undefined}
        onOpenChange={(open) => {
          if (!open) setEditedVariable(undefined);
        }}
      >
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Edit {editedVariable?.name}</DialogTitle>
            <DialogDescription>
              Sandboxes get the new value when they next start or restart.
            </DialogDescription>
          </DialogHeader>
          {editedVariable !== undefined && (
            <VariableForm
              key={editedVariable.id}
              repositoryId={repositoryId}
              editedVariable={editedVariable}
              onSaved={() => setEditedVariable(undefined)}
            />
          )}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={removedVariable !== undefined}
        onOpenChange={(open) => {
          if (!open) setRemovedVariable(undefined);
        }}
        title={`Remove ${removedVariable?.name ?? "the variable"}?`}
        description="Sandboxes that start from now on don't get it. Running ones keep it until they restart."
        confirmLabel="Remove"
        pending={removeRepositoryVariable.isPending}
        onConfirm={() => {
          if (removedVariable !== undefined) removeRepositoryVariable.mutate(removedVariable.name);
        }}
      />
    </div>
  );
}
