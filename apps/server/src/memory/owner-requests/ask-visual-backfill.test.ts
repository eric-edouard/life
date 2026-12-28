import { describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clock, DAY, MIN } from "../../core/clock";
import * as models from "../../models/llm";
import * as voices from "../../voice-server/voice-server-speakers";
import { canOpenRefWith, readsOnce } from "../lookups/find-refs";
import { ownerRequestsAndKeyNow } from "../needs-owner/owner-request-model";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import { withOpenRefsOnly } from "../runs/visual-cache";
import {
  allowedCardRefsOf,
  backfillOpenAskVisuals,
} from "./ask-visual-backfill";
import {
  askVisualInputHashOf,
  isAskVisualBackfillEligible,
  readCachedAskVisual,
  readCachedAskVisualEntry,
  ASK_VISUALS_DIR,
  writeCachedAskVisual,
} from "./ask-visual-cache";
import type { AskVisualCandidate } from "./ask-visual-cache";
import { OWNER_REQUESTS } from "./submitted-request-events";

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
    const sanitized = await withOpenRefsOnly(
      {
        fallback: "€600",
        html: "<div>€600</div>",
        refs: ["life:matter_999999999999", "life:msg:whatsapp|invented"],
      },
      allowed,
      canOpenRefWith(reads)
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

const submit = (title: string) =>
  submitOwnerRequest("planner", {
    context: "The quote went from €500 to €600.",
    deadline: new Date(clock().getTime() + DAY).toISOString(),
    links: [],
    onSilence: "ok",
    options: [
      { id: "ok", label: "OK" },
      { id: "no", label: "No" },
    ],
    question: "Proceed?",
    title,
  });
const noRefs = () => () => Promise.resolve({ found: false });
const cleanUp = () => {
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(ASK_VISUALS_DIR, { force: true, recursive: true });
};

// 23 Dec 2026: a card's visual was drawn only at the host's next start, and one drawn late never reached the phone.
test("a visual drawn after its card was read gives the list a new key and shows on the card", async () => {
  const queue = spyOn(voices, "readNamingQueue").mockResolvedValue([]);
  const ask = spyOn(models, "askOnce").mockResolvedValue({
    visual: { fallback: "€600", html: '<div class="card">€600</div>' },
  });
  try {
    cleanUp();
    await submit("Late visual");
    const before = await ownerRequestsAndKeyNow(null);
    expect(before.requestsForOwner[0]?.visual).toBeNull();

    expect((await backfillOpenAskVisuals(noRefs)).generated).toBe(1);
    const after = await ownerRequestsAndKeyNow(null);
    expect(after.key).not.toBe(before.key);
    expect(after.requestsForOwner[0]?.visual?.html).toContain("€600");

    // Drawn once: the next pass asks nothing.
    await backfillOpenAskVisuals(noRefs);
    expect(ask).toHaveBeenCalledTimes(1);
  } finally {
    cleanUp();
    ask.mockRestore();
    queue.mockRestore();
  }
});

test("a card whose drawing keeps failing is asked twice, five minutes apart, then left as text", async () => {
  const ask = spyOn(models, "askOnce").mockRejectedValue(
    new Error("no answer")
  );
  try {
    cleanUp();
    await submit("Failing visual");
    const start = clock().getTime();
    await backfillOpenAskVisuals(noRefs);
    // The card's next line starts another pass at once: too soon to try again.
    await backfillOpenAskVisuals(noRefs);
    expect(ask).toHaveBeenCalledTimes(1);
    for (const minutes of [6, 12]) {
      setSystemTime(new Date(start + minutes * MIN));
      await backfillOpenAskVisuals(noRefs);
    }
    expect(ask).toHaveBeenCalledTimes(2);
  } finally {
    setSystemTime();
    cleanUp();
    ask.mockRestore();
  }
});

test("a model pause leaves the original work due without spending a try", async () => {
  const paused = Object.assign(new Error("waiting"), { name: "model_paused" });
  const ask = spyOn(models, "askOnce").mockRejectedValue(paused);
  try {
    cleanUp();
    await submit("Paused visual");
    for (let i = 0; i < 5; i += 1)
      expect((await backfillOpenAskVisuals(noRefs)).failed).toBe(0);
    expect(ask).toHaveBeenCalledTimes(5);
  } finally {
    cleanUp();
    ask.mockRestore();
  }
});
