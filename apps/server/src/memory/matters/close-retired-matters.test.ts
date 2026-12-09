import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RawRef } from "../../records/matter-event";
import { NO_DELETIONS } from "../deletions";
import { closeRetiredMatters } from "./close-retired-matters";
import { appendMatterEvent, projectMatterLog } from "./matter-events";
import type { MatterRecords } from "./matter-steps";
import { readMattersNow } from "./matter-store";
import { matterBookOf } from "./matters";

// matter-log-closes-when-steps-retire: a matter whose every step ended at read (here his to-do item, ticked) closes in
// the matter log too, so the log and the book agree; a second run writes nothing. Made-up people and chats.

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const ID = "matter_00000000c105";
const KEY = "todo:test-call-ana";
const ASKED: RawRef = {
  at: "2026-12-01T08:00:00.000Z",
  channel: "whatsapp",
  quote: "Call me about the deposit",
  ref: "msg:whatsapp|c1",
};

const recordsOf = (completed: boolean): MatterRecords => ({
  directions: [],
  episodeOf: new Map(),
  icons: [],
  important: [],
  isMailer: () => false,
  ledger: [],
  observations: [],
  projects: [],
  refOf: (r) => r,
  retired: new Map(),
  todoItems: [
    {
      at: "2026-12-01T09:00:00.000Z",
      closedAt: completed ? "2026-12-02T10:00:00.000Z" : undefined,
      fields: { completed, title: "Call Ana" },
      key: KEY,
    },
  ],
});

test("matter-log-closes-when-steps-retire: a ticked to-do item closes the log's matter once", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-close-retired-"));
  dirs.push(dir);
  const log = join(dir, "matter-log.jsonl");
  const write = (e: Record<string, unknown>) =>
    expect(
      appendMatterEvent(
        { by: "code", matterId: ID, ...e } as Parameters<
          typeof appendMatterEvent
        >[0],
        { file: log }
      ).refused
    ).toBeUndefined();
  write({
    at: "2026-12-01T09:00:00.000Z",
    goal: "Call Ana about the deposit",
    kind: "opened",
    origin: "inferred",
    people: ["person:test-ana"],
    primary: ASKED,
    projects: [],
  });
  write({
    at: "2026-12-01T09:01:00.000Z",
    kind: "step",
    owes: "owner",
    refs: [{ at: "2026-12-01T09:00:00.000Z", ref: KEY }],
    stepKind: "todo_item",
    text: "Call Ana",
  });
  write({
    at: "2026-12-01T09:02:00.000Z",
    kind: "watch",
    watch: {
      expects: "Ana's reply",
      triggers: [{ person: "person:test-ana" }],
    },
  });
  const run = (completed: boolean) =>
    closeRetiredMatters(
      matterBookOf(
        readMattersNow(NO_DELETIONS, undefined, log),
        recordsOf(completed),
        "2026-12-03"
      ),
      { observations: [] },
      { at: "2026-12-03T05:00:00.000Z", d: NO_DELETIONS, file: log }
    );
  const lines = () => readFileSync(log, "utf8").trim().split("\n").length;

  expect(run(false)).toEqual([]);
  expect(run(true)).toEqual([ID]);
  const [m] = projectMatterLog(NO_DELETIONS, undefined, log).matters;
  expect(m?.lifecycle).toBe("closed");
  expect(m?.closed).toMatchObject({ ending: "done", proof: "code" });
  expect(m?.watch).toBeUndefined();
  const [v] = matterBookOf(
    readMattersNow(NO_DELETIONS, undefined, log),
    recordsOf(true),
    "2026-12-03"
  );
  expect(v?.open).toBe(false);

  const before = lines();
  expect(run(true)).toEqual([]);
  expect(lines()).toBe(before);
});

// Regression case close-after-reopen-reads-like-log: the night's close passed his reopen on the instant its own step
// ending claimed, so it wrote a close every read of the log refused.
test("close-after-reopen-reads-like-log: after his reopen, a close resting on a record of unknown instant is not written", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-close-retired-"));
  dirs.push(dir);
  const log = join(dir, "matter-log.jsonl");
  const PROMISE = "obs_00000000c201";
  const NEWER = "obs_00000000c202";
  const write = (e: Record<string, unknown>) =>
    expect(
      appendMatterEvent(
        { by: "code", matterId: ID, ...e } as Parameters<
          typeof appendMatterEvent
        >[0],
        { file: log }
      ).refused
    ).toBeUndefined();
  write({
    at: "2026-12-01T09:00:00.000Z",
    goal: "Call Ana about the deposit",
    kind: "opened",
    origin: "inferred",
    people: ["person:test-ana"],
    primary: ASKED,
    projects: [],
  });
  write({
    at: "2026-12-01T09:01:00.000Z",
    kind: "step",
    owes: "owner",
    refs: [
      { at: ASKED.at, ref: PROMISE },
      { at: ASKED.at, ref: ASKED.ref },
    ],
    stepKind: "promise",
    text: "Call Ana",
  });
  write({
    at: "2026-12-01T10:00:00.000Z",
    by: "owner",
    ending: "done",
    kind: "closed",
    refs: [],
  });
  write({
    at: "2026-12-01T11:00:00.000Z",
    by: "owner",
    kind: "reopened",
    refs: [],
  });
  const records: MatterRecords = {
    ...recordsOf(false),
    observations: [
      {
        area: null,
        at: ASKED.at,
        date: "2026-12-01",
        id: PROMISE,
        importance: 3,
        quote: "I'll call you about the deposit",
        speaker: "person:test-owner",
        subjects: ["person:test-ana"],
        text: "Call Ana about the deposit",
        type: "promise",
        unit: "unit_00000000c201",
        when: null,
      },
    ],
    retired: new Map([
      [
        PROMISE,
        { at: "2026-12-02T10:00:00.000Z", replacedBy: NEWER, why: "done" },
      ],
    ]),
    todoItems: [],
  };
  const lines = readFileSync(log, "utf8");
  expect(
    closeRetiredMatters(
      matterBookOf(
        readMattersNow(NO_DELETIONS, undefined, log),
        records,
        "2026-12-03"
      ),
      { observations: [{ id: NEWER, unit: "msg:whatsapp|c2" }] },
      { at: "2026-12-03T05:00:00.000Z", d: NO_DELETIONS, file: log }
    )
  ).toEqual([]);
  expect(readFileSync(log, "utf8")).toBe(lines);
  expect(
    projectMatterLog(NO_DELETIONS, undefined, log).matters[0]?.lifecycle
  ).toBe("open");
});
