import { KeyStatuses, type ServiceAccountDetails } from "@sbx/contract";

/** What is wrong with an account, as its dot's tone and a word for its row; none when it works. */
export const serviceAccountStatusOf = (serviceAccountDetails: ServiceAccountDetails) => {
  if (serviceAccountDetails.keyStatus === KeyStatuses.Rejected) {
    return { tone: "danger" as const, label: "Key refused" };
  }
  if (serviceAccountDetails.unavailableUntil !== null) {
    return { tone: "warning" as const, label: "Not responding" };
  }
  if (serviceAccountDetails.keyStatus === KeyStatuses.Unchecked) {
    return { tone: "warning" as const, label: "Not checked" };
  }
  return null;
};
