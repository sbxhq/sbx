import { type ConnectionDetails, KeyStatuses } from "@sbx/contract";
import { toast } from "sonner";

/** Tells the person what the provider said about the key just saved. */
export const announceKeyCheck = (
  connectionDetails: ConnectionDetails,
  what: "added" | "saved" | "checked",
) => {
  switch (connectionDetails.keyStatus) {
    case KeyStatuses.Accepted:
      toast.success(`${connectionDetails.providerName} ${what}; it works`);
      return;
    case KeyStatuses.Rejected:
      toast.error(`${connectionDetails.providerName} refused the key. Replace it to use it.`);
      return;
    case KeyStatuses.Unchecked:
      toast.warning(
        `${connectionDetails.providerName} ${what}, but sbx couldn't reach it to verify the key.`,
      );
      return;
  }
};
