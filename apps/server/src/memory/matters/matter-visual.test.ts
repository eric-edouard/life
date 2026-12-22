import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Deletions } from "../corrections/deletions";
import { NO_DELETIONS } from "../corrections/deletions";
import { localDate } from "../time/zone-store";
import { voiceUnitId } from "../units/unit-ids";
import { sanitizeMatterVisual } from "./matter-visual-backfill";
import {
  allowedMatterRefsOf,
  canPublishMatterVisual,
  filterVisibleMatterStepsOf,
  isMatterVisualEligible,
  matterVisualInputHashOf,
  matterVisualInputOf,
  readCachedMatterVisual,
  readCachedMatterVisualEntry,
  resolveVisibleMatterSourcesOf,
  writeCachedMatterVisual,
} from "./matter-visual-cache";
import type {
  MatterVisualStored,
  MatterVisualView,
} from "./matter-visual-cache";

const deletionsOf = (
  refs: readonly string[] = [],
  cuts: Deletions["cuts"] = new Map()
): Deletions => ({
  cuts,
  deletedAt: new Map(),
  hidden: new Map(),
  oldHashes: new Set(),
  refs: new Set(refs),
});

const sampleView: MatterVisualView = {
  goal: {
    at: "2026-12-16T08:00:00Z",
    by: "life",
    text: "Close Phase 1 with Bloom",
  },
  id: "matter_aaaaaaaaaaaa",
  name: "Bloom Phase 1 sign-off",
  nextStep: {
    at: "2026-12-19T08:00:00Z",
    by: "life",
    context: "Waiting on TJ to link remaining groups",
    kind: "wait_event",
    text: "Link 32 remaining customer groups",
    waitsOn: "TJ",
  },
  openSteps: [],
  owedTo: ["person:alex"],
  projects: ["bloom"],
  status: "moving",
  steps: [
    {
      at: "2026-12-16T08:00:00Z",
      day: "2026-12-16",
      kind: "episode",
      quote: "Went live",
      ref: "ep_111111111111",
      text: "Phase 1 went live",
    },
    {
      at: "2026-12-19T08:00:00Z",
      day: "2026-12-19",
      kind: "to_do",
      quote: "32 groups unlinked",
      ref: "obs_222222222222",
      text: "32 of 64 groups still unlinked",
    },
  ],
  waitingOn: ["tj"],
  with: ["unknown:stranger"],
};

const sampleStored: MatterVisualStored = {
  body: "Live with 0 errors, 32 of 64 groups unlinked.",
  control: "life",
  deadline: "2026-12-31T00:00:00Z",
  lifecycle: "open",
  primary: {
    at: "2026-12-19T08:00:00Z",
    channel: "whatsapp",
    quote: "pls let me know when phase 1 completes",
    ref: "msg:whatsapp|ok",
  },
  sources: [
    {
      at: "2026-12-19T08:00:00Z",
      channel: "whatsapp",
      quote: "pls let me know when phase 1 completes",
      ref: "msg:whatsapp|ok",
    },
  ],
  steps: [],
  unknowns: ["Whether bank statement arrives this week"],
  watch: {
    ends: false,
    expects: "TJ links remaining groups",
    since: "2026-12-19T08:00:00Z",
    triggers: [],
    until: "2026-12-25T00:00:00Z",
    who: "TJ",
  },
};

