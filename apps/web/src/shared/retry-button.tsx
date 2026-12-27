import { BusyButton } from "@sbx/ui/components/busy-button";

/** Reads what didn't load again, busy until the answer is back. */
export function RetryButton(props: { onRetry: () => Promise<unknown> }) {
  return (
    <BusyButton variant="outline" onAction={() => props.onRetry().then(() => undefined)}>
      Try again
    </BusyButton>
  );
}
