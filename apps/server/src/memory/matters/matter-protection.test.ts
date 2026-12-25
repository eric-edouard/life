import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { MatterFollowedFor } from "../../records/matter-event";
import { seedMatterEvents } from "../../test-data/test-matters";
import { NO_DELETIONS } from "../corrections/deletions";
import { closeJunkedMatters } from "./close-junked-matters";
import {
  projectMatterEvents,
  readMatterLog,
  recordInstantsNow,
} from "./matter-events";
import { readMatterById } from "./matter-index-reads";
import type { MatterEventDraft } from "./matter-writer";
import { appendMatterEvents } from "./matter-writer";

// What Life may not let go by itself (plan 2026-12-22-quiet-attention, PR 2). Made-up mail and chats.

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const ID = "matter_00000000f001";
const AT = "2026-12-01T09:00:00Z";
const LATER = "2026-12-03T09:00:00Z";
const RAISED = { at: AT, channel: "mail", ref: "msg:mail|mail:f1@shop.test" };
const OTHER = { at: LATER, channel: "whatsapp", ref: "msg:whatsapp|f2" };
const EVIDENCE = new Map([
  [RAISED.ref, { text: "Your invoice is attached" }],
  [OTHER.ref, { text: "They cancelled it, nothing to pay" }],
]);
const FOUR = ["money", "legal", "health", "promise"] as const;

const logWith = (followedFor: MatterFollowedFor | undefined, steps = 0) => {
  const dir = mkdtempSync(join(tmpdir(), "life-protection-"));
  dirs.push(dir);
  const file = join(dir, "matter-log.jsonl");
  seedMatterEvents(
    [
      {
        at: AT,
        followedFor,
        goal: "Pay the shop",
        id: ID,
        origin: "inferred",
        primary: RAISED,
        steps: Array.from({ length: steps }, (_, i) => ({
          kind: "to_do" as const,
          ref: RAISED.ref,
          text: `Step ${i}`,
        })),
      },
    ],
    file
  );
  const now = () => {
    const m = readMatterById(ID, NO_DELETIONS, file);
    if (!m) {
      throw new Error("missing fixture matter");
    }
    return m;
  };
  const write = (...drafts: MatterEventDraft[]) =>
    appendMatterEvents(drafts, {
      d: NO_DELETIONS,
      evidence: EVIDENCE,
      file,
      instantOf: () => undefined,
    }).refused.map((r) => r.reason);
  return { file, now, write };
};

const drop = (
  refs: { at: string; channel?: string; ref: string }[],
  by: "code" | "model" | "owner" = "model"
): MatterEventDraft => ({
  at: LATER,
  by,
  ending: "dropped",
  kind: "closed",
  matterId: ID,
  refs,
});
const dropStep = (
  step: string,
  refs: { at: string; channel?: string; ref: string }[]
): MatterEventDraft => ({
  at: LATER,
  by: "model",
  ending: "dropped",
  kind: "step_ended",
  matterId: ID,
  refs,
  step,
});
const revise = (followedFor: MatterFollowedFor): MatterEventDraft => ({
  at: LATER,
  by: "model",
  followedFor,
  kind: "revised",
  matterId: ID,
  refs: [RAISED],
});

describe("protected matters", () => {
  it("protected-drop-needs-proof: Life drops one of the four, or one not judged, only on another raw line", () => {
    for (const reason of [...FOUR, undefined]) {
      const s = logWith(reason);
      expect(s.write(drop([RAISED]))).toEqual(["protected"]);
      expect(s.now().lifecycle).toBe("open");
      expect(s.write(drop([RAISED, OTHER]))).toEqual([]);
      expect(s.now().closed?.ending).toBe("dropped");
    }
  });

  it("protected-drop-by-its-last-step: ending the last step as dropped is the same drop; an earlier step's is not", () => {
    const s = logWith("money", 2);
    const [first, last] = s.now().steps;
    if (!(first && last)) {
      throw new Error("expected two steps");
    }
    expect(s.write(dropStep(first.id, [RAISED]))).toEqual([]);
    expect(s.write(dropStep(last.id, [RAISED]))).toEqual(["protected"]);
    expect(s.now().lifecycle).toBe("open");
    expect(s.write(dropStep(last.id, [OTHER]))).toEqual([]);
    expect(s.now().lifecycle).toBe("closed");
  });

  it("his-word-drops-protected: his drop needs no proof", () => {
    const s = logWith("legal");
    expect(s.write(drop([], "owner"))).toEqual([]);
    expect(s.now().lifecycle).toBe("closed");
  });

  it("protected-never-lowered: one of the four moves only among the four; one not judged may be judged optional", () => {
    const health = logWith("health");
    expect(health.write(revise("none"))).toEqual(["protected"]);
    expect(health.write(revise("instruction"))).toEqual(["protected"]);
    expect(health.write(revise("money"))).toEqual([]);
    expect(health.now().followedFor).toBe("money");
    const unjudged = logWith(undefined);
    expect(unjudged.write(revise("none"))).toEqual([]);
    expect(unjudged.now().followedFor).toBe("none");
  });

  it("not-judged-then-dropped-at-once: one batch can't judge a matter optional and drop it", () => {
    const s = logWith(undefined);
    expect(s.write(revise("none"), drop([RAISED]))).toContain("protected");
    expect(s.now().lifecycle).toBe("open");
  });

  it("junked-mail-spares-protected: a protected matter resting on one junked mail stays open; an optional one closes", async () => {
    const closed = (reason: MatterFollowedFor | undefined) => {
      const { file } = logWith(reason);
      return closeJunkedMatters(
        projectMatterEvents(
          readMatterLog(file),
          recordInstantsNow(),
          NO_DELETIONS
        ).matters,
        (ids) => new Set(ids),
        { at: LATER, d: NO_DELETIONS, file }
      );
    };
    expect(await closed("money")).toEqual([]);
    expect(await closed(undefined)).toEqual([]);
    expect(await closed("none")).toEqual([ID]);
  });

  it("past-closure-kept-on-rebuild: the fold keeps a drop written before the rule", () => {
    const { file } = logWith("promise");
    seedMatterEvents(
      [
        {
          at: AT,
          closed: { at: LATER, by: "code", ending: "dropped", refs: [OTHER] },
          followedFor: "promise",
          id: "matter_00000000f002",
          primary: RAISED,
        },
      ],
      file
    );
    expect(
      readMatterById("matter_00000000f002", NO_DELETIONS, file)?.lifecycle
    ).toBe("closed");
  });
});
