import { Spinner } from "@sbx/ui/components/spinner";

/**
 * A signed-out page still loading: the spinner alone, since the layout hides the wordmark while it
 * shows. The page then appears whole, centred where it stays, so nothing moves.
 */
export function SignedOutLoading() {
  return (
    <div data-loading className="grid h-48 place-items-center">
      <Spinner />
    </div>
  );
}
