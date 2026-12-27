/** Where to make a key, when sbx knows; nothing otherwise. */
export function KeyGuideHint(props: { name: string; keyGuideUrl: string | null }) {
  if (props.keyGuideUrl === null) return null;
  return (
    <>
      Make one in the{" "}
      <a href={props.keyGuideUrl} target="_blank" rel="noreferrer" className="ix-link">
        {props.name} dashboard
      </a>
      .
    </>
  );
}
