import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { SyntaxNode } from "../../../../../scripts/gates/gate-source.test";
import { nodesOf } from "../../../../../scripts/gates/gate-source.test";
import type { StoreShape } from "../../core/sqlite";
import {
  openNativeStore,
  readOnlyNativeKept,
  StoreShapeError,
  withReadOnlyDb,
} from "../../core/sqlite";
import { newestAppleHealth } from "../health/apple-health";
import { gmailCopier } from "../mail/gmail-copy";
import {
  bridgeDbFile,
  withBridgeDb,
  withHomeserver,
} from "../matrix/matrix-homeserver";
import { newestPhoto } from "../photos/photos";

// Every outside store Life reads is opened against the shape its SQL names (`StoreShape`): a store that drifted raises
// `StoreShapeError` naming it, which status shows as that source unreadable while the others go on. One row per exported
// `*_SHAPE` constant of `sources/`: a made-up fixture of exactly that shape, and the open that checks it.

const BRIDGE = "fixture";
interface Opening {
  file: (root: string) => string;
  open: (root: string, shape: StoreShape) => void;
  store: string;
}
const at = (root: string) => join(root, "store.db");
const OPENINGS: Record<string, Opening> = {
  bridge: {
    file: (root) => bridgeDbFile(BRIDGE, root),
    open: (root, shape) => {
      withBridgeDb(BRIDGE, () => 0, shape, root);
    },
    store: `bridge:${BRIDGE}`,
  },
  homeserver: {
    file: at,
    open: (root, shape) => {
      withHomeserver(at(root), () => 0, shape);
    },
    store: "synapse",
  },
  kept: {
    file: at,
    open: (root, shape) => {
      readOnlyNativeKept(at(root), "kept", shape);
    },
    store: "kept",
  },
  native: {
    file: at,
    open: (root, shape) => {
      openNativeStore(at(root), "native", shape).close();
    },
    store: "native",
  },
  readonly: {
    file: at,
    open: (root, shape) => {
      withReadOnlyDb(at(root), () => 0, 0, undefined, {
        shape,
        store: "readonly",
      });
    },
    store: "readonly",
  },
};
/** How each shape is opened; every other one is a native open (`openNativeStore`). */
const OPENED_BY: Record<string, string> = {
  ...Object.fromEntries(
    [
      "BRIDGE_EDIT_COUNT_SHAPE",
      "BRIDGE_GHOST_PICTURE_SHAPE",
      "BRIDGE_LOGIN_SHAPE",
      "BRIDGE_MESSAGE_SHAPE",
      "BRIDGE_PORTAL_FACTS_SHAPE",
      "BRIDGE_PORTAL_IGID_SHAPE",
      "BRIDGE_PORTAL_PICTURE_SHAPE",
      "BRIDGE_REACTION_SHAPE",
      "BRIDGE_ROOM_NAMES_SHAPE",
      "WHATSAPP_BRIDGE_MESSAGE_SHAPE",
      "WHATSAPP_LID_MAP_SHAPE",
      "WHATSAPP_MESSAGE_EVENT_SHAPE",
      "WHATSAPP_PORTAL_ROOM_SHAPE",
      "WHATSAPP_PORTAL_SHAPE",
    ].map((name) => [name, "bridge"])
  ),
  ...Object.fromEntries(
    [
      "SYNAPSE_EVENT_AT_SHAPE",
      "SYNAPSE_BRIDGE_ANSWER_SHAPE",
      "SYNAPSE_EVENT_ORDER_SHAPE",
      "SYNAPSE_INVITE_SHAPE",
      "SYNAPSE_MEMBER_NAME_SHAPE",
      "SYNAPSE_OWN_REACTION_SHAPE",
      "SYNAPSE_PORTAL_ROOM_SHAPE",
      "SYNAPSE_READ_THROUGH_SHAPE",
      "SYNAPSE_ROOMS_SHAPE",
      "SYNAPSE_ROOM_FEATURES_SHAPE",
      "SYNAPSE_ROOM_MEMBERS_SHAPE",
      "SYNAPSE_ROOM_MESSAGES_SHAPE",
      "SYNAPSE_ROOM_PEOPLE_SHAPE",
      "SYNAPSE_ROOM_TAKES_SHAPE",
      "SYNAPSE_WHATSAPP_RECEIPTS_SHAPE",
    ].map((name) => [name, "homeserver"])
  ),
  CONTACTS_RECORDS_SHAPE: "kept",
  WHATSAPP_CONTACTS_SHAPE: "kept",
  WHATSAPP_REACTIONS_SHAPE: "readonly",
  WHATSAPP_STORE_SHAPE: "readonly",
};
const SOURCES_DIR = dirname(dirname(new URL(import.meta.url).pathname));
const SOURCE_FILES = readdirSync(SOURCES_DIR, { recursive: true })
  .map(String)
  .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
