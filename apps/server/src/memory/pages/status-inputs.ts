import { join } from "node:path";

import { filesIn } from "../../core/files";
import type { Correction } from "../../records/correction";
import type { Observation } from "../../records/observation";
import type { ObservationStatusInputs } from "../corrections/status-folds";
import { OWNER } from "../identity/read-truth";
import { readObservationStatusInputs } from "../observations/observation-status";
import { PAGE_KINDS, PAGES } from "../store/memory-paths";
import type { Parsed } from "./page-format";
import { frozenOnlyOf, layoutOf, parsePage } from "./page-format";

/** Whether some page layout freezes a section now (`layoutOf`): with every add-on on none does. */
export const hasFrozen = () =>
  layoutOf(OWNER).frozen.length > 0 || layoutOf("person:x").frozen.length > 0;

/** Every page file on disk, parsed. */
export async function readParsedPages() {
  const texts = await Promise.all(
    PAGE_KINDS.map(
      async (kind) =>
        await Promise.all(
          (await filesIn(join(PAGES, kind), ".md")).map((n) =>
            Bun.file(join(PAGES, kind, n)).text()
          )
        )
    )
  );
  return texts.flat().flatMap((t) => parsePage(t) ?? []);
}

/**
 * `statusInputs` with the observations only a frozen section cites (`frozenOnlyOf`), for a reader to hide
 * (`isCitedOnlyByFrozen`); the steps that compute never ask. `pages`: the parsed pages when the caller holds them; with
 * every add-on on, no page is read or scanned.
 */
export async function forReaders(
  statusInputs: ObservationStatusInputs,
  pages?: Parsed[]
) {
  return hasFrozen()
    ? {
        ...statusInputs,
        frozenOnly: frozenOnlyOf(pages ?? (await readParsedPages())),
      }
    : statusInputs;
}

/** `readObservationStatusInputs`, for a reader (`forReaders`). */
export async function readReaderStatusInputs(
  corrections: Correction[],
  read?: Promise<Observation[]>,
  pages?: Parsed[]
) {
  return await forReaders(
    await readObservationStatusInputs(corrections, read),
    pages
  );
}
