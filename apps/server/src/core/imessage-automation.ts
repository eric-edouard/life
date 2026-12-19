import { join } from "node:path";

import { z } from "zod";

import { keptReader } from "./file-read-cache";
import { readJson, writeJson } from "./files";
import { LIFE_STATE_DIR } from "./paths";
import { IMESSAGE_CLI_VERSION } from "./pinned";
import { isMac } from "./platform";

// iMessage automation (glossary): what its live test proved on this Mac (`proveAutomation`, `sources/imessage/imessage-automation-proof.ts`,
// on his tap only), and the rows the test made, read here so memory leaves them out by id (`isLifeOutput`). Life's
// state, not memory: only the test writes it, and his off (`life imessage-automation off`), which keeps `testRows`.

/** What the live test proves, one by one: an act missing here never runs `imessage-cli`. */
export const AUTOMATION_ACTS = [
  "reaction",
  "reply",
  "edit",
  "unsend",
  "read",
  "typing",
] as const;
export type AutomationAct = (typeof AUTOMATION_ACTS)[number];

const ImessageAutomation = z
  .object({
    acts: z.array(z.enum(AUTOMATION_ACTS)),
    /** `<cli version> <macOS build>` the acts were proven for: another one empties them, at read. */
    provenFor: z.string(),
    /** Every row the test made, as `read` ids (`imessage:<guid>`): only grows. */
    testRows: z.array(z.string()),
  })
  .strict();
export type ImessageAutomation = z.infer<typeof ImessageAutomation>;

export const IMESSAGE_AUTOMATION = join(
  LIFE_STATE_DIR,
  "imessage-automation.json"
);

const NONE: ImessageAutomation = { acts: [], provenFor: "", testRows: [] };
const readAutomation = keptReader(
  (path) => ImessageAutomation.safeParse(readJson(path)).data ?? NONE
);

/** The file as written, re-read only when it changed. */
export const readImessageAutomation = () => readAutomation(IMESSAGE_AUTOMATION);

/** Writes it whole: only `changeImessageAutomation`, and tests. */
export function writeImessageAutomation(a: ImessageAutomation) {
  writeJson(IMESSAGE_AUTOMATION, a);
}

/**
 * Changes it from the file as it is now (`proveAutomation`, and his off in `buildImessageAutomationCommand`), `testRows` only
 * growing: a row another writer recorded is never dropped.
 */
export function changeImessageAutomation(change: Partial<ImessageAutomation>) {
  const now = readImessageAutomation();
  writeImessageAutomation({
    ...now,
    ...change,
    testRows: [...new Set([...now.testRows, ...(change.testRows ?? [])])],
  });
}

let build: string | undefined;

/** This Mac's `<cli version> <macOS build>`, read once per process: an OS update restarts Life. */
export function automationBuildNow() {
  if (!isMac) {
    build ??= `${IMESSAGE_CLI_VERSION} non-darwin`;
    return build;
  }
  build ??= `${IMESSAGE_CLI_VERSION} ${new TextDecoder()
    .decode(Bun.spawnSync(["sw_vers", "-buildVersion"]).stdout)
    .trim()}`;
  return build;
}

/** The acts proven for this build: none once macOS or the CLI changed (nothing re-tests on its own). */
export const provenActsOf = (a: ImessageAutomation, now: string) =>
  a.provenFor === now ? a.acts : [];

/** Whether a test passed once, for another build: his Mac asks him to check again. */
export const isAutomationStaleOf = (a: ImessageAutomation, now: string) =>
  a.provenFor !== "" && a.provenFor !== now;
