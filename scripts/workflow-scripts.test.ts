import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Workflow scripts run outside the gate (Claude Code's Workflow tool): parse each, run it with stub hooks, and check every schema it passes.
const dir = join(import.meta.dir, "..", ".claude", "workflows");
const AsyncFunction = Object.getPrototypeOf(async () => undefined)
  .constructor as new (
  ...args: string[]
) => (...a: unknown[]) => Promise<unknown>;

interface Schema {
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
}
const missingOf = (schema: Schema, at = "$"): string[] => [
  ...(schema.required ?? [])
    .filter((key) => !schema.properties?.[key])
    .map((key) => `${at}.${key}`),
  ...Object.entries(schema.properties ?? {}).flatMap(([key, child]) =>
    missingOf(child, `${at}.${key}`)
  ),
  ...(schema.items ? missingOf(schema.items, `${at}[]`) : []),
];

const EXPORT_META = /^export const meta/m;

for (const file of readdirSync(dir).filter((name) => name.endsWith(".js"))) {
  test(`workflow-scripts-parse: ${file}`, async () => {
    const body = readFileSync(join(dir, file), "utf8").replace(
      EXPORT_META,
      "const meta"
    );
    const schemas: Schema[] = [];
    const agent = (_prompt: string, options?: { schema?: Schema }) => {
      if (options?.schema) {
        schemas.push(options.schema);
      }
      return Promise.resolve(null);
    };
    const run = new AsyncFunction(
      "args",
      "agent",
      "pipeline",
      "parallel",
      "phase",
      "log",
      body
    );
    await run(
      { root: "/repo" },
      agent,
      async (
        items: unknown[],
        ...stages: ((r: unknown, item: unknown, i: number) => unknown)[]
      ) =>
        Promise.all(
          items.map(async (item, i) =>
            stages.reduce(
              async (prev, stage) => stage(await prev, item, i),
              Promise.resolve(item as unknown)
            )
          )
        ),
      async (thunks: (() => unknown)[]) =>
        Promise.all(thunks.map((thunk) => thunk())),
      () => undefined,
      () => undefined
    );
    expect(schemas.length).toBeGreaterThan(0);
    expect(schemas.flatMap((schema) => missingOf(schema))).toEqual([]);
  });
}
