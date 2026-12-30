import { SANDBOX_NAME_LENGTH, slugBaseOf, SSH_HOST_SUFFIX } from "@sbx/contract";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** A DNS label's limit, which host pickers and `ssh` itself expect a host to keep. */
const MAX_HOST_LENGTH = 63;

const cut = (words: string, length: number) => words.slice(0, length).replace(/-+$/u, "");

const twoDigits = (value: number) => String(value).padStart(2, "0");

/**
 * What a sandbox nobody named is called: its branch and when it started, `main-dec30-1810`, on the
 * clock of whoever started it. In UTC without a time zone, or in one this runtime doesn't know.
 */
export const unnamedSandboxNameOf = (
  branch: string | null,
  startedAt: DateTime.Utc,
  timeZone: string | undefined,
) => {
  const namedZone = Option.flatMap(Option.fromNullishOr(timeZone), DateTime.zoneMakeNamed);
  const { month, day, hour, minute } = Option.match(namedZone, {
    onNone: () => DateTime.toParts(startedAt),
    onSome: (zone) => DateTime.toParts(DateTime.setZone(startedAt, zone)),
  });
  const time = `${MONTHS[month - 1]}${day}-${twoDigits(hour)}${twoDigits(minute)}`;
  // Room for the time and a number after it: a long branch must not push out what differs.
  const branchWords = cut(slugBaseOf(branch ?? ""), SANDBOX_NAME_LENGTH - time.length - 4);
  return `${branchWords || "sandbox"}-${time}`;
};

/** `<repository>-<name>.sbx`; a long repository name is cut, never the sandbox's own. */
const sshHostOf = (repositoryName: string | null, name: string) => {
  const nameWords = slugBaseOf(name);
  const room = MAX_HOST_LENGTH - SSH_HOST_SUFFIX.length - nameWords.length - 1;
  const repositoryWords = cut(slugBaseOf(repositoryName ?? ""), room);
  return `${[repositoryWords, nameWords].filter((words) => words !== "").join("-")}${SSH_HOST_SUFFIX}`;
};

/** The sandbox's name and SSH host, numbered (`fix-billing-2`) while its organization has that host. */
export const freeSandboxNamesOf = (
  repositoryName: string | null,
  name: string,
  takenHosts: ReadonlyArray<string>,
) => {
  let freeName = name;
  for (let number = 2; takenHosts.includes(sshHostOf(repositoryName, freeName)); number += 1) {
    const ending = `-${number}`;
    freeName = `${name.slice(0, SANDBOX_NAME_LENGTH - ending.length).trimEnd()}${ending}`;
  }
  return { name: freeName, sshHost: sshHostOf(repositoryName, freeName) };
};
