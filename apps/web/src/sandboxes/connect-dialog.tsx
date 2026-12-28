import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import type { SandboxDetails } from "@sbx/contract";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@sbx/ui/components/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@sbx/ui/components/tabs";
import { Tray } from "@sbx/ui/components/tray";
import { Text } from "@sbx/ui/components/text";

import { CopyButton } from "../shared/copy-button.tsx";
import { sshCommandOf } from "./ssh-command-of.ts";
import { useSandboxNameOf } from "./use-sandbox-name-of.ts";

/** How to get in from your machine: one command per tool, each with Copy. */
export function ConnectDialog(props: {
  sandbox: SandboxDetails;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { sshHost, checkoutPath } = props.sandbox;
  const sandboxNameOf = useSandboxNameOf();
  const tools = [
    { name: "Terminal", command: sshCommandOf(props.sandbox) },
    { name: "VS Code", command: `code --remote ssh-remote+${sshHost} ${checkoutPath}` },
    { name: "Cursor", command: `cursor --remote ssh-remote+${sshHost} ${checkoutPath}` },
  ];
  // Forwarding needs a port the recipe lists; a sandbox without previews has none to offer.
  const [preview] = props.sandbox.previews;
  if (preview !== undefined) {
    tools.push({ name: "Port", command: `sbx forward ${sshHost} ${preview.port}` });
  }
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent size="xl">
        <DialogHeader>
          <DialogTitle>Connect to {sandboxNameOf(props.sandbox)}</DialogTitle>
        </DialogHeader>
        <Tabs defaultValue="Terminal">
          <TabsList aria-label="Connect with">
            {tools.map((tool) => (
              <TabsTrigger key={tool.name} value={tool.name}>
                {tool.name}
              </TabsTrigger>
            ))}
          </TabsList>
          {tools.map((tool) => (
            <TabsContent key={tool.name} value={tool.name}>
              <Tray render={<div />}>
                <div className="flex items-center gap-2 ps-2">
                  <Text variant="code" render={<code />} className="min-w-0 flex-1 truncate">
                    {tool.command}
                  </Text>
                  <CopyButton
                    value={tool.command}
                    onCopied={() =>
                      captureAnalyticsEvent("connect command copied", { tool: tool.name })
                    }
                  />
                </div>
              </Tray>
            </TabsContent>
          ))}
        </Tabs>
        <Text render={<p />}>
          Needs the sbx CLI, signed in. Editors need{" "}
          <code className="font-mono">sbx ssh-config</code> once. A paused sandbox wakes up.
        </Text>
      </DialogContent>
    </Dialog>
  );
}
