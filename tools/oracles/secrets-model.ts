/**
 * What the secrets oracles expect of a redacted output, computed from the printed text alone. It
 * registers no tests.
 */

export const MARKER = "[redacted]";
/** A cut-off end of a secret this long or longer must not show; a shorter one may. */
const SHORTEST_HIDDEN_END = 4;

/** Every occurrence of every secret in the text, as where it starts and where it ends. */
const occurrencesOf = (text: string, secrets: ReadonlyArray<string>) => {
  const occurrences: Array<{ readonly start: number; readonly end: number }> = [];
  for (const secret of secrets) {
    if (secret === "") continue;
    for (let at = text.indexOf(secret); at !== -1; at = text.indexOf(secret, at + 1))
      occurrences.push({ start: at, end: at + secret.length });
  }
  return occurrences;
};

/** Markers side by side read as one: two secrets printed together may become two. */
export const collapsed = (text: string) => {
  let previous = "";
  let current = text;
  while (current !== previous) {
    previous = current;
    current = current.replaceAll(`${MARKER}${MARKER}`, MARKER);
  }
  return current;
};

export type RedactedTails = {
  /** The kept text with each run of secret characters as one marker. */
  readonly hidden: string;
  /** The same, but with a cut-off end shorter than 4 characters left as it is. */
  readonly shown: string;
  /** How many characters of a secret the kept text starts with, cut off from the rest. */
  readonly cutOffEnd: number;
};

/**
 * What is owed for the text from `cut` on: every character inside an occurrence of a secret
 * replaced, each run by one marker, the occurrences found in the whole text so that one the cut
 * began inside still counts. A cut-off end shorter than 4 characters may show as it is.
 */
export const redactedTailsOf = (
  text: string,
  secrets: ReadonlyArray<string>,
  cut: number,
): RedactedTails => {
  const occurrences = occurrencesOf(text, secrets);
  const isCovered = (index: number, begunBeforeCut: boolean) =>
    occurrences.some(
      ({ start, end }) => start <= index && index < end && start < cut === begunBeforeCut,
    );
  let headEnd = cut;
  while (headEnd < text.length && isCovered(headEnd, true)) headEnd += 1;
  const keep = (from: number, to: number, shown: (index: number) => boolean) => {
    let kept = "";
    for (let index = from; index < to; index += 1) {
      if (shown(index)) kept += text[index] ?? "";
      else if (!kept.endsWith(MARKER)) kept += MARKER;
    }
    return kept;
  };
  const isPlain = (index: number) => !isCovered(index, true) && !isCovered(index, false);
  const rest = keep(headEnd, text.length, isPlain);
  const cutOffEnd = headEnd - cut;
  if (cutOffEnd === 0) return { hidden: collapsed(rest), shown: collapsed(rest), cutOffEnd };
  const hidden = collapsed(`${MARKER}${rest}`);
  if (cutOffEnd >= SHORTEST_HIDDEN_END) return { hidden, shown: hidden, cutOffEnd };
  // What of a short cut-off end is also a secret printed whole after the cut is replaced all the same.
  const head = keep(cut, headEnd, (index) => !isCovered(index, false));
  return { hidden, shown: collapsed(`${head}${rest}`), cutOffEnd };
};