const DECLARES_SHAPE = /^export const \w+_SHAPE\b/m;
const isStoreShape = (v: unknown): v is StoreShape =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  Object.values(v).every(
    (cols) => Array.isArray(cols) && cols.every((c) => typeof c === "string")
  );

const loadedModules: Record<string, unknown>[] = await Promise.all(
  SOURCE_FILES.filter((f) =>
    DECLARES_SHAPE.test(readFileSync(join(SOURCES_DIR, f), "utf8"))
  ).map(async (f): Promise<Record<string, unknown>> => {
    const mod: unknown = await import(join(SOURCES_DIR, f));
    return typeof mod === "object" && mod !== null
      ? Object.fromEntries(Object.entries(mod))
      : {};
  })
);
const EXPORTED: Record<string, unknown> = Object.fromEntries(
  loadedModules.flatMap((m) => Object.entries(m))
);
const SHAPES: [string, StoreShape][] = Object.entries(EXPORTED).filter(
  (entry): entry is [string, StoreShape] =>
    entry[0].endsWith("_SHAPE") && isStoreShape(entry[1])
);

/** A made-up store holding exactly `shape`'s tables and columns, less `without` (a table and its column). */
function buildFixture(
  root: string,
  opening: Opening,
  shape: StoreShape,
  without?: [string, string]
) {
  const file = opening.file(root);
  mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file);
  for (const [table, columns] of Object.entries(shape)) {
    const kept = columns.filter(
      (c) => !(without && without[0] === table && without[1] === c)
    );
    db.run(
      `create table "${table}" (${[...kept, "unused"].map((c) => `"${c}"`).join(", ")})`
    );
  }
  db.close();
}

const NAMED_CALLS = new Set([
  "openNativeStore",
  "readOnlyNativeKept",
  "withBridgeDb",
  "withHomeserver",
]);
const isNamedShapeIdentifier = (node: SyntaxNode) =>
  node.type === "Identifier" && String(node.name).endsWith("_SHAPE");

const isSyntaxNode = (v: unknown): v is SyntaxNode =>
  typeof v === "object" &&
  v !== null &&
  "type" in v &&
  typeof v.type === "string";

/** The calls in `nodes` that open an outside store without a shape named in the table (`isWrapper`: the one file that forwards its caller's `shape`). */
function unshapedCallsOf(nodes: SyntaxNode[], isWrapper = false) {
  return nodes.filter((node) => {
    const callee = isSyntaxNode(node.callee) ? node.callee : undefined;
    if (
      node.type !== "CallExpression" ||
      callee?.type !== "Identifier" ||
      !NAMED_CALLS.has(String(callee.name))
    ) {
      return false;
    }
    const args = Array.isArray(node.arguments)
      ? node.arguments.filter(isSyntaxNode)
      : [];
    const arg = args[2];
    if (isWrapper && arg?.type === "Identifier" && arg.name === "shape") {
      return false;
    }
    const named = arg
      ? [arg, ...nodesIn(arg)].filter(isNamedShapeIdentifier)
      : [];
    return (
      named.length === 0 ||
      named.some((n) => !SHAPES.some(([name]) => name === n.name))
    );
  });
}
const nodesIn = (node: SyntaxNode): SyntaxNode[] =>
  Object.values(node).flatMap((v: unknown) =>
    (Array.isArray(v) ? v : [v]).flatMap((c: unknown) =>
      isSyntaxNode(c) ? [c, ...nodesIn(c)] : []
    )
  );

