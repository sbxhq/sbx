import { type ConnectionDetails, type ConnectionId, ImageStatuses } from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@sbx/ui/components/dialog";
import { Text } from "@sbx/ui/components/text";
import { queryOptions, useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/run-api.ts";
import { BuildLog } from "../shared/build-log.tsx";

/** What a connection's latest base image build printed. */
const baseImageLogQuery = (connectionId: ConnectionId) =>
  queryOptions({
    queryKey: ["base-image-log", connectionId],
    queryFn: ({ signal }) =>
      runApi((client) => client.connection.baseImageLog({ params: { connectionId } }), signal),
  });

/**
 * What the latest base image build printed, read again every few seconds while it builds, and the
 * one action it leads to: building it again.
 */
export function BaseImageDialog(props: {
  connection: ConnectionDetails;
  canManage: boolean;
  onRebuild: () => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const connectionId = props.connection.id;
  const building = props.connection.baseImageStatus === ImageStatuses.Building;
  const log = useQuery({
    ...baseImageLogQuery(connectionId),
    enabled: props.open,
    refetchInterval: () => {
      if (building) return 3000;
      return false;
    },
  });
  let empty = "Nothing printed yet.";
  if (log.isPending) empty = "Loading the log…";
  if (log.isError) empty = "Couldn't load the log.";
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent size="3xl">
        <DialogHeader>
          <DialogTitle>{props.connection.providerName} base image</DialogTitle>
        </DialogHeader>
        {props.connection.baseImageStatus === ImageStatuses.Failed && (
          <Text variant="error" className="wrap-anywhere">
            {props.connection.baseImageError}
          </Text>
        )}
        <BuildLog label="Base image build log" log={log.data?.log} empty={empty} />
        {props.canManage && !building && (
          <DialogFooter>
            <Button variant="outline" onClick={props.onRebuild}>
              Build again
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
