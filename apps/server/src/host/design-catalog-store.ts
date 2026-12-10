import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { linesOf, writeWhole } from "../core/files";
import { oneAtATimeAcross } from "../core/lock";
import { type OwnerChangeFrom, recordOwnerChange } from "../core/owner-changes";
import { LIFE_STATE_DIR } from "../core/paths";
import {
  checkDesignBasic,
  type DesignChange,
  DesignRevision,
  defaultBasics,
  designBasics,
} from "../records/design-basics";
import {
  BLOCKS_VERSION,
  bundledCatalog,
  type Components,
  DesignCatalog,
} from "../records/design-catalog";
import {
  type ExitSlot,
  refusingCommand,
  runCommander,
  setExit,
} from "./cli-output";

// Where the look lives, as data (`docs/glossary.md`, "design catalog"):
//
// | copy      | file                                        | writer                                  |
// | draft     | `<state>/design/draft.json`                 | `life design save <file>`               |
// | history   | `<state>/design/publications.jsonl`, one whole revision a line | `life design publish` |
// | basics    | `<state>/design-history.jsonl`, one whole set, resetAll or undo a line         | `change_design` (desk)  |
//
// Live is the latest publication; each logical append is written whole, so a read or a backup sees a
// complete revision, and a backup carries the publication history (it copies Life's state, `host/export.ts`).
// The basics stayed where they were when the catalog grew components (`live-basics`), so no stored value moves.

const HISTORY = "design-history.jsonl";
const DESIGN = "design";

/** The catalog as served: the live basics and components, the draft's components, and one version over all three. */
export interface DesignCatalogRead {
  basics: Record<string, string>;
  blocks: number;
  components: Components;
  draft: Components;
  version: string;
}

export function designCatalogAt(state = LIFE_STATE_DIR) {
  const historyPath = join(state, HISTORY);
  const dir = join(state, DESIGN);
  const draftPath = join(dir, "draft.json");
  const publicationsPath = join(dir, "publications.jsonl");
  const lock = join(dir, "design.lock");

  const history = (): DesignRevision[] =>
    existsSync(historyPath)
      ? readFileSync(historyPath, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => DesignRevision.parse(JSON.parse(line)))
      : [];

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
      if (basics[name] !== undefined && basics[name] !== fallback) {
        previous[name] = basics[name];
        values[name] = fallback;
      }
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
        if (Object.hasOwn(basics, name)) {
          checkDesignBasic(name, value);
          basics[name] = value;
        }
      }
    }
    return { basics, stack };
  }

  const draftAt = () =>
    existsSync(draftPath)
      ? DesignCatalog.parse(JSON.parse(readFileSync(draftPath, "utf8")))
      : bundledCatalog;

  const liveAt = () => {
    const last = linesOf(publicationsPath).at(-1);
    return last === undefined
      ? bundledCatalog
      : DesignCatalog.parse(JSON.parse(last));
  };

  /** A stored catalog, or the bundled one when this build cannot draw it. */
  function componentsOf(catalog: () => typeof bundledCatalog): Components {
    try {
      return catalog().components;
    } catch {
      return bundledCatalog.components;
    }
  }

  const read = (): DesignCatalogRead => {
    const revisions = history();
    const { basics } = replay(revisions);
    const components = componentsOf(liveAt);
    const draft = componentsOf(draftAt);
    const version = new Bun.CryptoHasher("sha256")
      .update(JSON.stringify([revisions, basics, components, draft]))
      .digest("hex");
    return { basics, blocks: BLOCKS_VERSION, components, draft, version };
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
    /** The draft becomes the live catalog: phones pick it up on their next read. */
    async publish() {
      return await oneAtATimeAcross(lock)(() => {
        const line = `${JSON.stringify(draftAt())}\n`;
        writeWhole(
          publicationsPath,
          existsSync(publicationsPath)
            ? readFileSync(publicationsPath, "utf8") + line
            : line
        );
        return Promise.resolve(read());
      });
    },
    read,
    /**
     * The draft's components, checked and kept as the one draft (`life design save`). Nothing he sees changes until a
     * publish: the live catalog is what the phone draws.
     */
    async save(components: unknown, blocks: unknown = BLOCKS_VERSION) {
      const stored = DesignCatalog.parse({ blocks, components });
      return await oneAtATimeAcross(lock)(() => {
        writeWhole(draftPath, `${JSON.stringify(stored, null, 2)}\n`);
        return Promise.resolve(read());
      });
    },
  };
}

