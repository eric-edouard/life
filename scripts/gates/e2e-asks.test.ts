import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

// The phone E2E's hand-made reads (`apps/voice/fixtures/e2e/`): every ask carries `isOpen`, agreeing with its `state`
// as the server works it out (`itemStateOf`, `apps/server/src/host/cards/life-thread.ts`: open is `needs_you` or `later`).
const FIXTURES = join(import.meta.dir, "../../apps/voice/fixtures");
const E2E = join(FIXTURES, "e2e");
const SCENARIOS = join(
  import.meta.dir,
  "../../apps/voice/apps/ios/LifeE2E/scenarios"
);

interface Ask {
  isOpen?: unknown;
  kind?: string;
  ref?: string;
  state?: string;
}

test("every ask of the E2E reads says whether it is open, as its state says", () => {
  const wrong: string[] = [];
  for (const file of new Glob("**/*.json").scanSync(E2E)) {
    JSON.parse(readFileSync(join(E2E, file), "utf8"), (_, a: Ask | null) => {
      const isOpen = a?.state === "needs_you" || a?.state === "later";
      if (a?.kind === "ask" && a.state && a.isOpen !== isOpen) {
        wrong.push(`${file} ${a.ref}: ${a.state}, isOpen ${a.isOpen}`);
      }
      return a;
    });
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
  items?: (Ask & { id?: unknown })[];
  kind?: string;
  opening?: { asks?: Ask[] };
  without?: string[];
}

/** A read as the fake Life serves it (`E2ELife.fixture`): one naming a `base` is a delta over it, its items replacing
 * the base's of the same id (or ref) and its `without` ids leaving the base's out. */
const readFixture = (path: string): Read => {
  const read: Read = JSON.parse(readFileSync(join(FIXTURES, path), "utf8"));
  if (!read.base) {
    return read;
  }
  const under: Read = JSON.parse(
    readFileSync(join(FIXTURES, read.base), "utf8")
  );
  const idOf = (item: { id?: unknown; ref?: string }) =>
    String(item.id ?? item.ref ?? "");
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

/** The asks a step's thread read holds, by ref: its items' and its opening's (as the phone's `ThreadRead.asks`). */
const threadAsksOf = (thread: string | undefined) => {
  const read = thread ? readFixture(thread) : {};
  return new Set(
    [...(read.items ?? []), ...(read.opening?.asks ?? [])]
      .filter((i) => i.kind === "ask")
      .map((i) => i.ref)
  );
};

/** The asks a person's, organization's or matter's read names (none for any other read). */
const pageAsksOf = (path: string, tool: string) => {
  const read = readFixture(path);
  return read.kind === "person" ||
    read.kind === "organization" ||
    tool === "read_matter"
    ? (read.decisions ?? []).map((d) => d.ref)
    : [];
};

// A person's or a matter's page lists his open asks on it by ref (`PersonRead.asks`, a matter's `decisions`) and draws
// each from the thread's read (`LifeStore.asks.ask`): a scenario that opens one reads its asks in its own thread
// (#2392's P1).
test("e2e-matter-asks-in-thread (#2694): every ask a scenario's person or matter read names is in that step's thread read", () => {
  const missing: string[] = [];
  for (const file of new Glob("*.json").scanSync(SCENARIOS)) {
    const scenario: { steps?: { reads?: Record<string, string> }[] } =
      JSON.parse(readFileSync(join(SCENARIOS, file), "utf8"));
    for (const { reads = {} } of scenario.steps ?? []) {
      const inThread = threadAsksOf(reads.read_thread);
      missing.push(
        ...Object.entries(reads).flatMap(([tool, path]) =>
          pageAsksOf(path, tool)
            .filter((ref) => !inThread.has(ref))
            .map(
              (ref) =>
                `${file}: ${path} names ${ref}, not in ${reads.read_thread}`
            )
        )
      );
    }
  }
  expect(missing).toEqual([]);
});
