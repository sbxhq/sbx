import { useState } from "react";

/**
 * A provider's, service's or coding agent's own mark, by its id: the images are the web app's
 * (`public/logos/<id>.png`), so the code never names a vendor. It fills a row's mark, or stands
 * alone at text size beside a name. An image that is missing or fails to load shows the id's
 * initial in the same box instead of a broken image.
 */
export function Logo(props: { id: string; inline?: boolean }) {
  const [failedId, setFailedId] = useState<string>();
  const initial = props.id.charAt(0).toUpperCase();
  if (failedId === props.id) {
    if (props.inline !== true) return initial;
    return (
      <span
        aria-hidden="true"
        className="inline-grid size-5 shrink-0 place-items-center rounded-sm bg-muted text-xs font-medium text-foreground outline -outline-offset-1 outline-border"
      >
        {initial}
      </span>
    );
  }
  const onError = () => setFailedId(props.id);
  if (props.inline === true) {
    return (
      <img
        src={`/logos/${props.id}.png`}
        alt=""
        width={20}
        height={20}
        onError={onError}
        className="rounded-sm outline -outline-offset-1 outline-border"
      />
    );
  }
  return <img src={`/logos/${props.id}.png`} alt="" width={32} height={32} onError={onError} />;
}
