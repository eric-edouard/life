import { join } from "node:path";

import { writeWhole } from "../../core/files";
import { sha256Hex } from "../../core/hash";
import { rowsOf } from "../../core/jsonl";
import { oneAtATimeAcross } from "../../core/lock";
import { LIFE_STATE_DIR } from "../../core/paths";
import type { OwnerChangeFrom } from "../../records/owner-change";
import { recordOwnerChange } from "../settings/owner-changes";
import type { DesignChange } from "./design-basics";
import {
  checkDesignBasic,
  DesignRevision,
  defaultBasics,
} from "./design-basics";

// Where the look lives, as data (`docs/glossary.md`, "design catalog"):
//
// | copy   | file                                                                     | writer                          |
// | basics | `<state>/design-history.jsonl`, one whole set, resetAll or undo a line   | `change_design` (agent service) |
//
// Each logical append is written whole, so a read or a backup sees a complete revision, and a backup carries the history.
// Any historical A2UI files left under `<state>/design/` are untouched on disk.

const HISTORY = "design-history.jsonl";
const DESIGN = "design";

/** The catalog as served: the live thread basics and their version hash. */
export interface DesignCatalogRead {
  basics: Record<string, string>;
  version: string;
}

export function designCatalogAt(state = LIFE_STATE_DIR) {
  const historyPath = join(state, HISTORY);
  const lock = join(state, DESIGN, "design.lock");

  const history = (): DesignRevision[] => rowsOf(historyPath, DesignRevision);

  /** The basic values applied by `change` (forward, or reverted when `isUndo`). */
  function revisionValuesOf(
    change: Exclude<DesignRevision, { kind: "undo" }>,
    isUndo: boolean
  ): Record<string, string> {
    if (change.kind === "set") {
      return { [change.name]: isUndo ? change.previous : change.value };
    }
    return isUndo ? change.previous : change.values;
  }

  /** A `resetAll` revision for the keys currently differing from `defaultBasics`, or null when already at defaults. */
  function resetAllRevisionOf(
    basics: Record<string, string>
  ): Extract<DesignRevision, { kind: "resetAll" }> | null {
    const previous: Record<string, string> = {};
    const values: Record<string, string> = {};
    for (const [name, fallback] of Object.entries(defaultBasics)) {
      if (!(basics[name] !== undefined && basics[name] !== fallback)) {
        continue;
      }
      previous[name] = basics[name];
      values[name] = fallback;
    }
    return Object.keys(values).length > 0
      ? { kind: "resetAll", previous, values }
      : null;
  }

  /** The basics the history settles on, and its stack of changes for undo. */
  function replay(revisions: DesignRevision[]) {
    const basics = { ...defaultBasics };
    const stack: Exclude<DesignRevision, { kind: "undo" }>[] = [];
    for (const revision of revisions) {
      const isUndo = revision.kind === "undo";
      const change = isUndo ? stack.pop() : revision;
      if (!change) {
        continue;
      }
      if (!isUndo) {
        stack.push(change);
      }
      for (const [name, value] of Object.entries(
        revisionValuesOf(change, isUndo)
      )) {
        if (!Object.hasOwn(basics, name)) {
          continue;
        }
        checkDesignBasic(name, value);
        basics[name] = value;
      }
    }
    return { basics, stack };
  }

  const read = (): DesignCatalogRead => {
    const revisions = history();
    const { basics } = replay(revisions);
    const version = sha256Hex(JSON.stringify([revisions, basics]));
    return { basics, version };
  };

  return {
    async change(
      revision: DesignChange,
      context: { allowedBy: string; from: OwnerChangeFrom }
    ) {
      if (revision.kind === "set") {
        checkDesignBasic(revision.name, revision.value);
      }
      return await oneAtATimeAcross(lock)(() => {
        const revisions = history();
        const { basics, stack } = replay(revisions);
        if (revision.kind === "undo") {
          if (!stack.length) {
            throw new Error("No design change to undo.");
          }
          revisions.push(revision);
        } else if (revision.kind === "resetAll") {
          // Capture only changed keys and today's defaults: untouched defaults keep evolving, and one undo restores all.
          const reset = resetAllRevisionOf(basics);
          if (!reset) {
            return Promise.resolve(read());
          }
          revisions.push(reset);
        } else {
          // Keep the former value even when a future build refreshes its bundled defaults.
          const previous = basics[revision.name];
          if (previous === undefined) {
            throw new Error("Unknown design basic.");
          }
          revisions.push({ ...revision, previous });
        }
        writeWhole(
          historyPath,
          `${revisions.map((r) => JSON.stringify(r)).join("\n")}\n`
        );
        recordOwnerChange(
          {
            ...context,
            act: "design",
            ref: "design",
            what: JSON.stringify(revision),
          },
          state
        );
        return Promise.resolve(read());
      });
    },
    read,
  };
}
