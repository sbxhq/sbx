import { KeyStatuses, type ServiceAccountDetails } from "@sbx/contract";

export interface ServiceAccountStatus {
  readonly label: string;
  /** What is wrong, in a sentence; null when the account works or isn't checked yet. */
  readonly problem: string | null;
}

export const serviceAccountStatusOf = (
  serviceAccountDetails: ServiceAccountDetails | null,
): ServiceAccountStatus => {
  if (serviceAccountDetails === null) return { label: "Not added", problem: null };
  if (serviceAccountDetails.unavailableUntil !== null) {
    return {
      label: "Unavailable",
      problem: `${serviceAccountDetails.serviceName} isn't answering; sbx tries it again at ${serviceAccountDetails.unavailableUntil.toLocaleTimeString()}.`,
    };
  }
  switch (serviceAccountDetails.keyStatus) {
    case KeyStatuses.Accepted:
      return { label: "Works", problem: null };
    case KeyStatuses.Rejected:
      return {
        label: "Key refused",
        problem: `${serviceAccountDetails.serviceName} refused the key; sandboxes can't get resources until it is replaced.`,
      };
    case KeyStatuses.Unchecked:
      return { label: "Not checked", problem: null };
  }
};
