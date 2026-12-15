import { recipePromptOf, type RepositoryId, type RepositoryRecipe } from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@sbx/ui/components/dialog";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldSeparator,
} from "@sbx/ui/components/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@sbx/ui/components/input-group";
import { BotIcon, CopyIcon } from "lucide-react";
import { type RefObject, useRef } from "react";
import { toast } from "sonner";

import { useServiceAccounts } from "../services/use-service-accounts.ts";
import { useRepository } from "./use-repository.ts";

const copyText = (text: string, copied: string) =>
  navigator.clipboard.writeText(text).then(
    () => toast.success(copied),
    () => toast.error("Could not copy; run sbx recipe prompt in a terminal instead."),
  );

function CopyCommand({
  id,
  label,
  command,
  description,
  ref,
}: {
  id: string;
  label: string;
  command: string;
  description: string;
  ref?: RefObject<HTMLInputElement | null>;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <InputGroup>
        <InputGroupInput ref={ref} id={id} readOnly value={command} />
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            aria-label={`Copy ${command}`}
            size="icon-xs"
            onClick={() => copyText(command, "Copied")}
          >
            <CopyIcon />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      <FieldDescription>{description}</FieldDescription>
    </Field>
  );
}

/**
 * The prompt `sbx recipe prompt` prints, for a person's own coding agent in their checkout, which
 * checks and saves the recipe with the CLI. It starts from the saved recipe, as the CLI's does.
 */
export function AgentPromptDialog(props: {
  repositoryId: RepositoryId;
  savedRecipe: RepositoryRecipe;
}) {
  const repository = useRepository(props.repositoryId);
  const serviceAccounts = useServiceAccounts();
  // Focus starts on the command people come back for, not on the setup they did once.
  const agentCommand = useRef<HTMLInputElement>(null);
  if (repository.data === undefined) return null;
  const fullName = `${repository.data.owner}/${repository.data.name}`;
  let prompt: string | undefined;
  if (serviceAccounts.data !== undefined) {
    prompt = recipePromptOf(
      repository.data,
      props.savedRecipe,
      serviceAccounts.data.map(({ serviceId }) => serviceId),
      window.location.origin,
    );
  }
  return (
    <Dialog>
      <DialogTrigger render={<Button variant="outline" />}>
        <BotIcon data-icon="inline-start" />
        Write with your agent
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg" initialFocus={agentCommand}>
        <DialogHeader>
          <DialogTitle>Write the recipe with your agent</DialogTitle>
          <DialogDescription>
            Your coding agent reads your checkout of {fullName}, writes .sbx/, then checks and saves
            it with the sbx CLI.
          </DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <CopyCommand
            id="agent-prompt-login"
            label="Once on each machine"
            command={`sbx login ${window.location.origin}`}
            description="Signs the CLI in, so your agent can save the recipe."
          />
          <FieldSeparator />
          <CopyCommand
            ref={agentCommand}
            id="agent-prompt-command"
            label="In your checkout"
            command={`claude "$(sbx recipe prompt ${fullName})"`}
            description="Starts Claude Code with the prompt; put your agent's command in its place."
          />
          <Field>
            <FieldLabel>Or paste it into any agent</FieldLabel>
            <div>
              <Button
                variant="outline"
                disabled={prompt === undefined}
                onClick={() => {
                  if (prompt !== undefined) void copyText(prompt, "Prompt copied");
                }}
              >
                <CopyIcon data-icon="inline-start" />
                Copy prompt
              </Button>
            </div>
            <FieldDescription>
              How sbx builds and runs a recipe, the rules of each file, your organization's services
              and the recipe saved now.
            </FieldDescription>
          </Field>
        </FieldGroup>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Close</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
