import type { HostPlatform } from "../platform/host-platform-contract";
import { onThisComputer } from "./overview-words";

// Why something failed, as Activity says it: one of a few plain causes, read from the error's own words. Those words are
// never shown: they hold paths, accounts and ids, and stay in the log's own line.

const CAUSES: readonly (readonly [RegExp, string])[] = [
  [/invalid_grant|expired or revoked/i, "Google signed Life out"],
  [/keyring|keychain/i, "The Mac’s keychain was busy"],
  [
    /full disk access|operation not permitted|\beperm\b|authorization denied/i,
    "Life needs Full Disk Access",
  ],
  [
    /timed? ?out|timeout|took too long|no answer|did ?n[o’']t answer|not answer in/i,
    "It took too long",
  ],
  [
    /econnrefused|econnreset|socket|unable to connect/i,
    "Another part of Life wasn’t running",
  ],
  [/google|\bgog\b|oauth/i, "Google didn’t answer"],
];

/** What is said when no plain cause fits. */
const OPEN_IT = "Open it for the details";

export const causeOf = (
  error: unknown,
  computer: HostPlatform["computerWord"]
): string =>
  onThisComputer(
    CAUSES.find(([is]) => typeof error === "string" && is.test(error))?.[1] ??
      OPEN_IT,
    computer
  );
