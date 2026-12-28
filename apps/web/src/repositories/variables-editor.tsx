import {
  dotenvVariablesOf,
  EnvName,
  type RepositoryId,
  type RepositoryVariableDetails,
  type RepositoryVariableType,
  RepositoryVariableTypes,
} from "@sbx/contract";
import { BusyLabel } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import { FieldError } from "@sbx/ui/components/field";
import { Input } from "@sbx/ui/components/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@sbx/ui/components/input-group";
import { Tray, TrayRow } from "@sbx/ui/components/tray";
import { pending } from "@sbx/ui/runtime/interaction-states";
import { useQueryClient } from "@tanstack/react-query";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { LockIcon, LockOpenIcon, PlusIcon, XIcon } from "lucide-react";
import type * as React from "react";
import { useRef, useState } from "react";

import { errorMessage } from "../account/auth-client.ts";
import { runApi } from "../shared/run-api.ts";
import { RetryButton } from "../shared/retry-button.tsx";
import { RevealToggle } from "../shared/reveal-toggle.tsx";
import { RowMessage } from "../shared/row-message.tsx";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { SkeletonRows } from "../shared/skeleton-rows.tsx";
import { TrayFooter } from "../shared/tray-footer.tsx";
import { TrayFooterText } from "../shared/tray-footer-text.tsx";
import { repositoryVariablesQuery, useRepositoryVariables } from "./use-repository-variables.ts";

/** A variable as you edit it; `saved` is what the server has, so a rename deletes the old name. */
type Draft = {
  key: string;
  name: string;
  value: string;
  secret: boolean;
  saved: RepositoryVariableDetails | null;
};

let lastKey = 0;
const newKey = () => {
  lastKey += 1;
  return `variable-${lastKey}`;
};

const draftOf = (repositoryVariableDetails: RepositoryVariableDetails): Draft => ({
  key: repositoryVariableDetails.id,
  name: repositoryVariableDetails.name,
  value: repositoryVariableDetails.value ?? "",
  secret: repositoryVariableDetails.type === RepositoryVariableTypes.Secret,
  saved: repositoryVariableDetails,
});

/** A saved secret's value never comes back, so its field starts empty, and empty keeps it. */
const keepsSavedValue = (draft: Draft) =>
  draft.saved !== null && draft.saved.value === null && draft.value === "";

const isChanged = (draft: Draft) => {
  if (draft.saved === null) return draft.name !== "" || draft.value !== "";
  const wasSecret = draft.saved.type === RepositoryVariableTypes.Secret;
  if (draft.name !== draft.saved.name || draft.secret !== wasSecret) return true;
  if (keepsSavedValue(draft)) return false;
  return draft.value !== (draft.saved.value ?? "");
};

const isEnvName = Schema.is(EnvName);

/** The env every sandbox of the repository starts with: a name and a value per row. */
export function VariablesEditor(props: { repositoryId: RepositoryId }) {
  const variables = useRepositoryVariables(props.repositoryId);
  if (variables.data === undefined) {
    return (
      <Section>
        <SectionHeader title="Environment variables" hideTitle />
        <Tray aria-label="Environment variables">
          {variables.isPending && (
            <SkeletonRows>
              <span className="font-mono">DATABASE_URL</span>
            </SkeletonRows>
          )}
          {variables.isError && (
            <RowMessage
              alert
              title="Couldn't load the environment variables"
              detail={errorMessage(variables.error)}
            >
              <RetryButton onRetry={() => variables.refetch()} />
            </RowMessage>
          )}
        </Tray>
      </Section>
    );
  }
  return (
    <Section>
      <SectionHeader title="Environment variables" hideTitle />
      <Editor
        key={variables.dataUpdatedAt}
        repositoryId={props.repositoryId}
        saved={variables.data}
      />
    </Section>
  );
}

