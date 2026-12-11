import { expect, test as it, spyOn } from "bun:test";
// biome-ignore lint/performance/noNamespaceImport: the test pins the deletion's clock
import * as clocks from "../../core/clock";
import { readSettings, setSettings } from "../../core/settings";
import {
  bridgedReactionDeletionFixture,
  whatsappReactionDeletionFixture,
} from "../../test-data/reaction-deletion-fixture";
import { deletionsNow } from "../corrections/corrections";
import { deleteFromMemory } from "../corrections/delete-from-memory";
import { loadTruth } from "../identity/read-truth";
import { reindex } from "../search/index-writer";
import { search } from "../search/search";
import { readBuiltFor } from "./build-units";
import { gather } from "./gather";
import { readUnitDays } from "./read-units";
import { hasReader, sourceOf } from "./sources";
import { publishUnits } from "./unit-writer";

for (const [name, fixtureOf, targetDay, reactionDay, regression] of [
  [
    "whatsapp",
    whatsappReactionDeletionFixture,
    "2026-11-01",
    "2026-11-02",
    "reaction-quote-cross-day-delete",
  ],
  [
    "line",
    bridgedReactionDeletionFixture,
    "2020-11-01",
    "2026-12-01",
    "reaction-delete-reached-days-only",
  ],
] as const) {
  it(`${regression}: deletion scrubs search immediately and rebuilds only the reached days`, async () => {
    const clock = spyOn(clocks, "clock").mockReturnValue(
      new Date("2026-12-01T12:00:00.000Z")
    );
    const fixture = fixtureOf(
      `${targetDay}T12:00:00.000Z`,
      `${reactionDay}T12:00:00.000Z`
    );
    const source = sourceOf(name);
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
    setSettings({ sources: [name] });
    const embed = spyOn(
      await import("../search/vectors"),
      "embedQuery"
    ).mockResolvedValue({});
    try {
      await publishUnits(
        await gather(
          { from: targetDay, to: targetDay },
          { resolve: () => null, truth: await loadTruth() },
          { files: false, voice: false }
        )
      );
      await publishUnits(
        await gather(
          { from: reactionDay, to: reactionDay },
          { resolve: () => null, truth: await loadTruth() },
          { files: false, voice: false }
        )
      );
      await reindex();
      const [before] = readUnitDays([reactionDay]);
      if (!before) {
        throw new Error("missing reaction unit");
      }
      expect(before.quotes).toEqual([fixture.target.id]);
      expect(readBuiltFor(before, () => null)?.text).toContain(
        "Secret beacon rendezvous"
      );
      expect(await search("beacon", {}, deletionsNow, () => [])).toContain(
        "Secret beacon rendezvous"
      );
      const request = {
        refs: [`msg:${name}|${fixture.target.id}`],
        said: "Delete this message",
      };
      const noAddOns = { addOnShownDerivedOf: () => Promise.resolve([]) };
      const preview = await deleteFromMemory(request, noAddOns);
      if (!("confirm" in preview)) {
        throw new Error("expected deletion preview");
      }
      expect(preview.days).toEqual([targetDay, reactionDay]);
      const gathering = await import("./gather");
      const originalGather = gathering.gather;
      const reread = spyOn(gathering, "gather").mockImplementation(
        async (...args) => {
          expect(
            await search("beacon", {}, deletionsNow, () => [])
          ).not.toContain("beacon");
          return await originalGather(...args);
        }
      );
      try {
        const done = await deleteFromMemory(
          {
            ...request,
            confirm: preview.confirm,
          },
          noAddOns
        );
        expect("published" in done && done.published).toEqual([
          targetDay,
          reactionDay,
        ]);
        expect(reread.mock.calls.map(([window]) => window)).toEqual(
          targetDay === "2026-11-01"
            ? [{ from: targetDay, to: reactionDay }]
            : [
                { from: targetDay, to: targetDay },
                { from: reactionDay, to: reactionDay },
              ]
        );
      } finally {
        reread.mockRestore();
      }
      const [after] = readUnitDays([reactionDay]);
      if (!after) {
        throw new Error("missing scrubbed reaction unit");
      }
      expect(after.quotes ?? []).toEqual([]);
      expect(readBuiltFor(after, () => null)?.text).not.toContain(
        "Secret beacon rendezvous"
      );
      expect(await search("beacon", {}, deletionsNow, () => [])).not.toContain(
        "Secret beacon rendezvous"
      );
    } finally {
      embed.mockRestore();
      Object.assign(source, old);
      setSettings({ sources: settings });
      clock.mockRestore();
    }
  });
}
