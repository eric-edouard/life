import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeWhole } from "../core/files";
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
  componentsProblem,
} from "../records/design-catalog";

// Where the look lives, as data (`docs/glossary.md`, "design catalog"):
//
// | copy      | file                                        | writer                                  |
// | draft     | `<state>/design/draft.json`                 | `life design save <file>`               |
// | live      | `<state>/design/catalog.json`               | `life design publish`                   |
// | history   | `<state>/design/publications.jsonl`, one whole revision a line | the same publish |
// | basics    | `<state>/design-history.jsonl`, one whole change a line         | `change_design` (desk)  |
//
// The history is the only saved copy of either: each logical append is written whole, so a read or a backup sees a
// complete revision, and a backup carries the publication history (it copies Life's state, `host/export.ts`).
// The basics stayed where they were when the catalog grew components (`live-basics`), so no stored value moves.

const HISTORY = "design-history.jsonl";
const DESIGN = "design";

/** One whole component catalog as a file: the building-block version it needs, and its entries. */
interface Stored {
  blocks: number;
  components: Components;
}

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
  const livePath = join(dir, "catalog.json");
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

  /** A stored catalog, or the bundled one when it is missing or this build cannot draw it. */
  function storedAt(path: string): Components {
    try {
      const stored: Stored = JSON.parse(readFileSync(path, "utf8"));
      return stored.blocks <= BLOCKS_VERSION &&
        !componentsProblem(stored.components)
        ? stored.components
        : bundledCatalog.components;
    } catch {
      return bundledCatalog.components;
    }
  }

  function write(path: string, components: Components) {
    mkdirSync(dirname(path), { recursive: true });
    const stored: Stored = { blocks: BLOCKS_VERSION, components };
    writeWhole(path, `${JSON.stringify(stored, null, 2)}\n`);
  }

  const read = (): DesignCatalogRead => {
    const revisions = history();
    const { basics } = replay(revisions);
    const components = storedAt(livePath);
    const draft = storedAt(draftPath);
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
        const components = storedAt(draftPath);
        write(livePath, components);
        mkdirSync(dir, { recursive: true });
        const line = `${JSON.stringify({ blocks: BLOCKS_VERSION, components })}\n`;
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
    async save(components: Components) {
      const problem = componentsProblem(components);
      if (problem) {
        throw new Error(problem);
      }
      return await oneAtATimeAcross(lock)(() => {
        write(draftPath, components);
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
      const body: Partial<Stored> = JSON.parse(readFileSync(name, "utf8"));
      const { version } = await store.save(
        body.components ?? (body as Components)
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