function Editor(props: {
  repositoryId: RepositoryId;
  saved: ReadonlyArray<RepositoryVariableDetails>;
}) {
  const queryClient = useQueryClient();
  const [drafts, setDrafts] = useState<ReadonlyArray<Draft>>(() =>
    props.saved.toSorted((left, right) => left.name.localeCompare(right.name)).map(draftOf),
  );
  const [shown, setShown] = useState<ReadonlyArray<string>>([]);
  // Saved secret values the person chose to replace; the others stay behind a mask.
  const [replacing, setReplacing] = useState<ReadonlyArray<string>>([]);
  const [removedVariable, setRemovedVariable] = useState<{ draft: Draft; index: number } | null>(
    null,
  );
  const [failure, setFailure] = useState<string | null>(null);
  const names = useRef(new Map<string, HTMLInputElement>());
  const deletedNames = props.saved
    .filter(
      (saved) => !drafts.some((draft) => draft.saved?.id === saved.id && draft.name === saved.name),
    )
    .map((saved) => saved.name);
  const changed = drafts.filter(isChanged);
  const dirty = deletedNames.length > 0 || changed.length > 0;

  const focusName = (key: string) =>
    window.requestAnimationFrame(() => names.current.get(key)?.focus());
  const update = (key: string, draftChange: Partial<Draft>) => {
    setFailure(null);
    setDrafts(
      drafts.map((draft) => {
        if (draft.key !== key) return draft;
        return { ...draft, ...draftChange };
      }),
    );
  };
  const add = () => {
    const draft = { key: newKey(), name: "", value: "", secret: true, saved: null };
    setDrafts([...drafts, draft]);
    focusName(draft.key);
  };
  const remove = (draft: Draft, index: number) => {
    setDrafts(drafts.filter((each) => each.key !== draft.key));
    setRemovedVariable({ draft, index });
    const next = drafts[index + 1] ?? drafts[index - 1];
    if (next !== undefined) focusName(next.key);
  };
  /** A pasted .env becomes one row per variable, in the row it was pasted into. */
  const paste = (event: React.ClipboardEvent<HTMLInputElement>, key: string) => {
    const pasted = event.clipboardData.getData("text");
    if (!pasted.includes("=")) return;
    event.preventDefault();
    const parsed = dotenvVariablesOf(pasted);
    if (Result.isFailure(parsed)) {
      setFailure(`Line ${parsed.failure.line} of the .env: ${parsed.failure.message}`);
      return;
    }
    const pastedDrafts = parsed.success.map(({ name, value }) => ({
      key: newKey(),
      name,
      value,
      secret: true,
      saved: null,
    }));
    const index = drafts.findIndex((draft) => draft.key === key);
    setDrafts(drafts.toSpliced(index, 1, ...pastedDrafts));
  };
  const problemOf = () => {
    const filled = drafts.filter((draft) => draft.name !== "" || draft.value !== "");
    const badName = filled.find((draft) => !isEnvName(draft.name));
    if (badName !== undefined) {
      focusName(badName.key);
      if (badName.name === "") return "Give every environment variable a name.";
      return `${badName.name} isn't a valid name: letters, digits and _, no digit first.`;
    }
    const seen = new Set<string>();
    const repeated = filled.find((draft) => {
      if (seen.has(draft.name)) return true;
      seen.add(draft.name);
      return false;
    });
    if (repeated !== undefined) return `${repeated.name} is in the list twice.`;
    const renamedSecret = filled.find(
      (draft) => draft.saved !== null && draft.name !== draft.saved.name && keepsSavedValue(draft),
    );
    if (renamedSecret !== undefined)
      return `Enter ${renamedSecret.name}'s value again to rename it.`;
    return null;
  };
  const save = async () => {
    const { repositoryId } = props;
    try {
      await Promise.all(
        changed
          .filter((draft) => draft.name !== "" && !keepsSavedValue(draft))
          .map((draft) => {
            let type: RepositoryVariableType = RepositoryVariableTypes.Config;
            if (draft.secret) type = RepositoryVariableTypes.Secret;
            return runApi((client) =>
              client.repositoryVariable.setRepositoryVariable({
                params: { repositoryId, name: draft.name },
                payload: { value: Redacted.make(draft.value), type },
              }),
            );
          }),
      );
      const renamedFrom = changed.flatMap((draft) => {
        if (draft.saved === null || draft.saved.name === draft.name) return [];
        return [draft.saved.name];
      });
      await Promise.all(
        [...deletedNames, ...renamedFrom]
          .filter((name) => !drafts.some((draft) => draft.name === name))
          .map((name) =>
            runApi((client) =>
              client.repositoryVariable.removeRepositoryVariable({
                params: { repositoryId, name },
              }),
            ),
          ),
      );
    } finally {
      await queryClient.invalidateQueries({
        queryKey: repositoryVariablesQuery(repositoryId).queryKey,
      });
    }
  };
  const submit = (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const problem = problemOf();
    if (problem !== null) {
      setFailure(problem);
      return;
    }
    const button = event.currentTarget.querySelector<HTMLButtonElement>("button[type=submit]");
    if (button === null) return;
    setFailure(null);
    pending(button, save, { error: false }).catch((error: Error) =>
      setFailure(errorMessage(error)),
    );
  };
  return (
    <form noValidate aria-label="Environment variables" onSubmit={submit}>
      <Tray render={<div />}>
        {drafts.length === 0 && <RowMessage title="No environment variables yet" />}
        {drafts.map((draft, index) => {
          const label = draft.name || "new variable";
          const visible = !draft.secret || shown.includes(draft.key);
          let placeholder = "Value";
          if (draft.saved?.valueMissing === true) placeholder = "Not set. Enter its value.";
          const locked =
            keepsSavedValue(draft) &&
            draft.saved?.valueMissing !== true &&
            !replacing.includes(draft.key);
          let valueType = "password";
          if (visible) valueType = "text";
          let secretTitle = "Not secret: members can read it";
          if (draft.secret) secretTitle = "Secret: nobody reads it here once saved";
          return (
            <TrayRow
              key={draft.key}
              render={<div />}
              variant="inputs"
              className="grid-cols-[minmax(0,1fr)_auto_auto] sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_auto_auto]"
            >
              <Input
                ref={(element) => {
                  if (element === null) names.current.delete(draft.key);
                  else names.current.set(draft.key, element);
                }}
                aria-label={`Name of environment variable ${index + 1}`}
                placeholder="NAME"
                spellCheck={false}
                autoComplete="off"
                mono
                value={draft.name}
                onChange={(event) => update(draft.key, { name: event.target.value })}
                onPaste={(event) => paste(event, draft.key)}
              />
              <InputGroup className="col-span-3 row-start-2 sm:col-span-1 sm:row-start-auto">
                {locked && (
                  <>
                    <InputGroupInput
                      aria-label={`Value of ${label}, saved`}
                      readOnly
                      tabIndex={-1}
                      mono
                      value="••••••••••••"
                    />
                    <InputGroupAddon align="inline-end">
                      <InputGroupButton onClick={() => setReplacing([...replacing, draft.key])}>
                        Replace
                      </InputGroupButton>
                    </InputGroupAddon>
                  </>
                )}
                {!locked && (
                  <InputGroupInput
                    aria-label={`Value of ${label}`}
                    placeholder={placeholder}
                    type={valueType}
                    spellCheck={false}
                    autoComplete="off"
                    data-secret={draft.secret || undefined}
                    mono
                    autoFocus={replacing.includes(draft.key)}
                    value={draft.value}
                    onChange={(event) => update(draft.key, { value: event.target.value })}
                  />
                )}
                {draft.secret && draft.value !== "" && (
                  <RevealToggle
                    shown={visible}
                    what="value"
                    onToggle={() => {
                      if (visible) setShown(shown.filter((each) => each !== draft.key));
                      else setShown([...shown, draft.key]);
                    }}
                  />
                )}
              </InputGroup>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="col-start-2 row-start-1 sm:col-start-auto sm:row-start-auto"
                aria-label={`${label} is secret`}
                aria-pressed={draft.secret}
                title={secretTitle}
                onClick={() => update(draft.key, { secret: !draft.secret })}
              >
                {draft.secret && <LockIcon />}
                {!draft.secret && <LockOpenIcon />}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="col-start-3 row-start-1 sm:col-start-auto sm:row-start-auto"
                aria-label={`Remove ${label}`}
                onClick={() => remove(draft, index)}
              >
                <XIcon />
              </Button>
            </TrayRow>
          );
        })}
        <TrayFooter>
          <TrayFooterText>
            <Button type="button" variant="ghost" className="-ms-2" onClick={add}>
              <PlusIcon aria-hidden="true" />
              Add environment variable
            </Button>
            {failure !== null && (
              <FieldError className="min-w-0">
                <span className="block truncate">{failure}</span>
              </FieldError>
            )}
            <span role="status" className="truncate">
              {failure === null && removedVariable !== null && (
                <>
                  Removed {removedVariable.draft.name || "an environment variable"}.{" "}
                  <button
                    type="button"
                    className="ix-link text-foreground"
                    onClick={() => {
                      setDrafts(drafts.toSpliced(removedVariable.index, 0, removedVariable.draft));
                      setRemovedVariable(null);
                    }}
                  >
                    Undo
                  </button>
                </>
              )}
            </span>
          </TrayFooterText>
          <Button type="submit" disabled={!dirty}>
            <BusyLabel>Save</BusyLabel>
          </Button>
        </TrayFooter>
      </Tray>
    </form>
  );
}
