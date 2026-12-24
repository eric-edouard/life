import { Database } from "bun:sqlite";
import { afterEach, expect, test as it } from "bun:test";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { rebuildDerived } from "@life/server/src/host/commands/rebuild-derived";
import { PROCESSING_STEPS } from "@life/server/src/host/night/processing-steps";
import { DERIVED_STORES } from "@life/server/src/memory/derived-stores";
import { reindex } from "@life/server/src/memory/search/index-writer";
import { CORRECTIONS, INDEX } from "@life/server/src/memory/store/memory-paths";
import {
  codeNameOf,
  nodeOf,
  parseCode,
  readGateCode,
} from "@life/server/src/test-data/architecture-gate";
import {
  appendHistory,
  appendUnits,
  clearIndexHistory,
  unitOf,
} from "@life/server/src/test-data/index-history";

import { hostStores, withStoreTable } from "../gen/data-architecture";

// G8 (`memory.pipeline.derived-rebuildable`): every derived store is listed once (`DERIVED_STORES`), named in
// `.claude/rules/derived.md`, rebuilt by a step that exists, and a rebuild compares equal to the incremental build.

/** What memory's state folder (`OUT`) holds that is not derived: kept, never rebuilt (`derived.md`, "State"). */
const STATE_IN_OUT = new Set([
  "backfill.json",
  "home-arrival.json",
  "learned-skills-state.json",
  "matter-deliveries.json",
  "runs",
]);

const OUT_JOIN = /join\(OUT, "([^"]+)"/g;

/** The names `code` joins under `OUT` that are neither listed derived stores nor state. */
const unlistedOf = (code: string, listed: ReadonlySet<string>) =>
  [...code.matchAll(OUT_JOIN)].flatMap(([, name = ""]) =>
    listed.has(name) || STATE_IN_OUT.has(name) ? [] : [name]
  );

const LISTED = new Set(
  DERIVED_STORES.flatMap((s) => s.paths.map((p) => basename(p)))
);

it("derived-stores-listed: every path under memory's state folder is a listed store or state, and derived.md names each", () => {
  const unlisted = readGateCode(["apps/server/src"]).flatMap(
    ({ file, source }) => unlistedOf(source, LISTED).map((n) => `${file}: ${n}`)
  );
  expect(unlisted).toEqual([]);
  const rules = readFileSync(
    join(LIFE_CODE_DIR, ".claude/rules/derived.md"),
    "utf-8"
  );
  expect(
    DERIVED_STORES.map((s) => basename(s.paths[0] ?? "")).filter(
      (n) => !rules.includes(n)
    )
  ).toEqual([]);
  const steps = new Set<string>(PROCESSING_STEPS.map((s) => s.name));
  expect(
    DERIVED_STORES.flatMap((s) =>
      "step" in s.rebuild && !steps.has(s.rebuild.step) ? [s.name] : []
    )
  ).toEqual([]);
  expect(new Set(DERIVED_STORES.map((s) => s.name)).size).toBe(
    DERIVED_STORES.length
  );
  // Rejecting fixture: an unlisted store joined under OUT.
  expect(unlistedOf('export const X = join(OUT, "x.sqlite");', LISTED)).toEqual(
    ["x.sqlite"]
  );
});

/** Only direct declarations. Computed paths and aliases still need review. */
const declaredStores = (source: string) => {
  if (!source.includes(".sqlite")) {
    return [];
  }
  return parseCode(source).flatMap((node) => {
    if (node.type !== "CallExpression" || !Array.isArray(node.arguments)) {
      return [];
    }
    const name = codeNameOf(node.callee);
    const args = node.arguments;
    const direct = name === "join" && codeNameOf(args[0]) === "LIFE_STATE_DIR";
    if (!direct && name !== "stateFile" && name !== "agentServicePath") {
      return [];
    }
    const parts = args.slice(direct ? 1 : 0);
    if (!parts.every((arg) => nodeOf(arg)?.type === "StringLiteral")) {
      return [];
    }
    const file = parts.map(codeNameOf).join("/");
    const root = name === "agentServicePath" ? "state/agent-service" : "state";
    return file.endsWith(".sqlite") ? [`${root}/${file}`] : [];
  });
};

