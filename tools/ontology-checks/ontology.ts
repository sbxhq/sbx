import * as Fs from "node:fs";
import * as Path from "node:path";

/** A word or phrase on one of docs/ontology.md's _Avoid_ lists. */
export type AvoidedTerm = {
  readonly term: string;
  /** What the list says after the word in parentheses ("in code", "that word is for compute"). */
  readonly qualifier: string | undefined;
};

/** Where in a source file a piece of text is. */
type SourceKind = "identifier" | "comment" | "string";

export type SourceText = {
  readonly kind: SourceKind;
  readonly text: string;
  readonly line: number;
};

const AVOID_LIST = /_Avoid:_([\s\S]*?)(?=\n- \*\*|\n\n|\n#|$)/gu;

/** Every term on every _Avoid_ list, split at the commas that aren't inside parentheses. */
export const avoidedTerms = (ontology: string): ReadonlyArray<AvoidedTerm> =>
  Array.from(ontology.matchAll(AVOID_LIST)).flatMap(([, list = ""]) => {
    const terms: Array<AvoidedTerm> = [];
    let depth = 0;
    let current = "";
    for (const character of list.replaceAll(/\s+/gu, " ").trim().replace(/\.$/u, "")) {
      if (character === "(") depth += 1;
      if (character === ")") depth -= 1;
      if (character === "," && depth === 0) {
        terms.push(termOf(current));
        current = "";
        continue;
      }
      current += character;
    }
    terms.push(termOf(current));
    return terms;
  });

const termOf = (entry: string): AvoidedTerm => {
  const [, term = "", qualifier] = /^\s*([^(]*?)\s*(?:\((.*)\))?\s*$/u.exec(entry) ?? [];
  return { term, qualifier };
};

/** `providerSandboxId`, `provider_sandbox_id`, `OAuthToken`: the words an identifier is made of. */
const wordsOf = (identifier: string) =>
  Array.from(identifier.matchAll(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/gu), ([word]) =>
    word.toLowerCase(),
  );

/**
 * Whether some run of the identifier's words spells the term, plural too: `vmId` and `VM_IDS`
 * spell "VM id", `OAuthToken` spells "OAuth token", `repository` doesn't spell "repo".
 */
export const spells = (identifier: string, term: string) => {
  const spelled = term.toLowerCase().replaceAll(/[^a-z0-9]/gu, "");
  const words = wordsOf(identifier);
  for (let start = 0; start < words.length; start += 1) {
    let joined = "";
    for (const word of words.slice(start)) {
      joined += word;
      if (joined === spelled || joined === `${spelled}s` || joined === `${spelled}es`) return true;
      if (joined.length >= spelled.length + 2) break;
    }
  }
  return false;
};

const spokenTerms = new Map<string, RegExp>();

/** Whether prose says the term as words of its own: "an adapter", "VM ids", "sub-keys". */
export const says = (prose: string, term: string) => {
  let spoken = spokenTerms.get(term);
  if (spoken === undefined) {
    const words = term
      .split(/[\s-]+/u)
      .map((word) => word.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&"));
    spoken = new RegExp(`(?<![\\w-])${words.join("[\\s-]+")}(?:e?s)?(?![\\w-])`, "iu");
    spokenTerms.set(term, spoken);
  }
  return spoken.test(prose);
};

const IDENTIFIER = /[A-Za-z_$][\w$]*/gu;

/**
 * Splits TypeScript source into its identifiers, comments and strings (template text included),
 * each with its line. JSX text reads as identifiers; regular expressions as code.
 */
export const sourceTexts = (source: string): ReadonlyArray<SourceText> => {
  const texts: Array<SourceText> = [];
  let line = 1;
  let index = 0;
  // Each open template literal's `${` depth, so a `}` knows whether it ends a substitution.
  const templates: Array<number> = [];
  let braces = 0;
  let code = "";
  let codeLine = 1;
  const flushCode = () => {
    const lines = code.split("\n");
    lines.forEach((text, offset) => {
      for (const [identifier] of text.matchAll(IDENTIFIER)) {
        texts.push({ kind: "identifier", text: identifier, line: codeLine + offset });
      }
    });
    code = "";
  };
  const take = (sourceKind: SourceKind, end: number) => {
    flushCode();
    const text = source.slice(index, end);
    texts.push({ kind: sourceKind, text, line });
    line += text.split("\n").length - 1;
    index = end;
    codeLine = line;
  };
  // A backslash takes the character after it along.
  const escapedLength = (at: number) => {
    if (source[at] === "\\") return 2;
    return 1;
  };
  const stringEnd = (from: number, quote: string) => {
    let end = from;
    while (end < source.length && source[end] !== quote && source[end] !== "\n") {
      end += escapedLength(end);
    }
    return end + 1;
  };
  const templateEnd = (from: number) => {
    let end = from;
    while (end < source.length && source[end] !== "`" && !source.startsWith("${", end)) {
      end += escapedLength(end);
    }
    return end;
  };
  const regexEnd = (from: number) => {
    let end = from;
    let inClass = false;
    while (end < source.length && source[end] !== "\n") {
      const character = source[end];
      if (character === "\\") {
        end += 2;
        continue;
      }
      if (character === "[") inClass = true;
      if (character === "]") inClass = false;
      if (character === "/" && !inClass)
        return end + 1 + (/^[a-z]*/u.exec(source.slice(end + 1))?.[0].length ?? 0);
      end += 1;
    }
    return end;
  };
  const startsRegex = () => /(?:^|[(,=:[!&|?{};]|\breturn)\s*$/u.test(code.slice(-20));
  while (index < source.length) {
    const character = source[index] ?? "";
    if (templates.length > 0) {
      const open = templates.at(-1);
      if (source[index] === "`" && braces === open) {
        templates.pop();
        index += 1;
        continue;
      }
      if (source.startsWith("${", index) && braces === open) {
        braces += 1;
        index += 2;
        code += "  ";
        continue;
      }
      if (character === "}" && braces === (open ?? 0) + 1) {
        braces -= 1;
        index += 1;
        take("string", templateEnd(index));
        continue;
      }
    }
    if (source.startsWith("//", index)) {
      let lineEnd = source.indexOf("\n", index);
      if (lineEnd === -1) lineEnd = source.length;
      take("comment", lineEnd);
      continue;
    }
    if (source.startsWith("/*", index)) {
      let close = source.indexOf("*/", index + 2);
      if (close === -1) close = source.length - 2;
      take("comment", close + 2);
      continue;
    }
    if (character === '"' || character === "'") {
      take("string", stringEnd(index + 1, character));
      continue;
    }
    if (character === "`") {
      index += 1;
      templates.push(braces);
      take("string", templateEnd(index));
      continue;
    }
    if (character === "/" && startsRegex()) {
      code += source.slice(index, regexEnd(index + 1)).replaceAll(/[\w$]/gu, " ");
      index = regexEnd(index + 1);
      continue;
    }
    if (character === "{") braces += 1;
    if (character === "}") braces -= 1;
    code += character;
    if (character === "\n") line += 1;
    index += 1;
  }
  flushCode();
  return texts;
};

const SOURCE = /\.(ts|tsx)$/u;

export const sourceFiles = (root: string, directory: string): ReadonlyArray<string> =>
  Fs.readdirSync(Path.join(root, directory), { withFileTypes: true }).flatMap((entry) => {
    const relative = Path.posix.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") return [];
      return sourceFiles(root, relative);
    }
    if (SOURCE.test(entry.name) && !entry.name.endsWith(".gen.ts")) return [relative];
    return [];
  });
