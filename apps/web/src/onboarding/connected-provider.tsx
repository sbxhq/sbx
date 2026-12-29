import { type ConnectionDetails, ImageStatuses } from "@sbx/contract";
import { BusyButton } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import { Spinner } from "@sbx/ui/components/spinner";
import { Tray, TrayRow, TrayRowMark, TrayRowText } from "@sbx/ui/components/tray";
import { CheckIcon } from "lucide-react";
import { useState } from "react";

import { useAllows } from "../account/use-allows.ts";
import { BaseImageDialog } from "../connections/base-image-dialog.tsx";
import { useBuildBaseImage } from "../connections/use-build-base-image.ts";
import { Logo } from "../shared/logo.tsx";
import { baseImageLineOf } from "./base-image-line-of.ts";

/**
 * A provider whose key works, in one row with its base image's state in one short line. A failed
 * build opens its log, with why and another try; while it builds, the log is in the settings.
 */
export function ConnectedProvider(props: { connection: ConnectionDetails }) {
  const { connection } = props;
  const { providerName, baseImageStatus } = connection;
  const manage = useAllows("manageConnections");
  const buildBaseImage = useBuildBaseImage(connection);
  const [logOpen, setLogOpen] = useState(false);
  const building = baseImageStatus === ImageStatuses.Building;
  const failed = baseImageStatus === ImageStatuses.Failed;
  return (
    <>
      <Tray aria-label={providerName}>
        <TrayRow>
          <TrayRowMark>
            <Logo id={connection.providerId} />
          </TrayRowMark>
          <TrayRowText
            className="flex-1"
            title={providerName}
            detail={baseImageLineOf(connection)}
          />
          {building && <Spinner aria-label="Building" />}
          {failed && (
            <Button variant="outline" onClick={() => setLogOpen(true)}>
              View log
            </Button>
          )}
          {baseImageStatus === null && manage.allowed && (
            // buildBaseImage shows its own failure.
            <BusyButton
              variant="outline"
              onAction={() => buildBaseImage.mutateAsync().then(() => undefined)}
              onError={() => undefined}
            >
              Create template
            </BusyButton>
          )}
          {baseImageStatus === ImageStatuses.Built && (
            <CheckIcon aria-hidden="true" className="size-4" />
          )}
        </TrayRow>
      </Tray>
      <BaseImageDialog
        connection={connection}
        canManage={manage.allowed}
        onRebuild={() => buildBaseImage.mutate()}
        open={logOpen}
        onOpenChange={setLogOpen}
      />
    </>
  );
}
