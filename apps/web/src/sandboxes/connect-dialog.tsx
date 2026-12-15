import { type SandboxDetails, SSH_APP_NAMES, SshApp } from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@sbx/ui/components/select";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as Schema from "effect/Schema";
import { CopyIcon, GitBranchIcon, LockIcon } from "lucide-react";
import { type RefObject, useRef, useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { runApi } from "../shared/api.ts";

const isSshApp = Schema.is(SshApp);

const copyCommand = (command: string) =>
  navigator.clipboard.writeText(command).then(
    () => toast.success("Copied"),
    () => toast.error("Could not copy; select it and copy it."),
  );

function CopyField(props: { id: string; label: string; value: string; description: string }) {
  return (
    <Field>
      <FieldLabel htmlFor={props.id}>{props.label}</FieldLabel>
      <CopyInput id={props.id} value={props.value} />
      <FieldDescription>{props.description}</FieldDescription>
    </Field>
  );
}

function CopyInput({
  id,
  value,
  ref,
}: {
  id: string;
  value: string;
  ref?: RefObject<HTMLInputElement | null>;
}) {
  return (
    <InputGroup>
      <InputGroupInput ref={ref} id={id} readOnly value={value} />
      <InputGroupAddon align="inline-end">
        <InputGroupButton
          aria-label={`Copy ${value}`}
          size="icon-xs"
          onClick={() => copyCommand(value)}
        >
          <CopyIcon />
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}

/** The ports the recipe names, for `sbx forward`; a placeholder when it names none. */
const forwardedPortsOf = (sandboxDetails: SandboxDetails) => {
  const ports = [...new Set(sandboxDetails.previews.map((sandboxPreview) => sandboxPreview.port))];
  if (ports.length === 0) return "<port>";
  return ports.join(" ");
};

function CreatorOnlyNotice(props: { creatorName: string | null }) {
  const creator = props.creatorName ?? "its creator";
  return (
    <Alert>
      <LockIcon />
      <AlertTitle>Only {creator} can connect</AlertTitle>
      <AlertDescription>
        What they sign in to there stays theirs. Its previews still open for you.
      </AlertDescription>
    </Alert>
  );
}

/**
 * How to get into a sandbox from a terminal, an editor or an agent app, with the sbx CLI; for a
 * member it doesn't let in, why not.
 */
export function ConnectDialog(props: {
  sandbox: SandboxDetails;
  letsYouIn: boolean;
  creatorName: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [sshApp, setSshApp] = useState<SshApp>("code");
  // Focus starts on the command people come back for, not on the setup they did once.
  const openCommand = useRef<HTMLInputElement>(null);
  const queryClient = useQueryClient();
  const { sshHost, repositoryId, branch } = props.sandbox;
  const createSandbox = useMutation({
    mutationFn: () =>
      runApi((client) => client.sandbox.create({ payload: { repositoryId, branch } })),
    onSuccess: () => {
      toast.success(`Creating your sandbox on ${branch}`);
      props.onOpenChange(false);
      return queryClient.invalidateQueries({ queryKey: ["sandboxes"] });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  if (!props.letsYouIn) {
    return (
      <Dialog open={props.open} onOpenChange={props.onOpenChange}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Connect to {sshHost}</DialogTitle>
          </DialogHeader>
          <CreatorOnlyNotice creatorName={props.creatorName} />
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>Close</DialogClose>
            <Button disabled={createSandbox.isPending} onClick={() => createSandbox.mutate()}>
              <GitBranchIcon />
              New sandbox on {branch}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-lg" initialFocus={openCommand}>
        <DialogHeader>
          <DialogTitle>Connect to {sshHost}</DialogTitle>
          <DialogDescription>
            Over SSH, with the sbx CLI. Connecting wakes the sandbox when it's paused.
          </DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <CopyField
            id="connect-setup"
            label="Once on each machine"
            value={`sbx login ${window.location.origin} && sbx ssh-config`}
            description="Signs the CLI in and adds each sandbox you can connect to to ~/.ssh/config, for ssh, scp and editors."
          />
          <FieldSeparator />
          <Field>
            <div className="flex items-center justify-between gap-2">
              <FieldLabel htmlFor="connect-open">Open its checkout in</FieldLabel>
              <Select
                items={SshApp.literals.map((app) => ({ value: app, label: SSH_APP_NAMES[app] }))}
                value={sshApp}
                onValueChange={(value) => {
                  if (isSshApp(value)) setSshApp(value);
                }}
              >
                <SelectTrigger size="sm" aria-label="App">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SshApp.literals.map((app) => (
                    <SelectItem key={app} value={app}>
                      {SSH_APP_NAMES[app]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <CopyInput
              ref={openCommand}
              id="connect-open"
              value={`sbx open ${sshHost} --in ${sshApp}`}
            />
            <FieldDescription>
              Wakes the sandbox first, so the app doesn't give up waiting for it.
            </FieldDescription>
          </Field>
          <CopyField
            id="connect-forward"
            label="Forward its ports"
            value={`sbx forward ${sshHost} ${forwardedPortsOf(props.sandbox)}`}
            description="Serves them on localhost here until Ctrl-C; 15432:5432 serves 5432 on 15432."
          />
          <CopyField
            id="connect-logs"
            label="Read its logs"
            value={`sbx logs ${sshHost}`}
            description="Lists its processes; add a process's name for its lines, and -f to follow them."
          />
        </FieldGroup>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Close</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
