import { expect, test as it } from "bun:test";

import { clock, DAY } from "../../core/clock";
import { releasePath, takeOwned } from "../../core/lock";
import { readSettings, setSettings } from "../../core/settings";
import {
  bridgedReactionDeletionFixture,
  whatsappReactionDeletionFixture,
} from "../../test-data/reaction-deletion-fixture";
import { deleteFromMemory } from "../delete-from-memory";
import { openById } from "../reads/open-by-id";
import { LOCK } from "../store/memory-lock";
import { readMessageById } from "./message-by-id";
import { hasReader, sourceOf } from "./sources";

for (const [name, fixtureOf] of [
  ["whatsapp", whatsappReactionDeletionFixture],
  ["line", bridgedReactionDeletionFixture],
] as const) {
  it(`reaction-ref-delete-${name}: a reaction resolves through its source and can be deleted alone`, async () => {
    const now = clock().getTime() - 60_000;
    const fixture = fixtureOf(
      new Date(now - 2 * DAY).toISOString(),
      new Date(now).toISOString()
    );
    const source = sourceOf(name);
    if (!hasReader(source)) {
      throw new Error("missing reader");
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
    const owner = takeOwned(LOCK, "reaction-delete-test");
    if (typeof owner !== "string" || owner === "") {
      throw new Error("missing test lock");
    }
    try {
      expect(fixture.messageAt(fixture.reaction.id)).toEqual({
        first: fixture.reaction.at,
        last: fixture.reaction.at,
      });
      expect(
        readMessageById({ message: fixture.reaction.id, source: name }).found
      ).toBe(true);
      const opened = await openById(
        `msg:${name}|${fixture.reaction.id}`,
        undefined,
        undefined,
        () => Promise.resolve("unused")
      );
      expect(
        typeof opened === "string" ? opened : JSON.stringify(opened)
      ).toContain("Reacted 👍");
      const request = {
        refs: [`msg:${name}|${fixture.reaction.id}`],
        said: "Delete this reaction",
      };
      const noAddOns = { addOnShownDerivedOf: () => Promise.resolve([]) };
      const preview = await deleteFromMemory(request, noAddOns);
      if (!("confirm" in preview)) {
        throw new Error("expected deletion preview");
      }
      await deleteFromMemory(
        { ...request, confirm: preview.confirm },
        noAddOns
      );
      expect(
        readMessageById({ message: fixture.reaction.id, source: name }).found
      ).toBe(false);
      expect(
        readMessageById({ message: fixture.target.id, source: name }).found
      ).toBe(true);
    } finally {
      releasePath(LOCK, owner);
      Object.assign(source, old);
      setSettings({ sources: settings });
    }
  });
}
