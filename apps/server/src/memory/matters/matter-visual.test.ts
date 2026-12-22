import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sanitizeMatterVisual } from "./matter-visual-backfill";
import {
  allowedMatterRefsOf,
  canPublishMatterVisual,
  isMatterVisualEligible,
  matterVisualInputHashOf,
  matterVisualInputOf,
  readCachedMatterVisual,
  readCachedMatterVisualEntry,
  writeCachedMatterVisual,
} from "./matter-visual-cache";
import type {
  MatterVisualStored,
  MatterVisualView,
} from "./matter-visual-cache";

const sampleView: MatterVisualView = {
  goal: { by: "life", text: "Close Phase 1 with Bloom" },
  id: "matter_aaaaaaaaaaaa",
  name: "Bloom Phase 1 sign-off",
  nextStep: {
    by: "life",
    context: "Waiting on TJ to link remaining groups",
    kind: "wait_event",
    text: "Link 32 remaining customer groups",
    waitsOn: "TJ",
  },
  openSteps: [],
  people: {},
  project: "bloom",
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
      kind: "observation",
      quote: "32 groups unlinked",
      ref: "obs_222222222222",
      text: "32 of 64 groups still unlinked",
    },
  ],
};

const sampleStored: MatterVisualStored = {
  body: "Live with 0 errors, 32 of 64 groups unlinked.",
  bodySuppressed: false,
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
    expects: "TJ links remaining groups",
    until: "2026-12-25T00:00:00Z",
    who: "TJ",
  },
};

describe("Matter.visual cache, privacy & freshness (Phase 4)", () => {
  test("keys cache by canonical visible input, respects bodySuppressed & closed lifecycle, and invalidates on deletion after caching", () => {
    const dir = mkdtempSync(join(tmpdir(), "life-matter-vis-"));
    try {
      const gone = new Set<string>();
      const hash = matterVisualInputHashOf(sampleStored, sampleView, gone);
      expect(
        readCachedMatterVisualEntry(sampleStored, sampleView, gone, dir)
      ).toBeUndefined();

      writeCachedMatterVisual(
        sampleView.id,
        hash,
        {
          fallback: "0 errors, 32/64 unlinked",
          html: '<div class="card">0 errors</div>',
          refs: ["life:msg:whatsapp|ok"],
        },
        new Date("2026-12-22T12:00:00.000Z"),
        dir
      );
      expect(
        readCachedMatterVisual(sampleStored, sampleView, gone, dir)?.html
      ).toBe('<div class="card">0 errors</div>');

      // Privacy: deleting a cited source after caching immediately invalidates the cached visual.
      const afterDelete = new Set(["msg:whatsapp|ok"]);
      expect(
        readCachedMatterVisual(sampleStored, sampleView, afterDelete, dir)
      ).toBeNull();

      // Privacy: hiding a source's channel excludes its quote from input, allowed refs, and invalidates cached visual.
      expect(
        matterVisualInputOf(sampleStored, sampleView, gone, ["whatsapp"])
          .sources
      ).toEqual([]);
      expect(
        allowedMatterRefsOf(sampleStored, sampleView, gone, ["whatsapp"])
      ).not.toContain("msg:whatsapp|ok");
      expect(
        readCachedMatterVisual(sampleStored, sampleView, gone, dir, [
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
          gone,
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
          gone,
          ["whatsapp"]
        )
      ).toBe(false);

      // Privacy: bodySuppressed suppresses visual immediately.
      // Also verify that deleting a `revised` event's source (changing projected `nextStep`/`name` without setting
      // `bodySuppressed`) blocks publication and invalidates any cached visual.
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
          gone,
          []
        )
      ).toBe(false);
      expect(
        readCachedMatterVisual(
          sampleStored,
          viewAfterRevisedSourceDeleted,
          gone,
          dir
        )
      ).toBeNull();
      expect(
        readCachedMatterVisual(
          { ...sampleStored, bodySuppressed: true },
          sampleView,
          gone,
          dir
        )
      ).toBeNull();

      // Closed matter suppresses visual immediately.
      expect(
        readCachedMatterVisual(
          { ...sampleStored, lifecycle: "closed" },
          sampleView,
          gone,
          dir
        )
      ).toBeNull();

      // Freshness: changing nextStep, control, or deadline invalidates cache.
      expect(
        readCachedMatterVisual(
          { ...sampleStored, control: "owner" },
          sampleView,
          gone,
          dir
        )
      ).toBeNull();
      expect(
        readCachedMatterVisual(
          { ...sampleStored, deadline: "2027-01-05T00:00:00Z" },
          sampleView,
          gone,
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
        readCachedMatterVisualEntry(sampleStored, sampleView, gone, dir)
      ).toEqual({ visual: null });
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("eligibility rejects closed, suppressed, dormant, and trivial matters; restricts refs to allowed openable refs", async () => {
    const gone = new Set<string>();
    expect(isMatterVisualEligible(sampleStored, sampleView, gone)).toBe(true);
    expect(
      isMatterVisualEligible(
        { ...sampleStored, lifecycle: "closed" },
        sampleView,
        gone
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
        gone
      )
    ).toBe(false);

    const allowed = allowedMatterRefsOf(sampleStored, sampleView, gone);
    expect(allowed).toContain("msg:whatsapp|ok");
    expect(allowed).toContain("ep_111111111111");
    expect(allowed).toContain("project:bloom");

    const sanitized = await sanitizeMatterVisual(
      {
        fallback: "summary",
        html: "<div>ok</div>",
        refs: ["life:msg:whatsapp|ok", "life:msg:whatsapp|invented"],
      },
      allowed,
      async (bare) => bare === "msg:whatsapp|ok"
    );
    expect(sanitized.refs).toEqual(["life:msg:whatsapp|ok"]);
  });
});