function withRoot(run: (root: string) => void) {
  const root = mkdtempSync(join(tmpdir(), "shape-drift-"));
  try {
    run(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
}

test("capture-shape-drift-marks-only-that-source-unreadable: every exported shape is in the table, and the table has no stale name", () => {
  expect(Object.keys(OPENED_BY).every((n) => n in EXPORTED)).toBe(true);
  expect(SHAPES.length).toBeGreaterThan(40);
});

for (const [name, shape] of SHAPES) {
  const opening = OPENINGS[OPENED_BY[name] ?? "native"];
  const firstEntry = Object.entries(shape)[0];
  if (opening === undefined || firstEntry === undefined) {
    throw new Error(`missing opening or table for ${name}`);
  }
  const [table, columns] = firstEntry;
  const droppedColumn = columns.at(-1);
  if (droppedColumn === undefined) {
    throw new Error(`no columns in ${name}.${table}`);
  }
  test(`capture-shape-drift-marks-only-that-source-unreadable: ${name} opens whole and raises StoreShapeError naming ${opening.store} when a column is gone`, () => {
    withRoot((root) => {
      buildFixture(root, opening, shape);
      expect(() => opening.open(root, shape)).not.toThrow();
    });
    withRoot((root) => {
      buildFixture(root, opening, shape, [table, droppedColumn]);
      let caught: unknown;
      try {
        opening.open(root, shape);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(StoreShapeError);
      expect(caught instanceof StoreShapeError ? caught.store : undefined).toBe(
        opening.store
      );
    });
  });
}

test("capture-shape-drift-marks-only-that-source-unreadable: Photos drifted throws while Apple Health beside it still answers", () => {
  // ponytail: descriptors read fixed paths, so the isolation is proved on the readers each descriptor's `newest` calls.
  withRoot((root) => {
    const library = join(root, "library");
    mkdirSync(library);
    const db = new Database(join(library, "Photos.sqlite"));
    db.run("create table other (id integer)");
    db.close();
    expect(() => newestPhoto(library)).toThrow(StoreShapeError);
    expect(newestAppleHealth(join(root, "none"))).toEqual({ at: null });
  });
});

test("capture-native-shape-required: every store open in sources/ names a shape of the table", () => {
  expect(
    unshapedCallsOf(nodesOf('withHomeserver(synapse, (hs) => hs.query("x"));'))
      .length
  ).toBe(1);
  expect(
    unshapedCallsOf(nodesOf('openNativeStore(path, "x", { t: ["c"] });')).length
  ).toBe(1);
  expect(
    unshapedCallsOf(nodesOf('openNativeStore(path, "x", UNKNOWN_SHAPE);'))
      .length
  ).toBe(1);
  expect(
    unshapedCallsOf(nodesOf('openNativeStore(path, "x", IMESSAGE_AT_SHAPE);'))
      .length
  ).toBe(0);
  const files = SOURCE_FILES;
  const unshaped = files.flatMap((file) =>
    unshapedCallsOf(
      nodesOf(readFileSync(join(SOURCES_DIR, file), "utf8"), file),
      file === "matrix/matrix-homeserver.ts"
    ).map(() => file)
  );
  expect(unshaped).toEqual([]);
  const declared = files.flatMap((file) => [
    ...readFileSync(join(SOURCES_DIR, file), "utf8").matchAll(
      /^export const (\w+_SHAPE)\b/gm
    ),
  ]);
  expect(
    declared.map((m) => m[1] ?? "").sort((a, b) => a.localeCompare(b))
  ).toEqual(SHAPES.map(([name]) => name).sort((a, b) => a.localeCompare(b)));
});

test("capture-shape-drift-gmail-payload: Gmail copier validates gog JSON payloads via Zod", async () => {
  const archive = mkdtempSync(join(tmpdir(), "gmail-drift-"));
  try {
    const copy = gmailCopier({
      accounts: () => ["me@example.com"],
      archive,
      run: () =>
        Promise.resolve({
          code: 0,
          killed: null,
          stderr: "",
          stdout: JSON.stringify({ messages: [{ id: 12_345 }] }),
        }),
    });
    await expect(copy()).rejects.toThrow();
  } finally {
    rmSync(archive, { force: true, recursive: true });
  }
});
