import { describe, expect, test } from "bun:test";

import { buildHeavyConversation, buildHeavyScenario } from "./heavy-chat";

describe("heavy-chat generator", () => {
  test("produces ~300 cards with remainder/replacedBy chains, ~200 turns, visuals and open drafts", () => {
    const conv = buildHeavyConversation();
    const items = conv.items as Record<string, unknown>[];
    const cards = items.filter((i) => i.kind === "ask");
    const turns = items.filter((i) => i.kind === "entry");

    expect(cards.length).toBe(300);
    expect(turns.length).toBe(200);

    const requests = cards.map(
      (c) => c.requestForOwner as Record<string, unknown>
    );
    const remainders = requests.filter((r) => typeof r.remainderOf === "string");
    const replaced = requests.filter((r) => typeof r.replacedBy === "string");
    const openDrafts = cards.filter(
      (c) =>
        c.isOpen === true &&
        (c.requestForOwner as Record<string, unknown>).draft !== null
    );
    const visuals = turns.filter((t) =>
      String(t.answer).includes("```life:visual")
    );
    const longMarkdown = turns.filter((t) =>
      String(t.answer).includes("#### Next steps")
    );

    expect(remainders.length).toBeGreaterThanOrEqual(15);
    expect(replaced.length).toBeGreaterThanOrEqual(15);
    expect(openDrafts.length).toBeGreaterThanOrEqual(8);
    expect(visuals.length).toBeGreaterThanOrEqual(3);
    expect(longMarkdown.length).toBeGreaterThanOrEqual(50);

    const scenario = buildHeavyScenario();
    expect(scenario.pace).toBeGreaterThan(0);
    expect(String(scenario.text)).toContain("Weekly summary complete.");
  });
});
