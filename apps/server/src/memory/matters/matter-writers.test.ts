import { describe, expect, it } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Glob } from "bun";

import { MatterEvent } from "../../records/matter-event";
import { NO_DELETIONS } from "../corrections/deletions";
import type { MatterEventDraft } from "./matter-writer";
import { appendMatterEvent } from "./matter-writer";

// Every write to the matter log: the exact callers of the one writer, and the lifecycle each of them can't break.
const SERVER = join(import.meta.dir, "../..");
const WRITERS: Record<string, number> = {
  "agent-service/assignments/assignment-wake-writes.ts": 1,
  "agent-service/assignments/assignment-writes.ts": 3,
  "agent-service/registered-agent-tools/create-matter.ts": 2,
  "host/matters/matter-waits.ts": 2,
  "memory/matters/close-junked-matters.ts": 1,
  "memory/observer/matter-arrival.ts": 1,
  "memory/matters/matter-controls.ts": 1,
  "memory/observer/matter-sweep.ts": 1,
  "memory/observer/owner-step-look-parts.ts": 1,
  "memory/matters/matter-writer.ts": 2,
};
const CALL = /appendMatterEvents?\(/gu;
const RAW_APPEND = /appendJsonl\(\s*(?:file|MATTER_LOG)[^)]*MatterEvent/u;
const textOf = (path: string): Promise<string> =>
  Bun.file(join(SERVER, path)).text();

const callsOf = async (): Promise<Record<string, number>> => {
  const found: Record<string, number> = {};
  const sources = new Glob("**/*.ts");
  for await (const path of sources.scan(SERVER)) {
    const n = path.endsWith(".test.ts")
      ? 0
      : ((await textOf(path)).match(CALL)?.length ?? 0);
    if (n > 0) {
      found[path] = n;
    }
  }
  return found;
};

const AT = "2026-12-01T09:00:00Z";
const RAW = "msg:whatsapp|w1";
const LATER = { at: "2026-12-03T09:00:00Z", ref: "msg:whatsapp|w2" };
const ID = "matter_0000000000c1";
const STEP = {
  kind: "step",
  owes: "owner",
  refs: [LATER],
  stepKind: "to_do",
  text: "Send the photos",
};
const WATCH = {
  kind: "watch",
  watch: {
    ends: false,
    expects: "The transfer",
    triggers: [{ person: "person:landlord-one" }],
  },
};

/** A draft on `ID`, by Life unless `d` says otherwise, validated as the log's own events are. */
const draftOf = (d: object): MatterEventDraft =>
  MatterEvent.parse({
    at: AT,
    by: "code",
    id: "mev_000000000000",
    matterId: ID,
    ...d,
  });

/** A log holding one matter he opened on `RAW`, closed by him when `isClosed`. */
const logWith = (isClosed: boolean): string => {
  const file = join(
    tmpdir(),
    `life-matter-writers-${crypto.randomUUID()}`,
    "matter-log.jsonl"
  );
  const opened = {
    by: "owner",
    goal: "Get the deposit back",
    kind: "opened",
    origin: "ask",
    primary: { at: AT, ref: RAW },
  };
  const closed = { by: "owner", ending: "done", kind: "closed", refs: [] };
  for (const d of isClosed ? [opened, closed] : [opened]) {
    appendMatterEvent(draftOf(d), { d: NO_DELETIONS, file });
  }
  return file;
};
const refusedOn = (file: string, draft: object): unknown =>
  appendMatterEvent(draftOf(draft), {
    d: NO_DELETIONS,
    file,
    instantOf: () => undefined,
  });

describe("matter writers", () => {
  it("matter-writers-inventory: only the listed callers write the matter log, all through appendMatterEvents", async () => {
    const calls = await callsOf();
    expect(calls).toStrictEqual(WRITERS);
    const others = Object.keys(calls).filter(
      (p) => p !== "memory/matters/matter-writer.ts"
    );
    const texts = await Promise.all(others.map(textOf));
    expect(
      others.filter((_, i) => RAW_APPEND.test(texts[i] ?? ""))
    ).toStrictEqual([]);
  });

  it("matter-writers-inventory fixture: a new caller fails the inventory", async () => {
    expect({ ...WRITERS, "host/new-writer.ts": 1 }).not.toStrictEqual(
      await callsOf()
    );
  });

  it("matter-writers-lifecycle: a step or watch on a closed matter is refused, and written on an open one", () => {
    const closed = logWith(true);
    expect(refusedOn(closed, STEP)).toStrictEqual({ refused: "not_accepted" });
    expect(refusedOn(closed, WATCH)).toStrictEqual({ refused: "not_accepted" });
    const open = logWith(false);
    expect(refusedOn(open, WATCH)).toHaveProperty("isWritten", true);
    expect(refusedOn(open, STEP)).toHaveProperty("isWritten", true);
  });

  it("matter-writers-lifecycle: a close on its raising line only, a pin, and Life over his hold are refused", () => {
    const open = logWith(false);
    expect(
      refusedOn(open, { kind: "closing", refs: [{ at: AT, ref: RAW }] })
    ).toStrictEqual({ refused: "not_accepted" });
    expect(() => draftOf({ by: "owner", kind: "pin" })).toThrow();
    appendMatterEvent(
      draftOf({ action: "take", by: "owner", kind: "control" }),
      {
        d: NO_DELETIONS,
        file: open,
      }
    );
    expect(
      refusedOn(open, { action: "hand_back", kind: "control" })
    ).toStrictEqual({ refused: "not_accepted" });
  });
});