/** Builds `bun life design` (`list|show|save|publish|set|reset-all|undo`). Zero options on `design` itself. */
export function buildDesignCommand(slot: ExitSlot): Command {
  const cmd = new Command("design").description(
    "Read, edit, save and publish the design catalog"
  );
  const runChange = (revision: DesignChange, said: string) =>
    refusingCommand(async () => {
      if (!said.trim()) {
        throw new Error(
          "Usage: life design set <basic> <value> | reset-all | undo --said '<his words>'"
        );
      }
      console.log(
        JSON.stringify(
          await designCatalogAt().change(revision, {
            allowedBy: said,
            from: "terminal",
          })
        )
      );
      return 0;
    });

  cmd
    .command("list")
    .description("List design basics and values")
    .action(
      setExit(slot, () =>
        refusingCommand(() => {
          const { basics } = designCatalogAt().read();
          console.log(
            JSON.stringify(
              Object.fromEntries(
                Object.entries(designBasics).map(([key, basic]) => [
                  key,
                  { ...basic, value: basics[key] },
                ])
              ),
              null,
              2
            )
          );
          return 0;
        })
      )
    );

  cmd
    .command("show")
    .description("Show one design basic or component")
    .argument("<name>", "basic or component name")
    .action(
      setExit(slot, (name: string) =>
        refusingCommand(() => {
          const { basics, components, draft } = designCatalogAt().read();
          if (Object.hasOwn(designBasics, name)) {
            console.log(
              JSON.stringify(
                { ...designBasics[name], value: basics[name] },
                null,
                2
              )
            );
            return 0;
          }
          if (Object.hasOwn(draft, name)) {
            console.log(
              JSON.stringify(
                { draft: draft[name], live: components[name] },
                null,
                2
              )
            );
            return 0;
          }
          throw new Error(
            `Unknown basic or component: ${name}. Run design list.`
          );
        })
      )
    );

  cmd
    .command("save")
    .description("Save a draft design catalog JSON file")
    .argument("<file>", "path to catalog JSON")
    .action(
      setExit(slot, (file: string) =>
        refusingCommand(async () => {
          const body: { blocks?: unknown; components?: unknown } = JSON.parse(
            readFileSync(file, "utf8")
          );
          const { version } = await designCatalogAt().save(
            body.components ?? body,
            body.blocks
          );
          console.log(JSON.stringify({ saved: version }));
          return 0;
        })
      )
    );

  cmd
    .command("publish")
    .description("Publish the draft design catalog live")
    .action(
      setExit(slot, () =>
        refusingCommand(async () => {
          const { version } = await designCatalogAt().publish();
          console.log(JSON.stringify({ published: version }));
          return 0;
        })
      )
    );

  cmd
    .command("set")
    .description("Set one design basic on his words")
    .argument("<basic>", "basic name")
    .argument("<value>", "basic value")
    .requiredOption("--said <words>", "his words")
    .action(
      setExit(slot, (name: string, value: string, opts: { said: string }) =>
        runChange({ kind: "set", name, value }, opts.said)
      )
    );

  cmd
    .command("reset-all")
    .description("Reset all design basics on his words")
    .requiredOption("--said <words>", "his words")
    .action(
      setExit(slot, (opts: { said: string }) =>
        runChange({ kind: "resetAll" }, opts.said)
      )
    );

  cmd
    .command("undo")
    .description("Undo the last design change on his words")
    .requiredOption("--said <words>", "his words")
    .action(
      setExit(slot, (opts: { said: string }) =>
        runChange({ kind: "undo" }, opts.said)
      )
    );

  return cmd;
}

export const designCommand = (args: string[]) =>
  runCommander(buildDesignCommand, args);
