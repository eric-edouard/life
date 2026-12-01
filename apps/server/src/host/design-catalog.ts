import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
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

/** The history is the only saved copy. Each logical append is published whole, so a read or backup sees a complete revision. */
export function designCatalogAt(state = LIFE_STATE_DIR) {
  const path = join(state, "design-history.jsonl");
  const history = (): DesignRevision[] =>
    existsSync(path)
      ? readFileSync(path, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => DesignRevision.parse(JSON.parse(line)))
      : [];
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
    const version = new Bun.CryptoHasher("sha256")
      .update(JSON.stringify([revisions, basics]))
      .digest("hex");
    return { catalog: { basics, version }, stack };
  }
  return {
    async change(revision: DesignChange) {
      if (revision.kind === "set") {
        checkDesignBasic(revision.name, revision.value);
      }
      return await oneAtATimeAcross(join(state, "design-history.lock"))(() => {
        const revisions = history();
        const { catalog, stack } = replay(revisions);
        if (revision.kind === "undo") {
          if (!stack.length) {
            throw new Error("No design change to undo.");
          }
          revisions.push(revision);
        } else {
          // Keep the former value even when a future build refreshes its bundled defaults.
          const previous = catalog.basics[revision.name];
          if (previous === undefined) {
            throw new Error("Unknown design basic.");
          }
          revisions.push({ ...revision, previous });
        }
        const next = replay(revisions).catalog;
        writeWhole(
          path,
          `${revisions.map((r) => JSON.stringify(r)).join("\n")}\n`
        );
        return Promise.resolve(next);
      });
    },
    read: () => replay(history()).catalog,
  };
}

export async function designCommand(args: string[]) {
  const [command, name, value] = args;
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
      if (!Object.hasOwn(designBasics, name)) {
        throw new Error(`Unknown basic: ${name}. Run design list.`);
      }
      console.log(
        JSON.stringify(
          { ...designBasics[name], value: store.read().basics[name] },
          null,
          2
        )
      );
    } else if (
      command === "set" &&
      name &&
      value !== undefined &&
      args.length === 3
    ) {
      await store.change({ kind: "set", name, value });
      console.log(`${name} = ${value}`);
    } else if (command === "undo" && args.length === 1) {
      await store.change({ kind: "undo" });
      console.log("Last design change undone.");
    } else {
      throw new Error(
        "Usage: life design list | show <name> | set <name> <value> | undo"
      );
    }
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
}
