// A logo as a single-colour mark in the text colour, so every logo has the same weight in both themes.
export function LogoMark(props: { file: string }) {
  const image = `url(/logos/${props.file})`;
  return (
    <span
      aria-hidden="true"
      className="size-6 shrink-0 bg-foreground"
      style={{
        maskImage: image,
        maskSize: "contain",
        maskRepeat: "no-repeat",
        maskPosition: "center",
      }}
    />
  );
}
