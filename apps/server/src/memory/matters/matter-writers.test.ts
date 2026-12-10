import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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
  "desk/assignments/assignment-writes.ts": 1,
  "desk/door/open-matter.ts": 1,
  "host/matters/matter-waits.ts": 1,
  "memory/decisions/answer-decision.ts": 1,
  "memory/matters/close-junked-matters.ts": 1,
  "memory/matters/matter-arrival.ts": 1,
  "memory/matters/matter-controls.ts": 1,
  "memory/matters/matter-sweep.ts": 1,
  "memory/matters/matter-writer.ts": 3,
};
const CALL = /appendMatterEvents?\(/g;
const RAW_APPEND = /appendJsonl\(\s*(?:file|MATTER_LOG)[^)]*MatterEvent/;

const callsOf = (): Record<string, number> => {
  const found: Record<string, number> = {};
  for (const path of new Glob("**/*.ts").scanSync(SERVER)) {
    if (path.endsWith(".test.ts")) {
      continue;
    }
    const n = readFileSync(join(SERVER, path), "utf8").match(CALL)?.length ?? 0;
    if (n > 0) {
      found[path] = n;
    }
  }
  return found;
};

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});
const AT = "2026-12-01T09:00:00Z";
const RAW = "msg:whatsapp|w1";
const LATER = { at: "2026-12-03T09:00:00Z", ref: "msg:whatsapp|w2" };
const ID = "matter_0000000000c1";

/** A log holding one matter he opened on `RAW`, closed by him when `isClosed`. */
const logWith = (isClosed: boolean): string => {
  const dir = mkdtempSync(join(tmpdir(), "life-matter-writers-"));
  dirs.push(dir);
  const file = join(dir, "matter-log.jsonl");
  const write = (d: object): void => {
    appendMatterEvent(
      { at: AT, by: "owner", matterId: ID, ...d } as MatterEventDraft,
      { d: NO_DELETIONS, file }
    );
  };
  write({
    goal: "Get the deposit back",
    kind: "opened",
    origin: "ask",
    primary: { at: AT, ref: RAW },
  });
  if (isClosed) {
    write({ ending: "done", kind: "closed", refs: [] });
  }
  return file;
};
const refusedOn = (file: string, draft: object): unknown =>
  appendMatterEvent(
    { at: AT, by: "code", matterId: ID, ...draft } as MatterEventDraft,
    {
      d: NO_DELETIONS,
      file,
      instantOf: () => undefined,
    }
  );

describe("matter writers", () => {
  it("matter-writers-inventory: only the listed callers write the matter log, all through appendMatterEvents", () => {
    expect(callsOf()).toStrictEqual(WRITERS);
    const raw = Object.keys(callsOf()).filter(
      (p) =>
        p !== "memory/matters/matter-writer.ts" &&
        RAW_APPEND.test(readFileSync(join(SERVER, p), "utf8"))
    );
    expect(raw).toStrictEqual([]);
  });

  it("matter-writers-inventory fixture: a new caller fails the inventory", () => {
    expect({ ...WRITERS, "host/new-writer.ts": 1 }).not.toStrictEqual(
      callsOf()
    );
  });

  it("matter-writers-lifecycle: a step or watch on a closed matter, a close on its raising line only, a pin, and Life over his hold are refused", () => {
    const closed = logWith(true);
    const step = {
      kind: "step",
      owes: "owner",
      refs: [LATER],
      stepKind: "to_do",
      text: "Send the photos",
    };
    expect(refusedOn(closed, step)).toStrictEqual({ refused: "not_accepted" });
    const watch = {
      kind: "watch",
      watch: {
        ends: false,
        expects: "The transfer",
        triggers: [{ person: "person:landlord-one" }],
      },
    };
    expect(refusedOn(closed, watch)).toStrictEqual({ refused: "not_accepted" });
    const open = logWith(false);
    // The same drafts on an open matter are written: the refusals above are the lifecycle's.
    expect(refusedOn(open, watch)).toHaveProperty("isWritten", true);
    expect(refusedOn(open, step)).toHaveProperty("isWritten", true);
    expect(
      refusedOn(open, { kind: "closing", refs: [{ at: AT, ref: RAW }] })
    ).toStrictEqual({ refused: "not_accepted" });
    expect(() =>
      MatterEvent.parse({
        at: AT,
        by: "owner",
        id: "mev_000000000001",
        kind: "pin",
        matterId: ID,
      })
    ).toThrow();
    appendMatterEvent(
      {
        action: "take",
        at: AT,
        by: "owner",
        kind: "control",
        matterId: ID,
      } as MatterEventDraft,
      { d: NO_DELETIONS, file: open }
    );
    expect(
      refusedOn(open, { action: "hand_back", kind: "control" })
    ).toStrictEqual({ refused: "not_accepted" });
  });
});
