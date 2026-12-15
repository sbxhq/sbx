import {
  BranchName,
  LISTED_BRANCHES,
  type RepositoryDetails,
  type RepositoryId,
} from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import {
  Autocomplete,
  AutocompleteContent,
  AutocompleteEmpty,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
} from "@sbx/ui/components/autocomplete";
import { Button } from "@sbx/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@sbx/ui/components/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@sbx/ui/components/field";
import { InputGroupAddon } from "@sbx/ui/components/input-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@sbx/ui/components/select";
import { Spinner } from "@sbx/ui/components/spinner";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Schema from "effect/Schema";
import { GitBranchIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { runApi } from "../shared/api.ts";
import { submitForm } from "../shared/submit-form.ts";

const SandboxOnBranchValues = Schema.Struct({ branch: BranchName });

const isBranchName = Schema.is(BranchName);

const emptyBranchHintOf = (defaultBranch: string, branchNames: ReadonlyArray<string>) => {
  if (branchNames.length >= LISTED_BRANCHES) {
    return `Its first ${LISTED_BRANCHES} branches by name, ${defaultBranch} first.`;
  }
  if (branchNames.length === 1) return `Only ${defaultBranch} on GitHub so far.`;
  return `${branchNames.length} branches on GitHub, ${defaultBranch} first.`;
};

/** What starting on `branch` does, as far as the branches GitHub listed tell. */
const branchHintOf = (
  branch: string,
  repositoryDetails: RepositoryDetails,
  branchNames: ReadonlyArray<string> | undefined,
) => {
  const { defaultBranch } = repositoryDetails;
  if (branchNames === undefined) return null;
  if (branch === "") return emptyBranchHintOf(defaultBranch, branchNames);
  if (!isBranchName(branch)) return null;
  if (branch === defaultBranch) return "Its default branch, as a sandbox from the menu starts on.";
  if (branchNames.includes(branch)) return `Checks out ${branch} as it is on GitHub.`;
  if (branchNames.length >= LISTED_BRANCHES) {
    return `Not among its first ${LISTED_BRANCHES} branches: sbx checks it out if GitHub has it, or starts it from ${defaultBranch}'s newest commit.`;
  }
  return `A new branch, from ${defaultBranch}'s newest commit. Your first push creates it on GitHub.`;
};

/** Starts a sandbox whose checkout is on a branch of the repository, or on a new one. */
export function NewSandboxOnBranchDialog({
  open,
  onOpenChange,
  startableRepositories,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  startableRepositories: ReadonlyArray<RepositoryDetails>;
}) {
  const queryClient = useQueryClient();
  const [pickedRepositoryId, setPickedRepositoryId] = useState<RepositoryId | null>(null);
  // The first one until another is picked, since the list may arrive after the dialog mounts.
  const repositoryDetails =
    startableRepositories.find(
      (startableRepository) => startableRepository.id === pickedRepositoryId,
    ) ?? startableRepositories[0];
  const branchNames = useQuery({
    queryKey: ["repositories", repositoryDetails?.id, "branches"],
    queryFn: ({ signal }) => {
      if (repositoryDetails === undefined) return [];
      return runApi(
        (client) =>
          client.repository.listBranches({ params: { repositoryId: repositoryDetails.id } }),
        signal,
      );
    },
    enabled: open && repositoryDetails !== undefined,
    retry: false,
  });
  const createSandbox = useMutation({
    mutationFn: ({
      startedRepository,
      branch,
    }: {
      startedRepository: RepositoryDetails;
      branch: string;
    }) =>
      runApi((client) =>
        client.sandbox.create({ payload: { repositoryId: startedRepository.id, branch } }),
      ),
    onSuccess: (_createdSandbox, { branch }) => {
      toast.success(`Creating your sandbox on ${branch}`);
      onOpenChange(false);
      form.reset();
      return queryClient.invalidateQueries({ queryKey: ["sandboxes"] });
    },
  });
  const form = useForm({
    defaultValues: { branch: "" },
    validators: { onSubmit: Schema.toStandardSchemaV1(SandboxOnBranchValues) },
    onSubmit: ({ value }) => {
      if (repositoryDetails === undefined) return;
      createSandbox.mutate({ startedRepository: repositoryDetails, branch: value.branch.trim() });
    },
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen && createSandbox.isError) createSandbox.reset();
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent>
        <form noValidate onSubmit={submitForm(form)}>
          <FieldGroup>
            <DialogHeader>
              <DialogTitle>New sandbox on a branch</DialogTitle>
              <DialogDescription>
                Its checkout is on the branch you pick, or on a new one, instead of the default
                branch.
              </DialogDescription>
            </DialogHeader>
            <Field>
              <FieldLabel htmlFor="repository">Repository</FieldLabel>
              <Select
                items={startableRepositories.map((startableRepository) => ({
                  value: startableRepository.id,
                  label: `${startableRepository.owner}/${startableRepository.name}`,
                }))}
                value={repositoryDetails?.id ?? null}
                onValueChange={(value) => {
                  const picked = startableRepositories.find(
                    (startableRepository) => startableRepository.id === value,
                  );
                  if (picked !== undefined) setPickedRepositoryId(picked.id);
                }}
              >
                <SelectTrigger id="repository">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {startableRepositories.map((startableRepository) => (
                    <SelectItem key={startableRepository.id} value={startableRepository.id}>
                      {startableRepository.owner}/{startableRepository.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <form.Field name="branch">
              {(field) => {
                let hint: string | null = null;
                if (repositoryDetails !== undefined) {
                  hint = branchHintOf(
                    field.state.value.trim(),
                    repositoryDetails,
                    branchNames.data,
                  );
                }
                return (
                  <Field>
                    <FieldLabel htmlFor="branch">Branch</FieldLabel>
                    <Autocomplete
                      items={branchNames.data ?? []}
                      value={field.state.value}
                      onValueChange={(value) => field.handleChange(value)}
                      openOnInputClick
                    >
                      <AutocompleteInput
                        id="branch"
                        placeholder="Search, or name a new branch"
                        autoComplete="off"
                        onBlur={field.handleBlur}
                        aria-invalid={!field.state.meta.isValid}
                      >
                        <InputGroupAddon>
                          <GitBranchIcon />
                        </InputGroupAddon>
                        {branchNames.isFetching && (
                          <InputGroupAddon align="inline-end">
                            <Spinner />
                          </InputGroupAddon>
                        )}
                      </AutocompleteInput>
                      <AutocompleteContent>
                        <AutocompleteEmpty>No branch by that name yet</AutocompleteEmpty>
                        <AutocompleteList>
                          {(branchName: string) => (
                            <AutocompleteItem key={branchName} value={branchName}>
                              {branchName}
                            </AutocompleteItem>
                          )}
                        </AutocompleteList>
                      </AutocompleteContent>
                    </Autocomplete>
                    {hint !== null && <FieldDescription>{hint}</FieldDescription>}
                    {branchNames.isError && (
                      <FieldDescription>
                        Could not list its branches ({errorMessage(branchNames.error)}); you can
                        still name one.
                      </FieldDescription>
                    )}
                    <FieldError errors={field.state.meta.errors} />
                  </Field>
                );
              }}
            </form.Field>
            {createSandbox.isError && (
              <Alert variant="destructive">
                <AlertTitle>Could not create the sandbox</AlertTitle>
                <AlertDescription>{errorMessage(createSandbox.error)}</AlertDescription>
              </Alert>
            )}
            <DialogFooter>
              <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
              <Button type="submit" disabled={createSandbox.isPending}>
                {createSandbox.isPending && <Spinner />}
                Create sandbox
              </Button>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}