it("the host reference covers literal state databases and matches the registry", () => {
  const paths = new Set(hostStores().map((row) => row.path));
  const unknown = (source: string) =>
    declaredStores(source).filter((path) => !paths.has(path));
  const code = readGateCode(["apps/server/src"]);
  expect(
    code.flatMap(({ file, source }) =>
      unknown(source).map((path) => `${file}: ${path}`)
    )
  ).toEqual([]);
  const photos =
    code.find(({ file }) => file.endsWith("/photos-descriptions.ts"))?.source ??
    "";
  expect(declaredStores(photos)).toContain(
    "state/memory/photo-descriptions.sqlite"
  );
  expect(
    unknown(photos.replace("photo-descriptions.sqlite", "unknown.sqlite"))
  ).toContain("state/memory/unknown.sqlite");
  expect(
    unknown('stateFile("x.sqlite"); agentServicePath("x.sqlite");')
  ).toEqual(["state/x.sqlite", "state/agent-service/x.sqlite"]);

  const path = join(LIFE_CODE_DIR, "docs/data-architecture.md");
  const actual = readFileSync(path, "utf-8");
  const expected = withStoreTable(actual);
  if (process.env.LIFE_UPDATE_DATA_DOC === "1") {
    writeFileSync(path, expected);
  }
  expect(readFileSync(path, "utf-8")).toBe(expected);
});

it("the table is stable across host separators, rejects duplicates and restores a missing row", () => {
  const doc = "<!-- stores:start -->\n<!-- stores:end -->";
  const rows = hostStores();
  const expected = withStoreTable(doc, rows);
  expect(
    withStoreTable(
      doc,
      rows
        .map((row) => ({ ...row, path: row.path.replaceAll("/", "\\") }))
        .toReversed()
    )
  ).toBe(expected);
  expect(() => withStoreTable(doc, [...rows, ...rows])).toThrow(
    "Duplicate store"
  );
  const peer = ["archive/x.sqlite", "state/x.sqlite"].map((path) => ({
    path,
    kind: "State",
    rebuild: "",
  }));
  const missing = withStoreTable(doc, peer.slice(1));
  expect(withStoreTable(missing, peer)).not.toBe(missing);
  expect(withStoreTable(missing, peer)).toContain("archive/x.sqlite");
  expect(() => withStoreTable("")).toThrow("Missing host store section");
});

afterEach(clearIndexHistory);

/** FTS5's own bookkeeping beside each full-text table: its segments follow merge history, its rows do not. */
const FTS_SHADOW = /_(data|idx|docsize|config|content)$/;

/**
 * Every row of every table, in a stable order: what a rebuild must give again. Full-text tables by their rows, never
 * their segments; the store's own random id (`db_id`) aside.
 */
function rowsOf(path: string) {
  const db = new Database(path, { readonly: true });
  try {
    const tables = db
      .query<{ name: string }, []>(
        "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name"
      )
      .all()
      .map((t) => t.name);
    const fts = tables.filter((t) =>
      tables.some((s) => FTS_SHADOW.test(s) && s.startsWith(`${t}_`))
    );
    return Object.fromEntries(
      tables
        .filter(
          (t) => !fts.some((f) => t.startsWith(`${f}_`) && FTS_SHADOW.test(t))
        )
        .map((t) => [
          t,
          db
            .query(`select ${fts.includes(t) ? "rowid, " : ""}* from "${t}"`)
            .all()
            .map((r) => JSON.stringify(r))
            .filter((r) => !r.startsWith('{"name":"db_id"'))
            .sort(),
        ])
    );
  } finally {
    db.close();
  }
}

it("derived-rebuild-compares-equal: the index rebuilt from memory alone equals the one built night by night", async () => {
  // Three made-up nights: history, a new unit, a correction.
  appendHistory(12);
  await reindex();
  appendUnits([{ u: unitOf(1, "2032-03-01") }], 1);
  await reindex();
  appendFileSync(
    CORRECTIONS,
    `${JSON.stringify({
      at: "2032-03-02T10:00:00.000Z",
      kind: "wrong",
      observations: ["obs_000000000001"],
      schemaVersion: 1,
    })}\n`
  );
  await reindex();
  const incremental = rowsOf(INDEX);
  expect(await rebuildDerived("index")).toEqual([
    { name: "index", rebuiltBy: "index" },
  ]);
  expect(rowsOf(INDEX)).toEqual(incremental);
});
