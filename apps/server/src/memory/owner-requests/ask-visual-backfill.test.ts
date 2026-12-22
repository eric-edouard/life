import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { findRef, readsOnce } from "../lookups/find-refs";
import {
  allowedCardRefsOf,
  sanitizeBackfilledVisual,
} from "./ask-visual-backfill";
import {
  askVisualInputHashOf,
  isAskVisualBackfillEligible,
  readCachedAskVisual,
  readCachedAskVisualEntry,
  writeCachedAskVisual,
} from "./ask-visual-cache";
import type { AskVisualCandidate } from "./ask-visual-cache";

const sampleCard: AskVisualCandidate = {
  context: "Check [invoice](life:msg:whatsapp|ok) for €600.",
  draft: undefined,
  handEditedAt: undefined,
  id: "dec_aaaaaaaaaaaa",
  matter: "matter_111111111111",
  needs: undefined,
  options: [
    { id: "ok", label: "Approve" },
    { icon: "drop", id: "drop", label: "Drop" },
  ],
  origin: undefined,
  question: "Approve the invoice?",
  subject: "obs_222222222222",
  title: "Check invoice",
  visual: undefined,
};

describe("ask-visual-cache & backfill hygiene", () => {
  test("keys cache by inputsOf, stores null judgments, and invalidates on content change or hand edit", () => {
    const dir = mkdtempSync(join(tmpdir(), "life-ask-vis-"));
    try {
      const hash = askVisualInputHashOf(sampleCard);
      expect(readCachedAskVisualEntry(sampleCard, dir)).toBeUndefined();

      writeCachedAskVisual(
        sampleCard.id,
        hash,
        { fallback: "€600 invoice", html: '<div class="card">€600</div>' },
        new Date("2026-12-22T00:00:00.000Z"),
        dir
      );
      expect(readCachedAskVisual(sampleCard, dir)?.html).toBe(
        '<div class="card">€600</div>'
      );

      // Hand-edited card suppresses cached visual immediately.
      expect(
        readCachedAskVisual(
          { ...sampleCard, handEditedAt: "2026-12-22T00:05:00.000Z" },
          dir
        )
      ).toBeNull();

      // Changed context or merged matter invalidates hash.
      expect(
        readCachedAskVisual(
          { ...sampleCard, context: "Updated amount €750." },
          dir
        )
      ).toBeNull();
      expect(
        readCachedAskVisual(
          { ...sampleCard, matter: "matter_999999999999" },
          dir
        )
      ).toBeNull();

      // Explicit null judgment is cached so simple asks aren't retried.
      writeCachedAskVisual(
        sampleCard.id,
        hash,
        null,
        new Date("2026-12-22T00:01:00.000Z"),
        dir
      );
      expect(readCachedAskVisualEntry(sampleCard, dir)).toEqual({
        visual: null,
      });
      expect(readCachedAskVisual(sampleCard, dir)).toBeNull();
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("eligibility excludes typed, hand-edited, and already-visual cards", () => {
    expect(isAskVisualBackfillEligible(sampleCard)).toBe(true);
    expect(
      isAskVisualBackfillEligible({ ...sampleCard, origin: "typed" })
    ).toBe(false);
    expect(
      isAskVisualBackfillEligible({
        ...sampleCard,
        handEditedAt: "2026-12-22T00:00:00.000Z",
      })
    ).toBe(false);
    expect(
      isAskVisualBackfillEligible({
        ...sampleCard,
        visual: { fallback: "x", html: "<p>x</p>" },
      })
    ).toBe(false);
  });

  test("restricts backfilled visual refs to allowed card refs", async () => {
    const allowed = allowedCardRefsOf({
      context: sampleCard.context,
      matter: "matter_bbbbbbbbbbbb",
      subject: "obs_cccccccccccc",
    });
    expect(allowed).toContain("msg:whatsapp|ok");
    expect(allowed).toContain("matter_bbbbbbbbbbbb");
    expect(allowed).toContain("obs_cccccccccccc");

    // Invented/unresolvable refs are stripped cleanly.
    const reads = readsOnce();
    const sanitized = await sanitizeBackfilledVisual(
      {
        fallback: "€600",
        html: "<div>€600</div>",
        refs: ["life:matter_999999999999", "life:msg:whatsapp|invented"],
      },
      allowed,
      (ref) => findRef(ref, reads)
    );
    expect(sanitized.refs).toBeUndefined();
  });

  test("handles requests with missing context without throwing", () => {
    const withoutContext: AskVisualCandidate = {
      ...sampleCard,
      context: undefined,
    };
    const dir = mkdtempSync(join(tmpdir(), "life-ask-vis-no-ctx-"));
    try {
      expect(isAskVisualBackfillEligible(withoutContext)).toBe(false);
      expect(readCachedAskVisualEntry(withoutContext, dir)).toBeUndefined();
      expect(readCachedAskVisual(withoutContext, dir)).toBeNull();
      expect(() => askVisualInputHashOf(withoutContext)).not.toThrow();
      expect(
        allowedCardRefsOf({
          context: undefined,
          matter: "matter_bbbbbbbbbbbb",
          subject: "obs_cccccccccccc",
        })
      ).toEqual(["obs_cccccccccccc", "matter_bbbbbbbbbbbb"]);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
});
