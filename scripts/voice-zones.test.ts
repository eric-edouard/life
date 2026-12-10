import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";

// The voice server's src root holds only wiring and shared plumbing; every stage lives in its folder.
const ROOT = [
  "app.ts",
  "change-log.ts",
  "config.ts",
  "embedded.d.ts",
  "events.ts",
  "index.ts",
  "process-state.ts",
  "services.ts",
  "single-flight.ts",
  "switches.ts",
  "testing.ts",
  "worker-urls.ts",
];

const strayRootFiles = (names: string[]) =>
  names.filter(
    (n) => n.endsWith(".ts") && !n.endsWith(".test.ts") && !ROOT.includes(n)
  );

test("the voice server's src root holds only its allowed files", () => {
  const names = readdirSync("apps/voice/apps/server/src");
  expect(strayRootFiles(names)).toEqual([]);
  expect(names.filter((n) => ROOT.includes(n)).sort()).toEqual(ROOT);
});

test("a stage file left at the root is a stray", () => {
  expect(strayRootFiles([...ROOT, "cutter.ts", "cutter.test.ts"])).toEqual([
    "cutter.ts",
  ]);
});

// A route validates, calls one function of its stage module and maps the result: no SQL of its own.
const routeSqlOf = (source: string) =>
  source.match(
    /from "drizzle-orm[^"]*"|\b(?:db|tx)\s*\.\s*(?:transaction|select|insert|update|delete|run|all|get|query)\b/g
  ) ?? [];

const ROUTES = "apps/voice/apps/server/src/routes";

test("voice-zones-routes-thin: no route file holds SQL", () => {
  const offending = readdirSync(ROUTES)
    .filter((n) => n.endsWith(".ts") && !n.endsWith(".test.ts"))
    .flatMap((n) =>
      routeSqlOf(readFileSync(`${ROUTES}/${n}`, "utf8")).map(
        (m) => `${n}: ${m}`
      )
    );
  expect(offending).toEqual([]);
});

test("voice-zones-routes-thin: a route with a query or a transaction is caught", () => {
  expect(
    routeSqlOf(
      'import { eq } from "drizzle-orm";\nconst x = db.select().from(t);\ndb.transaction((tx) => tx.insert(t));'
    )
  ).toEqual(['from "drizzle-orm"', "db.select", "db.transaction", "tx.insert"]);
});
