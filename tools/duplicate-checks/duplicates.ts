import * as Fs from "node:fs";
import * as Path from "node:path";

type Token = { readonly text: string; readonly line: number };

/** A stretch of tokens found twice: in `first` and `second` (one file, or two), from line to line. */
export type Clone = {
  readonly first: string;
  readonly firstLines: readonly [number, number];
  readonly second: string;
  readonly secondLines: readonly [number, number];
  readonly tokens: number;
};

const SOURCE = /\.(ts|tsx)$/u;

export const sourceFiles = (
  root: string,
  directory: string,
  skip: (file: string) => boolean,
): ReadonlyArray<string> =>
  Fs.readdirSync(Path.join(root, directory), { withFileTypes: true }).flatMap((entry) => {
    const relative = Path.posix.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") return [];
      return sourceFiles(root, relative, skip);
    }
    if (SOURCE.test(entry.name) && !entry.name.endsWith(".d.ts") && !skip(relative)) {
      return [relative];
    }
    return [];
  });

// Comments and whitespace separate tokens; strings, template literals, numbers, words and
// punctuation are tokens. A template literal is read to its closing backtick, which is enough
// for comparing code with code.
const TOKEN =
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|\s+|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`|[A-Za-z_$][\w$]*|\d[\w.]*|=>|\.\.\.|[=!]==?|&&|\|\||\?\?|[^\s]/gu;

/** The file's tokens, without comments and import declarations, each with its line. */
export const tokensOf = (source: string): ReadonlyArray<Token> => {
  const tokens: Array<Token> = [];
  let line = 1;
  let inImport = false;
  for (const match of source.matchAll(TOKEN)) {
    const text = match[0];
    const startLine = line;
    line += text.split("\n").length - 1;
    if (/^\s|^\/[/*]/u.test(text)) continue;
    const previous = tokens.at(-1)?.text;
    const startsStatement = previous === undefined || previous === ";" || previous === "}";
    if (text === "import" && startsStatement) inImport = true;
    if (inImport) {
      if (text === ";") inImport = false;
      continue;
    }
    tokens.push({ text, line: startLine });
  }
  return tokens;
};

// Two polynomial hashes of each window, kept under 2^53 so plain numbers hold them exactly.
const MODULI = [1_000_000_007, 998_244_353] as const;
const BASE = 100_003;

/** The key of every window of `size` token ids, rolled along the file. */
const windowKeys = (ids: ReadonlyArray<number>, size: number): ReadonlyArray<string> => {
  if (ids.length < size) return [];
  const leading = MODULI.map((modulus) => {
    let power = 1;
    for (let step = 1; step < size; step += 1) power = (power * BASE) % modulus;
    return power;
  });
  const hashes = MODULI.map((modulus) =>
    ids.slice(0, size).reduce((hash, id) => (hash * BASE + id) % modulus, 0),
  );
  const keys = [hashes.join(",")];
  for (let index = size; index < ids.length; index += 1) {
    for (const [position, modulus] of MODULI.entries()) {
      const outgoing = ((ids[index - size] ?? 0) * (leading[position] ?? 0)) % modulus;
      const hash = ((hashes[position] ?? 0) - outgoing + modulus) % modulus;
      hashes[position] = (hash * BASE + (ids[index] ?? 0)) % modulus;
    }
    keys.push(hashes.join(","));
  }
  return keys;
};

/**
 * Every stretch of at least `minimum` tokens that is in two places, each pair of places once,
 * grown to the longest run both share.
 */
export const clonesIn = (
  files: ReadonlyMap<string, ReadonlyArray<Token>>,
  minimum: number,
): ReadonlyArray<Clone> => {
  const vocabulary = new Map<string, number>();
  const idsOf = new Map(
    [...files].map(([file, tokens]) => [
      file,
      tokens.map((token) => {
        const id = vocabulary.get(token.text) ?? vocabulary.size + 1;
        vocabulary.set(token.text, id);
        return id;
      }),
    ]),
  );
  const windows = new Map<string, Array<{ file: string; index: number }>>();
  for (const [file, ids] of idsOf) {
    for (const [index, key] of windowKeys(ids, minimum).entries()) {
      const places = windows.get(key);
      if (places === undefined) windows.set(key, [{ file, index }]);
      else places.push({ file, index });
    }
  }
  const tokensIn = (file: string) => files.get(file) ?? [];
  const same = (first: string, firstIndex: number, second: string, secondIndex: number) => {
    const left = idsOf.get(first)?.[firstIndex];
    return left !== undefined && left === idsOf.get(second)?.[secondIndex];
  };
  const clones: Array<Clone> = [];
  for (const places of windows.values()) {
    for (const [position, first] of places.entries()) {
      for (const second of places.slice(position + 1)) {
        // A run is reported once, from where it starts.
        if (same(first.file, first.index - 1, second.file, second.index - 1)) continue;
        let length = 0;
        while (same(first.file, first.index + length, second.file, second.index + length)) {
          length += 1;
        }
        // A hash collision, or a run that overlaps itself.
        if (length < minimum) continue;
        if (first.file === second.file && second.index < first.index + length) continue;
        const firstTokens = tokensIn(first.file);
        const secondTokens = tokensIn(second.file);
        clones.push({
          first: first.file,
          firstLines: [
            firstTokens[first.index]?.line ?? 0,
            firstTokens[first.index + length - 1]?.line ?? 0,
          ],
          second: second.file,
          secondLines: [
            secondTokens[second.index]?.line ?? 0,
            secondTokens[second.index + length - 1]?.line ?? 0,
          ],
          tokens: length,
        });
      }
    }
  }
  return clones;
};

/** Each pair of files (`a ~ b`, or one file twice) with the tokens copied between them. */
export const copiedTokensByPair = (clones: ReadonlyArray<Clone>): Record<string, number> => {
  const pairs: Record<string, number> = {};
  for (const clone of clones) {
    const key = [clone.first, clone.second].toSorted().join(" ~ ");
    pairs[key] = (pairs[key] ?? 0) + clone.tokens;
  }
  return Object.fromEntries(
    Object.entries(pairs).toSorted(([left], [right]) => left.localeCompare(right)),
  );
};
