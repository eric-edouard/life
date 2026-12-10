import { expect, spyOn, test } from "bun:test";
// biome-ignore lint/performance/noNamespaceImport: the test pins the deletion's clock
import * as clocks from "../core/clock";
import { releasePath, takeOwned } from "../core/lock";
import { readSettings, setSettings } from "../core/settings";
import { whatsappReactionDeletionFixture } from "../test-data/reaction-deletion-fixture";
import { deleteFromMemory } from "./delete-from-memory";
import { gather } from "./gather";
import { reindex } from "./index-writer";
import { readUnitsOf } from "./memory-files";
import { LOCK } from "./memory-lock";
import { loadTruth } from "./read-truth";
import { search } from "./search";
import { hasReader, sourceOf } from "./sources";
import { publishUnits } from "./unit-writer";
import { builtFor } from "./units";

test("reaction-quote-cross-day-delete: a target deleted on 1 Dec loses its 2 Nov quote and search words", async () => {
  const clock = spyOn(clocks, "clock").mockReturnValue(
    new Date("2026-12-01T12:00:00.000Z")
  );
  const fixture = whatsappReactionDeletionFixture(
    "2026-11-01T12:00:00.000Z",
    "2026-11-02T12:00:00.000Z"
  );
  const source = sourceOf("whatsapp");
  if (!hasReader(source)) {
    throw new Error("missing source");
  }
  const old = {
    messageAt: source.messageAt,
    missing: source.missing,
    read: source.read,
  };
  const settings = readSettings().sources;
  Object.assign(source, {
    messageAt: fixture.messageAt,
    missing: () => undefined,
    read: fixture.read,
  });
  setSettings({ sources: ["whatsapp"] });
  const embed = spyOn(
    await import("./vectors"),
    "embedQuery"
  ).mockResolvedValue({});
  try {
    await publishUnits(
      await gather(
        { from: "2026-11-01", to: "2026-11-02" },
        { resolve: () => null, truth: await loadTruth() },
        { files: false, voice: false }
      )
    );
    await reindex();
    const [before] = readUnitsOf(["2026-11-02"]);
    if (!before) {
      throw new Error("missing reaction unit");
    }
    expect(before.quotes).toEqual([fixture.target.id]);
    expect(builtFor(before, () => null)?.text).toContain(
      "Secret beacon rendezvous"
    );
    expect(await search("beacon")).toContain("Secret beacon rendezvous");
    const request = {
      refs: [`msg:whatsapp|${fixture.target.id}`],
      said: "Delete this message",
    };
    const preview = await deleteFromMemory(request);
    if (!("confirm" in preview)) {
      throw new Error("expected deletion preview");
    }
    expect(preview.days).toEqual(["2026-11-01", "2026-11-02"]);
    const owner = takeOwned(LOCK, "reaction-quote-test");
    if (!owner) {
      throw new Error("missing test lock");
    }
    try {
      await deleteFromMemory({ ...request, confirm: preview.confirm });
      expect(await search("beacon")).not.toContain("Secret beacon rendezvous");
    } finally {
      releasePath(LOCK, owner);
    }
    await publishUnits(
      await gather(
        { from: "2026-11-01", to: "2026-11-02" },
        { resolve: () => null, truth: await loadTruth() },
        { files: false, voice: false }
      )
    );
    await reindex();
    const [after] = readUnitsOf(["2026-11-02"]);
    if (!after) {
      throw new Error("missing scrubbed reaction unit");
    }
    expect(after.quotes ?? []).toEqual([]);
    expect(builtFor(after, () => null)?.text).not.toContain(
      "Secret beacon rendezvous"
    );
    expect(await search("beacon")).not.toContain("Secret beacon rendezvous");
  } finally {
    embed.mockRestore();
    Object.assign(source, old);
    setSettings({ sources: settings });
    clock.mockRestore();
  }
});
