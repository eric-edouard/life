import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AttentionMatter } from "../records/attention";
import type { ObserverReaders } from "./attention-observer";
import { appendAttentionMatter, readAttentionMatters } from "./attention-store";
import { sweepAttentionMatters } from "./attention-sweep";
import { deletionsOf } from "./deletions";

const dirs: string[] = [];
const tempFile = () => {
  const d = mkdtempSync(join(tmpdir(), "life-attn-sweep-"));
  dirs.push(d);
  return join(d, "attention-matters.jsonl");
};

afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const stubReaders: ObserverReaders = {
  appointments: async () => ({
    fresh: {},
    request: { kind: "appointments" },
    status: "unavailable",
  }),
  payments: async (req) => ({ fresh: {}, request: req, status: "unavailable" }),
  search: async (req) => ({ fresh: {}, request: req, status: "unavailable" }),
  unit: async (req) => ({ fresh: {}, request: req, status: "unavailable" }),
};

const dueMatter = (): AttentionMatter => ({
  areas: [],
  at: "2026-12-01T10:00:00.000Z",
  deadline: null,
  delivery: "offer",
  evidence: "strong",
  feedback: null,
  goal: "Follow up on parcel",
  id: "matter_111111111111",
  impact: "medium",
  materialChange: "none",
  matterKey: "parcel:1",
  nextCheck: "2026-12-02T08:00:00.000Z",
  notifiedAt: null,
  notifiedDeadline: null,
  notifiedVersions: null,
  people: [],
  policyHash: "aaaaaaaaaaaaaaaa",
  projects: [],
  rev: 1,
  schemaVersion: 1,
  snoozedUntil: null,
  sources: [
    {
      at: "2026-12-01T10:00:00.000Z",
      channel: "whatsapp",
      quote: "Parcel arriving tomorrow",
      sourceRef: "msg:whatsapp|m1",
    },
  ],
  state: "open",
  steps: [{ kind: "waiting_on_someone", ref: "msg:whatsapp|m1" }],
  title: "Parcel delivery",
  unknowns: [],
});

describe("sweepAttentionMatters (#1951)", () => {
  test("advances policyHash and clears due nextCheck on clean no-op inspection", async () => {
    const file = tempFile();
    const now = new Date("2026-12-02T12:00:00.000Z");
    appendAttentionMatter(dueMatter(), file);

    const res = await sweepAttentionMatters({
      ask: async () => ({ resolves: [], upserts: [] }),
      file,
      now,
      readers: stubReaders,
      refOf: (r) => r,
    });
    expect(res.checked).toBe(1);
    expect(res.failed).toEqual([]);
    expect(res.applied).toHaveLength(1);
    expect(res.applied[0]?.nextCheck).toBeNull();
    expect(res.applied[0]?.rev).toBe(2);

    // Second sweep sees nothing due.
    const second = await sweepAttentionMatters({
      ask: () =>
        Promise.reject(
          new Error("should not inspect clean no-op matter again")
        ),
      file,
      now: new Date("2026-12-02T13:00:00.000Z"),
      readers: stubReaders,
      refOf: (r) => r,
    });
    expect(second.checked).toBe(0);
  });

  test("a rejected inspection pushes nextCheck a day on instead of staying due every night", async () => {
    const file = tempFile();
    const now = new Date("2026-12-02T12:00:00.000Z");
    appendAttentionMatter(dueMatter(), file);

    const res = await sweepAttentionMatters({
      // Invalid shape triggers rejection in observeAttention.
      ask: async () => ({ resolves: [{ bad: true }], upserts: [] }),
      file,
      now,
      readers: stubReaders,
      refOf: (r) => r,
    });
    expect(res.checked).toBe(1);
    expect(res.applied).toHaveLength(1);
    const [latest] = readAttentionMatters(deletionsOf([]), undefined, file);
    expect(latest?.rev).toBe(2);
    expect(latest?.nextCheck).toBe("2026-12-03T12:00:00.000Z");
  });
});