describe("Matter.visual cache, privacy, deep links & evidence audio", () => {
  test("keys cache by canonical visible input, exposes canonical person refs, and invalidates on deletion/hiding", () => {
    const dir = mkdtempSync(join(tmpdir(), "life-matter-vis-"));
    try {
      const hash = matterVisualInputHashOf(
        sampleStored,
        sampleView,
        NO_DELETIONS
      );
      expect(
        readCachedMatterVisualEntry(sampleStored, sampleView, NO_DELETIONS, dir)
      ).toBeUndefined();

      // Canonical `person:` refs from `owedTo`/`waitingOn`/`with` (excluding `unknown:`) are allowed and deleted ones excluded.
      const allowed = allowedMatterRefsOf(
        sampleStored,
        sampleView,
        NO_DELETIONS
      );
      expect(allowed).toContain("person:alex");
      expect(allowed).toContain("person:tj");
      expect(allowed).not.toContain("unknown:stranger");
      expect(allowed).not.toContain("person:unknown:stranger");
      expect(
        allowedMatterRefsOf(
          sampleStored,
          sampleView,
          deletionsOf(["person:tj"])
        )
      ).not.toContain("person:tj");

      writeCachedMatterVisual(
        sampleView.id,
        hash,
        {
          fallback: "0 errors, 32/64 unlinked",
          html: '<div class="card">0 errors</div>',
          refs: ["life:msg:whatsapp|ok", "life:person:tj"],
        },
        new Date("2026-12-22T12:00:00.000Z"),
        dir
      );
      expect(
        readCachedMatterVisual(sampleStored, sampleView, NO_DELETIONS, dir)
          ?.html
      ).toBe('<div class="card">0 errors</div>');

      // Privacy: deleting a cited source after caching immediately invalidates the cached visual.
      const afterDelete = deletionsOf(["msg:whatsapp|ok"]);
      expect(
        readCachedMatterVisual(sampleStored, sampleView, afterDelete, dir)
      ).toBeNull();

      // Privacy: hiding a source's channel excludes its quote from input, allowed refs, and invalidates cached visual.
      expect(
        matterVisualInputOf(sampleStored, sampleView, NO_DELETIONS, [
          "whatsapp",
        ]).sources
      ).toEqual([]);
      expect(
        allowedMatterRefsOf(sampleStored, sampleView, NO_DELETIONS, [
          "whatsapp",
        ])
      ).not.toContain("msg:whatsapp|ok");
      expect(
        readCachedMatterVisual(sampleStored, sampleView, NO_DELETIONS, dir, [
          "whatsapp",
        ])
      ).toBeNull();

      // Privacy: deletion or channel hiding during inference blocks publishing via canPublishMatterVisual.
      const generatedVisual = {
        fallback: "0 errors",
        html: '<div class="card">0 errors</div>',
        refs: ["life:msg:whatsapp|ok"],
      };
      expect(
        canPublishMatterVisual(
          sampleStored,
          sampleView,
          hash,
          generatedVisual,
          NO_DELETIONS,
          []
        )
      ).toBe(true);
      expect(
        canPublishMatterVisual(
          sampleStored,
          sampleView,
          hash,
          generatedVisual,
          afterDelete,
          []
        )
      ).toBe(false);
      expect(
        canPublishMatterVisual(
          sampleStored,
          sampleView,
          hash,
          generatedVisual,
          NO_DELETIONS,
          ["whatsapp"]
        )
      ).toBe(false);

      // Privacy: deleting a `revised` event's source changes projected `nextStep`/`name` and blocks publishing.
      const viewAfterRevisedSourceDeleted: MatterVisualView = {
        ...sampleView,
        name: "Bloom Phase 1",
        nextStep: undefined,
      };
      expect(
        canPublishMatterVisual(
          sampleStored,
          viewAfterRevisedSourceDeleted,
          hash,
          generatedVisual,
          NO_DELETIONS,
          []
        )
      ).toBe(false);
      expect(
        readCachedMatterVisual(
          sampleStored,
          viewAfterRevisedSourceDeleted,
          NO_DELETIONS,
          dir
        )
      ).toBeNull();

      // Privacy: bodySuppressed and closed lifecycle suppress visual immediately.
      expect(
        readCachedMatterVisual(
          { ...sampleStored, bodySuppressed: true },
          sampleView,
          NO_DELETIONS,
          dir
        )
      ).toBeNull();
      expect(
        readCachedMatterVisual(
          { ...sampleStored, lifecycle: "closed" },
          sampleView,
          NO_DELETIONS,
          dir
        )
      ).toBeNull();

      // Freshness: changing control or deadline invalidates cache.
      expect(
        readCachedMatterVisual(
          { ...sampleStored, control: "owner" },
          sampleView,
          NO_DELETIONS,
          dir
        )
      ).toBeNull();
      expect(
        readCachedMatterVisual(
          { ...sampleStored, deadline: "2027-01-05T00:00:00Z" },
          sampleView,
          NO_DELETIONS,
          dir
        )
      ).toBeNull();

      // Explicit null judgment is cached cleanly.
      writeCachedMatterVisual(
        sampleView.id,
        hash,
        null,
        new Date("2026-12-22T12:01:00.000Z"),
        dir
      );
      expect(
        readCachedMatterVisualEntry(sampleStored, sampleView, NO_DELETIONS, dir)
      ).toEqual({ visual: null });
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("voice-turn privacy: alternate turn spellings, cuts, channel-less hidden voice, conversation deletion, and unavailable voice service", async () => {
    const dir = mkdtempSync(join(tmpdir(), "life-matter-voice-vis-"));
    try {
      const jobId = "11111111-1111-4111-8111-111111111111";
      const turnRefWithAt = `${jobId}:3@2026-12-21T10:00:00Z`;
      const storedWithChannelLessVoice: MatterVisualStored = {
        ...sampleStored,
        primary: {
          at: "2026-12-21T10:00:00Z",
          // Intentionally omit `channel` to verify channel-less voice-turn hiding.
          quote: "Let's ship the pendant audio play button",
          ref: turnRefWithAt,
        },
        sources: [
          {
            at: "2026-12-21T10:00:00Z",
            quote: "Let's ship the pendant audio play button",
            ref: turnRefWithAt,
          },
        ],
      };

      // 1. Happy path: undeleted, uncut voice turn attaches audio span on `resolveVisibleMatterSourcesOf`.
      const clipAudio = { end: 18.4, jobId, start: 12.2 };
      let fetchCount = 0;
      const resolved = await resolveVisibleMatterSourcesOf(
        storedWithChannelLessVoice,
        {
          d: NO_DELETIONS,
          hidden: [],
          resolveTurnClip: () => {
            fetchCount += 1;
            return Promise.resolve({
              at: "2026-12-21T10:00:00Z",
              audio: clipAudio,
              conversationId: "conv_1",
              jobId,
              turnIndex: 3,
            });
          },
        }
      );
      expect(fetchCount).toBe(1);
      expect(resolved).toHaveLength(1);
      expect(resolved[0]?.audio).toEqual(clipAudio);

      // 2. Alternate ref spelling deletion (`jobId:3` deletes `turn:jobId:3@...`) drops BOTH quote and audio.
      const altDeleted = deletionsOf([`${jobId}:3`]);
      expect(
        matterVisualInputOf(storedWithChannelLessVoice, sampleView, altDeleted)
          .sources
      ).toEqual([]);
      expect(
        await resolveVisibleMatterSourcesOf(storedWithChannelLessVoice, {
          d: altDeleted,
          hidden: [],
          resolveTurnClip: () =>
            Promise.reject(new Error("should not fetch deleted turn")),
        })
      ).toEqual([]);

      // 3. Cut voice turn (`isCut`) drops BOTH quote and audio.
      const cutDeleted = deletionsOf(
        [],
        new Map([
          [
            `${jobId}:3`,
            [{ digest: "abc", from: 0, ref: `${jobId}:3`, to: 10 }],
          ],
        ])
      );
      expect(
        matterVisualInputOf(storedWithChannelLessVoice, sampleView, cutDeleted)
          .sources
      ).toEqual([]);
      expect(
        await resolveVisibleMatterSourcesOf(storedWithChannelLessVoice, {
          d: cutDeleted,
          hidden: [],
          resolveTurnClip: () =>
            Promise.reject(new Error("should not fetch cut turn")),
        })
      ).toEqual([]);

      // 4. Channel-less voice turn when `voice` is hidden: excluded from visual input, cache invalidated,
      // and `resolveVisibleMatterSourcesOf` drops quote & audio WITHOUT fetching any clip.
      const hashVisible = matterVisualInputHashOf(
        storedWithChannelLessVoice,
        sampleView,
        NO_DELETIONS,
        []
      );
      writeCachedMatterVisual(
        sampleView.id,
        hashVisible,
        {
          fallback: "pendant quote",
          html: '<div class="card">pendant</div>',
          refs: [`life:${turnRefWithAt}`],
        },
        new Date("2026-12-22T12:00:00.000Z"),
        dir
      );
      expect(
        readCachedMatterVisual(
          storedWithChannelLessVoice,
          sampleView,
          NO_DELETIONS,
          dir,
          ["voice"]
        )
      ).toBeNull();
      expect(
        matterVisualInputOf(
          storedWithChannelLessVoice,
          sampleView,
          NO_DELETIONS,
          ["voice"]
        ).sources
      ).toEqual([]);
      expect(
        await resolveVisibleMatterSourcesOf(storedWithChannelLessVoice, {
          d: NO_DELETIONS,
          hidden: ["voice"],
          resolveTurnClip: () =>
            Promise.reject(
              new Error("must reject hidden voice turn before clip fetch")
            ),
        })
      ).toEqual([]);

      // 5. Voice deletion scope (`unit_` present) + unavailable voice service -> FAILS CLOSED (drops quote & audio).
      const scopedDeletion = deletionsOf([
        "unit_voice_deleted_conv_2026-12-21",
      ]);
      expect(
        matterVisualInputOf(
          storedWithChannelLessVoice,
          sampleView,
          scopedDeletion
        ).sources
      ).toEqual([]);
      expect(
        await resolveVisibleMatterSourcesOf(storedWithChannelLessVoice, {
          d: scopedDeletion,
          hidden: [],
          resolveTurnClip: () =>
            Promise.reject(new Error("voice server offline")),
        })
      ).toEqual([]);

      // 6. No voice deletion scope + unavailable voice service -> keeps quote gracefully without audio.
      const offlineNoDeletions = await resolveVisibleMatterSourcesOf(
        storedWithChannelLessVoice,
        {
          d: NO_DELETIONS,
          hidden: [],
          resolveTurnClip: () =>
            Promise.reject(new Error("voice server offline")),
        }
      );
      expect(offlineNoDeletions).toHaveLength(1);
      expect(offlineNoDeletions[0]?.audio).toBeUndefined();

      // 7. Source-backed synthesized steps follow the exact same privacy decision:
      //    (a) channel-less hidden voice step is excluded from visual input, allowlist, and read_matter steps;
      //    (b) conversation-deleted voice turn with a SUCCESSFUL clip lookup is dropped from BOTH sources and steps.
      const viewWithVoiceStep: MatterVisualView = {
        ...sampleView,
        steps: [
          ...sampleView.steps,
          {
            at: "2026-12-21T10:00:00Z",
            day: "2026-12-21",
            kind: "to_do",
            quote: "Let's ship the pendant audio play button",
            ref: turnRefWithAt,
            text: "Ship pendant audio play button",
          },
        ],
      };
      expect(
        allowedMatterRefsOf(
          storedWithChannelLessVoice,
          viewWithVoiceStep,
          NO_DELETIONS,
          ["voice"]
        )
      ).not.toContain(turnRefWithAt);
      expect(
        await filterVisibleMatterStepsOf(viewWithVoiceStep.steps, {
          d: NO_DELETIONS,
          hidden: ["voice"],
          resolveTurnClip: () =>
            Promise.reject(
              new Error("must reject hidden voice step before clip fetch")
            ),
        })
      ).toHaveLength(sampleView.steps.length);

      const convDayUnit = voiceUnitId(
        "conv_1",
        localDate("2026-12-21T10:00:00Z")
      );
      const convDeleted = deletionsOf([convDayUnit]);
      expect(
        allowedMatterRefsOf(
          storedWithChannelLessVoice,
          viewWithVoiceStep,
          convDeleted
        )
      ).not.toContain(turnRefWithAt);
      const successfulClipLookup = () =>
        Promise.resolve({
          at: "2026-12-21T10:00:00Z",
          audio: clipAudio,
          conversationId: "conv_1",
          jobId,
          turnIndex: 3,
        });
      expect(
        await resolveVisibleMatterSourcesOf(storedWithChannelLessVoice, {
          d: convDeleted,
          hidden: [],
          resolveTurnClip: successfulClipLookup,
        })
      ).toEqual([]);
      expect(
        await filterVisibleMatterStepsOf(viewWithVoiceStep.steps, {
          d: convDeleted,
          hidden: [],
          resolveTurnClip: successfulClipLookup,
        })
      ).toHaveLength(sampleView.steps.length);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("eligibility rejects closed, suppressed, dormant, and trivial matters; restricts refs to allowed openable refs", async () => {
    expect(isMatterVisualEligible(sampleStored, sampleView, NO_DELETIONS)).toBe(
      true
    );
    expect(
      isMatterVisualEligible(
        { ...sampleStored, lifecycle: "closed" },
        sampleView,
        NO_DELETIONS
      )
    ).toBe(false);
    expect(
      isMatterVisualEligible(
        {
          ...sampleStored,
          body: undefined,
          sources: [],
          unknowns: [],
          watch: undefined,
        },
        { ...sampleView, steps: sampleView.steps.slice(0, 1) },
        NO_DELETIONS
      )
    ).toBe(false);

    const allowed = allowedMatterRefsOf(sampleStored, sampleView, NO_DELETIONS);
    expect(allowed).toContain("msg:whatsapp|ok");
    expect(allowed).toContain("ep_111111111111");
    expect(allowed).toContain("project:bloom");
    expect(allowed).toContain("person:alex");

    const sanitized = await sanitizeMatterVisual(
      {
        fallback: "summary",
        html: "<div>ok</div>",
        refs: ["life:msg:whatsapp|ok", "life:msg:whatsapp|invented"],
      },
      allowed,
      (bare) => Promise.resolve(bare === "msg:whatsapp|ok")
    );
    expect(sanitized.refs).toEqual(["life:msg:whatsapp|ok"]);
  });
});
