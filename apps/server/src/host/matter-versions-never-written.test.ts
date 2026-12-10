import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runMatterArrival } from "../memory/matters/matter-arrival";
import { recordMatterControl } from "../memory/matters/matter-controls";
import { recordInboxDelivered } from "../memory/matters/matter-delivery";
import { appendMatterEvent } from "../memory/matters/matter-events";
import { MATTER_INDEX } from "../memory/matters/matter-index";
import { readOpenMattersIndexed } from "../memory/matters/matter-index-reads";
import type { ObserverReaders } from "../memory/matters/matter-observer-readers";
import { readMattersNow } from "../memory/matters/matter-store";
import { MATTER_LOG } from "../memory/memory-files";
import { readMatterTalk } from "./matter-talk-read";
import { openWatchesOf, recordWaitMatches } from "./matter-waits";

const dir = mkdtempSync(join(tmpdir(), "life-versions-never-"));

afterEach(() => {
  rmSync(MATTER_LOG, { force: true });
  rmSync(MATTER_INDEX, { force: true });
  rmSync(dir, { force: true, recursive: true });
});

const unavailable = async <R>(request: R) => ({
  fresh: {},
  request,
  status: "unavailable" as const,
});
const readers: ObserverReaders = {
  appointments: () => unavailable({ kind: "appointments" as const }),
  openSteps: async () => new Map(),
  payments: unavailable,
  projects: async () => [],
  search: unavailable,
  source: async () => undefined,
  unit: unavailable,
};

const contents = (file: string) =>
  existsSync(file) ? readFileSync(file, "utf8") : undefined;

// matter-versions-never-written (#2443, E2b-2): the log is matters' one live store; the versions file is history the
// migration reads, never written again.
test("matter-versions-never-written: arrival, offer mark, wait, his controls and the read write the log alone", async () => {
  const before = contents(join(dirname(MATTER_LOG), "matter-versions.jsonl"));
  const ask = "Can you send the signed contract by tomorrow?";
  const at = "2026-12-02T10:00:00.000Z";

  // The arrival's observer opens a matter.
  await runMatterArrival(
    {
      built: [
        {
          messages: [
            { at, fromMe: false, id: "m1", sender: "person:p-one", text: ask },
          ],
          text: ask,
          unit: {
            date: "2026-12-02",
            end: at,
            hash: "0000000000000000",
            id: "unit_111111111111",
            key: "chat-1",
            people: ["person:p-one"],
            refs: [],
            schemaVersion: 1,
            source: "whatsapp",
            start: at,
            stats: { chars: ask.length, fromMe: 0, items: 1 },
            title: "Chat with P One",
          },
        },
      ],
      fileEvents: [],
    },
    { nameOf: (r) => r, refOf: (r) => r, resolve: (s) => s },
    {
      appointments: false,
      filterAsk: async () => ({ review: true }),
      now: new Date("2026-12-02T10:20:00.000Z"),
      observerAsk: async () => ({
        upserts: [
          {
            areas: [],
            deadline: "2026-12-03T18:00:00.000Z",
            delivery: "offer",
            evidence: "strong",
            goal: "Send signed contract to P One",
            impact: "high",
            materialChange: "none",
            matterKey: "contract:p-one",
            nextLook: "2026-12-02T18:00:00.000Z",
            nextStep: { kind: "do", text: "Send the signed contract" },
            people: ["person:p-one"],
            projects: [],
            sources: [
              {
                at,
                channel: "whatsapp",
                quote: ask,
                sourceRef: "msg:whatsapp|m1",
              },
            ],
            steps: [{ kind: "to_do", ref: "msg:whatsapp|m1" }],
            title: "Signed contract",
            unknowns: [],
          },
        ],
      }),
      online: async () => true,
      readers,
      seenPath: join(dir, "matter-seen.json"),
    }
  );
  const [opened] = readMattersNow();
  expect(opened?.title).toBe("Signed contract");
  const id = opened?.id ?? "";

  // The inbox's offer mark, a wait (`set_wait`'s event), its `until` passing, his take and his drop.
  recordInboxDelivered(new Date("2026-12-02T10:30:00.000Z"));
  appendMatterEvent({
    at: "2026-12-02T11:00:00.000Z",
    by: "code",
    kind: "watch",
    matterId: id,
    watch: {
      ends: false,
      expects: "P One's countersigned copy",
      triggers: [{ person: "person:p-one" }],
      until: "2026-12-02T12:00:00.000Z",
    },
  });
  const { wakes } = recordWaitMatches(
    new Map(),
    openWatchesOf(readOpenMattersIndexed()),
    {},
    new Date("2026-12-02T12:30:00.000Z")
  );
  expect(wakes.map((w) => w.matter)).toEqual([id]);
  recordMatterControl(
    id,
    { kind: "take" },
    { now: new Date("2026-12-02T13:00:00.000Z") }
  );
  recordMatterControl(
    id,
    { kind: "dismiss" },
    { now: new Date("2026-12-02T14:00:00.000Z") }
  );
  expect(readMatterTalk(id)).toMatchObject({ lifecycle: "closed" });

  expect(contents(MATTER_LOG)?.trim().split("\n").length).toBeGreaterThan(3);
  expect(contents(join(dirname(MATTER_LOG), "matter-versions.jsonl"))).toBe(
    before
  );
});
