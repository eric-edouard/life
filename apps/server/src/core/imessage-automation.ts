import { statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { readJson, writeJson } from "./files";
import { LIFE_STATE_DIR } from "./paths";
import { IMESSAGE_CLI_VERSION } from "./pinned";

// iMessage automation (glossary): what its live test proved on this Mac (`proveAutomation`, `sources/messages-app.ts`,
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
let cached: { at: number; read: ImessageAutomation } | undefined;

/** The file as written, re-read only when it changed (memory asks per event). */
export function readImessageAutomation(): ImessageAutomation {
  const at = statSync(IMESSAGE_AUTOMATION, { throwIfNoEntry: false })?.mtimeMs;
  if (at === undefined) {
    cached = undefined;
    return NONE;
  }
  if (cached?.at !== at) {
    cached = {
      at,
      read:
        ImessageAutomation.safeParse(readJson(IMESSAGE_AUTOMATION)).data ??
        NONE,
    };
  }
  return cached.read;
}

/** Writes it whole: only `changeImessageAutomation`, and tests. */
export function writeImessageAutomation(a: ImessageAutomation) {
  writeJson(IMESSAGE_AUTOMATION, a);
  cached = undefined;
}

/**
 * Changes it from the file as it is now (`proveAutomation`, and his off in `imessageAutomationCommand`), `testRows` only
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
