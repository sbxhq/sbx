import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import {
  BranchName,
  DEFAULT_IDLE_TIMEOUT_MINUTES,
  type RepositoryDetails,
  type RepositoryId,
  RunningSandboxLimitReached,
  type SandboxDetails,
  SandboxName,
  ServicesNotConnected,
  fullNameOf,
} from "@sbx/contract";
import {
  Autocomplete,
  AutocompleteContent,
  AutocompleteEmpty,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
} from "@sbx/ui/components/autocomplete";
import { BusyButton, BusyLabel } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@sbx/ui/components/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@sbx/ui/components/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@sbx/ui/components/select";
import { useForm } from "@tanstack/react-form";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { type LimitReached, LimitDialog } from "../billing/limit-dialog.tsx";
import { billingQuery } from "../billing/use-billing.ts";
import { useServices } from "../services/use-services.ts";
import { FieldInput } from "../shared/field-input.tsx";
import { runApi } from "../shared/run-api.ts";
import { submitForm } from "../shared/submit-form.ts";
import { showSandbox } from "./show-sandbox.ts";
import { sandboxesQuery, useSandboxes } from "./use-sandboxes.ts";
import { useSlug } from "../organizations/use-slug.ts";

const PAUSE_AFTER = [
  { value: 15, label: "15 min unused" },
  { value: 30, label: "30 min unused" },
  { value: 60, label: "1 h unused" },
  { value: 240, label: "4 h unused" },
  { value: 1440, label: "1 day unused" },
];

/** A repository's branches on GitHub, for a sandbox to start on; none until one is picked. */
const branchesQuery = (repositoryId: RepositoryId | undefined) =>
  queryOptions({
    queryKey: ["branches", repositoryId],
    queryFn: ({ signal }) => {
      if (repositoryId === undefined) return Promise.resolve([]);
      return runApi(
        (client) => client.repository.listBranches({ params: { repositoryId } }),
        signal,
      );
    },
  });
/** A branch git accepts, or none for the default branch. */
const BranchField = Schema.toStandardSchemaV1(Schema.Union([Schema.Literal(""), BranchName]));

/** What to call it, or none to have sbx name it. */
const NameField = Schema.toStandardSchemaV1(Schema.Union([Schema.Literal(""), SandboxName]));

/**
 * A sandbox of a repository on one branch. A branch GitHub doesn't have yet starts from the default
 * branch. At the plan's limit it offers to pause a running one to make room. It opens the new
 * sandbox's page, unless `staysOnPage`: Get started follows the sandbox where it is.
 */
