import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { linesOf, writeWhole } from "../core/files";
import { oneAtATimeAcross } from "../core/lock";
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

// Where the look lives, as data (`docs/glossary.md`, "design catalog"):
//
// | copy      | file                                        | writer                                  |
// | draft     | `<state>/design/draft.json`                 | `life design save <file>`               |
// | history   | `<state>/design/publications.jsonl`, one whole revision a line | `life design publish` |
// | basics    | `<state>/design-history.jsonl`, one whole change a line         | `change_design` (desk)  |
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

  /** The basics the history settles on, and its stack of sets for undo. */
  function replay(revisions: DesignRevision[]) {
    const basics = { ...defaultBasics };
    const stack: Extract<DesignRevision, { kind: "set" }>[] = [];
    for (const revision of revisions) {
      const set = revision.kind === "set" ? revision : stack.pop();
      if (!set) {
        continue;
      }
      if (revision.kind === "set") {
        stack.push(revision);
      }
      const value = revision.kind === "set" ? set.value : set.previous;
      if (Object.hasOwn(basics, set.name)) {
        checkDesignBasic(set.name, value);
        basics[set.name] = value;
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
    async change(revision: DesignChange) {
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

export async function designCommand(args: string[]) {
  const [command, name] = args;
  const store = designCatalogAt();
  try {
    if (command === "list" && args.length === 1) {
      const { basics } = store.read();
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
    } else if (command === "show" && name && args.length === 2) {
      const { basics, components, draft } = store.read();
      if (Object.hasOwn(designBasics, name)) {
        console.log(
          JSON.stringify(
            { ...designBasics[name], value: basics[name] },
            null,
            2
          )
        );
      } else if (Object.hasOwn(draft, name)) {
        console.log(
          JSON.stringify(
            { draft: draft[name], live: components[name] },
            null,
            2
          )
        );
      } else {
        throw new Error(
          `Unknown basic or component: ${name}. Run design list.`
        );
      }
    } else if (command === "save" && name && args.length === 2) {
      // The whole `{blocks, components}` a read gives, or just its components map.
      const body: { blocks?: unknown; components?: unknown } = JSON.parse(
        readFileSync(name, "utf8")
      );
      const { version } = await store.save(
        body.components ?? body,
        body.blocks
      );
      console.log(JSON.stringify({ saved: version }));
    } else if (command === "publish" && args.length === 1) {
      const { version } = await store.publish();
      console.log(JSON.stringify({ published: version }));
    } else {
      throw new Error(
        "Usage: life design list | show <name> | save <file> | publish"
      );
    }
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
}
