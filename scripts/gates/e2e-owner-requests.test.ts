import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { Glob } from "bun";
import { z } from "zod";

// The phone E2E's hand-made reads (`fixtures/e2e/`): every request for the owner carries `isOpen`, agreeing with its `state`
// as the server works it out (`itemStateOf`, `apps/server/src/host/life-thread/life-thread.ts`: open is `needs_you` or `later`).
const FIXTURES = join(import.meta.dir, "../../fixtures");
const E2E = join(FIXTURES, "e2e");
const SCENARIOS = join(import.meta.dir, "../../apps/ios/LifeE2E/scenarios");

interface RequestForOwner {
  isOpen?: unknown;
  kind?: string;
  ref?: string;
  state?: string;
}

test("every request for the owner of the E2E reads says whether it is open, as its state says", () => {
  const wrong: string[] = [];
  for (const file of new Glob("**/*.json").scanSync(E2E)) {
    JSON.parse(
      readFileSync(join(E2E, file), "utf8"),
      (_, a: RequestForOwner | null) => {
        const isOpen = a?.state === "needs_you" || a?.state === "later";
        if (
          a?.kind === "ask" &&
          a.state !== undefined &&
          a.state !== "" &&
          a.isOpen !== isOpen
        ) {
          wrong.push(
            `${file} ${a.ref}: ${a.state}, isOpen ${Bun.inspect(a.isOpen)}`
          );
        }
        return a;
      }
    );
  }
  expect(wrong).toEqual([]);
});

test("every fixture a scenario or an E2E read names (a read, a `then`, a `base`) is there", () => {
  const missing: string[] = [];
  for (const dir of [SCENARIOS, E2E]) {
    for (const file of new Glob("**/*.json").scanSync(dir)) {
      JSON.parse(readFileSync(join(dir, file), "utf8"), (_, v: unknown) => {
        if (
          typeof v === "string" &&
          v.endsWith(".json") &&
          !existsSync(join(FIXTURES, v))
        ) {
          missing.push(`${file}: ${v}`);
        }
        return v;
      });
    }
  }
  expect(missing).toEqual([]);
});

interface Read {
  base?: string;
  decisions?: { ref: string }[];
  items?: (RequestForOwner & { id?: unknown })[];
  kind?: string;
  without?: string[];
}

const ReadSchema = z.object({
  base: z.string().optional(),
  decisions: z.array(z.object({ ref: z.string() })).optional(),
  items: z
    .array(
      z.object({
        id: z.unknown().optional(),
        isOpen: z.unknown().optional(),
        kind: z.string().optional(),
        ref: z.string().optional(),
        state: z.string().optional(),
      })
    )
    .optional(),
  kind: z.string().optional(),
  without: z.array(z.string()).optional(),
});

const parseRead = (path: string): Read => {
  const raw: unknown = JSON.parse(readFileSync(join(FIXTURES, path), "utf8"));
  return Array.isArray(raw) ? {} : ReadSchema.parse(raw);
};

/** A read as the fake Life serves it (`E2ELife.fixture`): one naming a `base` is a delta over it, its items replacing
 * the base's of the same id (or ref) and its `without` ids leaving the base's out. */
const readFixture = (path: string): Read => {
  const read = parseRead(path);
  if (read.base === undefined || read.base === "") {
    return read;
  }
  const under = parseRead(read.base);
  const idOf = (item: { id?: unknown; ref?: string }) =>
    typeof item.id === "string" || typeof item.id === "number"
      ? String(item.id)
      : (item.ref ?? "");
  const own = read.items ?? [];
  const dropped = new Set([...(read.without ?? []), ...own.map(idOf)]);
  return {
    ...under,
    ...read,
    items: [
      ...(under.items ?? []).filter((i) => !dropped.has(idOf(i))),
      ...own,
    ],
  };
};

/** The requests a step's thread read holds, by ref. */
const threadRequestsOf = (thread: string | undefined) => {
  const read = thread !== undefined && thread !== "" ? readFixture(thread) : {};
  return new Set(
    (read.items ?? []).filter((i) => i.kind === "ask").map((i) => i.ref)
  );
};

/** The requests a person's, organization's or matter's read names (none for any other read). */
const pageRequestsOf = (path: string, tool: string) => {
  // A text read (a `fetch` of a recording) names no request.
  if (!path.endsWith(".json")) {
    return [];
  }
  const read = readFixture(path);
  return read.kind === "person" ||
    read.kind === "organization" ||
    tool === "read_matter"
    ? (read.decisions ?? []).map((d) => d.ref)
    : [];
};

// Every request on a person or matter page must also appear in the same step's thread read (#2392).
test("e2e-matter-asks-in-thread (#2694): every request for the owner a scenario's person or matter read names is in that step's thread read", () => {
  const missing: string[] = [];
  const ScenarioSchema = z.object({
    steps: z
      .array(z.object({ reads: z.record(z.string(), z.string()).optional() }))
      .optional(),
  });
  for (const file of new Glob("*.json").scanSync(SCENARIOS)) {
    const scenario = ScenarioSchema.parse(
      JSON.parse(readFileSync(join(SCENARIOS, file), "utf8"))
    );
    for (const { reads = {} } of scenario.steps ?? []) {
      const inThread = threadRequestsOf(reads.read_life_conversation);
      missing.push(
        ...Object.entries(reads).flatMap(([tool, path]) =>
          pageRequestsOf(path, tool)
            .filter((ref) => !inThread.has(ref))
            .map(
              (ref) =>
                `${file}: ${path} names ${ref}, not in ${reads.read_life_conversation}`
            )
        )
      );
    }
  }
  expect(missing).toEqual([]);
});