export function NewSandboxDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  repositories: ReadonlyArray<RepositoryDetails>;
  repositoryId?: RepositoryId;
  staysOnPage?: boolean;
}) {
  const slug = useSlug();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const sandboxes = useSandboxes();
  const [limitReached, setLimitReached] = useState<LimitReached | null>(null);
  const [failure, setFailure] = useState<Error | null>(null);
  const firstId = props.repositoryId ?? props.repositories[0]?.id ?? "";
  const start = async (value: {
    repositoryId: string;
    branch: string;
    name: string;
    pauseAfter: number;
  }) => {
    const repository = props.repositories.find((each) => each.id === value.repositoryId);
    if (repository === undefined) return;
    let named = {};
    if (value.name !== "") named = { name: value.name };
    const sandbox = await runApi((client) =>
      client.sandbox.create({
        payload: {
          repositoryId: repository.id,
          branch: value.branch.trim() || repository.defaultBranch,
          ...named,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          idleTimeoutMinutes: value.pauseAfter,
        },
      }),
    );
    captureAnalyticsEvent("sandbox created", {
      named: value.name !== "",
      default_branch: sandbox.branch === repository.defaultBranch,
      pause_after_minutes: value.pauseAfter,
    });
    showSandbox(queryClient, sandbox);
    void queryClient.invalidateQueries({ queryKey: sandboxesQuery.queryKey, exact: true });
    // The plan's usage counts running sandboxes.
    void queryClient.invalidateQueries({ queryKey: billingQuery.queryKey });
    props.onOpenChange(false);
    if (props.staysOnPage === true) return;
    await navigate({ to: "/$slug/sandboxes/$sandboxId", params: { slug, sandboxId: sandbox.id } });
  };
  const form = useForm({
    defaultValues: {
      repositoryId: firstId,
      branch: "",
      name: "",
      pauseAfter: DEFAULT_IDLE_TIMEOUT_MINUTES,
    },
    onSubmit: async ({ value }) => {
      setFailure(null);
      try {
        await start(value);
      } catch (error) {
        if (error instanceof RunningSandboxLimitReached) {
          setLimitReached({ kind: "running-sandboxes", plan: error.plan, limit: error.limit });
          return;
        }
        if (error instanceof Error) setFailure(error);
        throw error;
      }
    },
  });
  const repositoryId = form.state.values.repositoryId || firstId;
  const repository = props.repositories.find((each) => each.id === repositoryId);
  const branches = useQuery({
    ...branchesQuery(repository?.id),
    enabled: props.open && repository !== undefined,
  });
  const running = (sandboxes.data ?? []).find((sandboxDetails: SandboxDetails) =>
    sandboxDetails.actions.includes("pause"),
  );
  return (
    <>
      <Dialog open={props.open && limitReached === null} onOpenChange={props.onOpenChange}>
        <DialogContent size="md">
          <form noValidate className="grid gap-4" onSubmit={submitForm(form)}>
            <DialogHeader>
              <DialogTitle>New sandbox</DialogTitle>
            </DialogHeader>
            {props.repositoryId === undefined && (
              <form.Field name="repositoryId">
                {(field) => (
                  <Field>
                    <FieldLabel htmlFor="new-sandbox-repository">Repository</FieldLabel>
                    <Select
                      items={props.repositories.map((each) => ({
                        value: each.id,
                        label: fullNameOf(each),
                      }))}
                      value={repositoryId}
                      onValueChange={(value) => {
                        field.handleChange(String(value));
                        form.setFieldValue("branch", "");
                        setFailure(null);
                      }}
                    >
                      <SelectTrigger id="new-sandbox-repository">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {props.repositories.map((each) => (
                          <SelectItem key={each.id} value={each.id}>
                            {fullNameOf(each)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                )}
              </form.Field>
            )}
            <form.Field name="branch" validators={{ onSubmit: BranchField }}>
              {(field) => {
                const problem = field.state.meta.errors[0]?.message;
                return (
                  <Field data-invalid={problem !== undefined}>
                    <FieldLabel htmlFor="new-sandbox-branch">Branch</FieldLabel>
                    <Autocomplete
                      items={branches.data ?? []}
                      value={field.state.value}
                      onValueChange={(value) => {
                        field.handleChange(value);
                        setFailure(null);
                      }}
                    >
                      <AutocompleteInput
                        id="new-sandbox-branch"
                        autoComplete="off"
                        spellCheck={false}
                        placeholder={repository?.defaultBranch}
                        aria-describedby="new-sandbox-branch-line"
                      />
                      <AutocompleteContent>
                        <AutocompleteEmpty>A new branch</AutocompleteEmpty>
                        <AutocompleteList>
                          {(name: string) => (
                            <AutocompleteItem key={name} value={name}>
                              {name}
                            </AutocompleteItem>
                          )}
                        </AutocompleteList>
                      </AutocompleteContent>
                    </Autocomplete>
                    {problem !== undefined && (
                      <FieldError id="new-sandbox-branch-line">{problem}</FieldError>
                    )}
                    {problem === undefined && (
                      <FieldDescription id="new-sandbox-branch-line" className="min-h-5">
                        A new one starts from {repository?.defaultBranch ?? "the default branch"}.
                      </FieldDescription>
                    )}
                  </Field>
                );
              }}
            </form.Field>
            <form.Field name="name" validators={{ onSubmit: NameField }}>
              {(field) => (
                <Field data-invalid={!field.state.meta.isValid}>
                  <FieldLabel htmlFor="new-sandbox-name">Name</FieldLabel>
                  <FieldInput
                    field={field}
                    id="new-sandbox-name"
                    autoComplete="off"
                    placeholder="Optional"
                  />
                </Field>
              )}
            </form.Field>
            <form.Field name="pauseAfter">
              {(field) => (
                <Field>
                  <FieldLabel htmlFor="new-sandbox-pause">Pauses after</FieldLabel>
                  <Select
                    items={PAUSE_AFTER}
                    value={field.state.value}
                    onValueChange={(value) =>
                      field.handleChange(value ?? DEFAULT_IDLE_TIMEOUT_MINUTES)
                    }
                  >
                    <SelectTrigger id="new-sandbox-pause">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PAUSE_AFTER.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              )}
            </form.Field>
            {failure !== null && (
              <FieldError>
                <StartFailure error={failure} />
              </FieldError>
            )}
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
              <Button type="submit">
                <BusyLabel>Start sandbox</BusyLabel>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <LimitDialog
        limitReached={limitReached}
        onOpenChange={(open) => {
          if (!open) setLimitReached(null);
        }}
      >
        {running !== undefined && (
          <BusyButton
            variant="outline"
            onAction={async () => {
              await runApi((client) =>
                client.sandbox.pause({ params: { sandboxId: running.id } }),
              ).then(
                (paused) => showSandbox(queryClient, paused),
                (error: Error) => {
                  toast.error(errorMessage(error));
                  throw error;
                },
              );
              setLimitReached(null);
              await form.handleSubmit();
            }}
          >
            Pause {running.name} and start
          </BusyButton>
        )}
      </LimitDialog>
    </>
  );
}

/** Why the sandbox didn't start; services to connect link to where that is done. */
function StartFailure(props: { error: Error }) {
  const slug = useSlug();
  const services = useServices();
  if (!(props.error instanceof ServicesNotConnected)) return errorMessage(props.error);
  const names = props.error.serviceIds.map(
    (serviceId) => services.data?.find((service) => service.id === serviceId)?.name ?? serviceId,
  );
  return (
    <>
      Connect{" "}
      <Link
        to="/$slug/settings/$section"
        params={{ slug, section: "services" }}
        className="ix-link"
      >
        {new Intl.ListFormat("en").format(names)}
      </Link>{" "}
      first.
    </>
  );
}
