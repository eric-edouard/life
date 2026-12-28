import { afterEach, describe, expect, mock, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { MatterNow } from "../../records/matter-event";
import type { MatterSeed } from "../../test-data/test-matters";
import { seedMatterEvents } from "../../test-data/test-matters";
import { NO_DELETIONS } from "../corrections/deletions";
import { appendOwnerInstruction, applyInstruction } from "./apply-instruction";
import { INSTRUCTIONS, instructionsNow } from "./instructions";
import { matterOpsOf, reopenMatter } from "./matter-controls";
import { readUnmergedMatters } from "./matter-index-reads";
import { retryPausedRules } from "./rule-matches";

// The one way an instruction comes in: kept, then applied to the open work at once. Made-up shops and suppliers.

const dirs: string[] = [];
afterEach(() => {
  rmSync(INSTRUCTIONS, { force: true });
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const openMatterIn = (title: string) => {
  const dir = mkdtempSync(join(tmpdir(), "life-apply-instruction-"));
  dirs.push(dir);
  const file = join(dir, "matter-log.jsonl");
  const seed: MatterSeed = {
    at: "2026-12-01T09:00:00Z",
    goal: `${title} is done`,
    id: "matter_000000002001",
    impact: "low",
    matterKey: "m-1",
    primary: { at: "2026-12-01T08:00:00Z", ref: "msg:mail|m1" },
    steps: [{ kind: "to_do", ref: "obs_000000000001" }],
    title,
  };
  seedMatterEvents([seed], file);
  return { file, id: seed.id };
};

const said = "Do nothing about the supplier's orders";

test("case instruction-out-reaches-open-matters-from-every-door: words dropping a topic are kept and close the open matter they cover", async () => {
  const { file, id } = openMatterIn("Order tea from the supplier");
  const done = await applyInstruction(
    {
      said,
      scope: "the supplier's orders",
      text: "Supplier orders: nothing",
    },
    {
      ...matterOpsOf(undefined, file),
      match: (_r, live) => Promise.resolve([...live]),
    }
  );
  expect(done.closed.map((c) => c.id)).toEqual([id]);
  expect(instructionsNow().map((i) => i.id)).toEqual([done.line.id]);
  expect(
    readUnmergedMatters(NO_DELETIONS, file).find((m) => m.id === id)?.closed
      ?.ending
  ).toBe("dropped");
});

test("no model runs on save for a code effect, nor for a line already ended", async () => {
  const { file, id } = openMatterIn("Restock cups");
  let calls = 0;
  const never = () => {
    calls += 1;
    return Promise.resolve([]);
  };
  const tapped = await applyInstruction(
    {
      effect: "interrupt",
      said: "Sam: interrupt me",
      scope: "all",
      text: "Sam: interrupt me",
      via: "tap",
    },
    { ...matterOpsOf(undefined, file), match: never }
  );
  expect([tapped.closed, tapped.line.via]).toEqual([[], "tap"]);
  const ended = await applyInstruction(
    {
      replaces: tapped.line.id,
      said,
      scope: "the supplier's orders",
      text: "Supplier orders: nothing",
      until: "2020-01-01T00:00:00.000Z",
    },
    { ...matterOpsOf(undefined, file), match: never }
  );
  expect([ended.closed, calls]).toEqual([[], 0]);
  expect(instructionsNow()).toEqual([]);
  expect(
    readUnmergedMatters(NO_DELETIONS, file).find((m) => m.id === id)?.lifecycle
  ).toBe("open");
});

describe("preference amendments", () => {
  test("amending a preference while its match is pending leaves open work untouched", async () => {
    const { file } = openMatterIn("Restock cups");
    const rule = { said, scope: "supplier orders", text: said };
    const result = await applyInstruction(rule, {
      ...matterOpsOf(undefined, file),
      match: async (
        _: unknown,
        live: readonly MatterNow[]
      ): Promise<MatterNow[]> => {
        const [current] = instructionsNow();
        if (current === undefined) {
          throw new Error("Missing preference");
        }
        await applyInstruction(
          { ...rule, replaces: current.id, until: "now" },
          matterOpsOf(undefined, file)
        );
        return [...live];
      },
    });
    expect(result.closed).toStrictEqual([]);
    expect(instructionsNow()).toStrictEqual([]);
    expect(readUnmergedMatters(NO_DELETIONS, file)[0]?.lifecycle).toBe("open");
  });
});

describe("reopen", () => {
  test("reopening a matter survives a rewrite and consolidation of its preference", async () => {
    const { file, id } = openMatterIn("Supplier order");
    const rule = { said, scope: "supplier orders", text: said };
    const ops = {
      ...matterOpsOf(undefined, file),
      match: (_: unknown, live: readonly MatterNow[]) =>
        Promise.resolve([...live]),
    };
    const original = await applyInstruction(rule, ops);
    expect(original.closed.map((m) => m.id)).toStrictEqual([id]);
    expect(reopenMatter(id, { file })?.rejectedClosures).toContain(
      original.line.id
    );
    const revised = await applyInstruction(
      {
        ...rule,
        text: "Leave supplier orders alone",
        replaces: original.line.id,
      },
      ops
    );
    expect(revised.closed).toStrictEqual([]);
    const other = appendOwnerInstruction({
      ...rule,
      text: "Use the short shop name",
    });
    const merged = await applyInstruction(
      { ...rule, replaces: other.id, alsoReplaces: [revised.line.id] },
      ops
    );
    expect(merged.closed).toStrictEqual([]);
    expect(readUnmergedMatters(NO_DELETIONS, file)[0]?.lifecycle).toBe("open");
  });
});

describe("consolidation", () => {
  test("a stale or repeated target refuses the whole edit, and consolidation cannot consume a control or change lifetimes", () => {
    const rule = { said, scope: "everything", text: "Brief answers" };
    const prose = appendOwnerInstruction(rule);
    const timed = appendOwnerInstruction({
      ...rule,
      text: "Longer explanations",
      until: "2099-12-01T22:00:00Z",
    });
    const control = appendOwnerInstruction({
      ...rule,
      about: "all",
      effect: "quiet",
    });
    const edit = { ...rule, replaces: prose.id };
    for (const id of [prose.id, timed.id, control.id, "ins_000000000999"]) {
      expect(() =>
        appendOwnerInstruction({ ...edit, alsoReplaces: [id] })
      ).toThrow();
    }
    expect(instructionsNow()).toStrictEqual([prose, timed, control]);
    const updated = appendOwnerInstruction({ ...rule, replaces: timed.id });
    expect(updated.until).toBe(timed.until);
    expect(() =>
      appendOwnerInstruction({ ...rule, replaces: timed.id })
    ).toThrow("changed");
    expect(
      appendOwnerInstruction({ ...rule, replaces: updated.id, until: "never" })
        .until
    ).toBeUndefined();
  });
});

describe("alert edits", () => {
  test("editing and restoring an exact alert keeps its server-side filter", () => {
    const args = {
      said,
      scope: "all",
      effect: "alert" as const,
      text: "Package arrivals",
    };
    const original = appendOwnerInstruction({
      ...args,
      alert: { filter: { person: "person:shop" } },
    });
    const edited = appendOwnerInstruction({
      ...args,
      text: "Packages",
      replaces: original.id,
    });
    expect(edited.effect).toStrictEqual(original.effect);
    const reworded = appendOwnerInstruction({
      said,
      scope: "packages",
      text: "Watch for deliveries",
      replaces: edited.id,
    });
    expect(reworded.effect).toStrictEqual(original.effect);
    const restored = appendOwnerInstruction({
      ...args,
      replaces: reworded.id,
      restore: original.id,
    });
    expect(restored.effect).toStrictEqual(original.effect);
    expect(() => appendOwnerInstruction(args)).toThrow("filter");
  });
});

// Regression (owner-requests audit #8, #9): a `batch` or `later` line's timing is the structured fields its writer read
// from his words, in any language, never a regex on them.
test("a batch or later line keeps its times and home; a batch naming none is one daily bundle; timing on another effect is refused", () => {
  const base = { said: "made up", scope: "all" };
  expect(
    appendOwnerInstruction({
      ...base,
      effect: "batch",
      text: "Regroupe mes cartes à 9h et 18h",
      times: ["09:00", "18:00"],
    }).effect
  ).toEqual({ about: "all", kind: "batch", times: ["09:00", "18:00"] });
  expect(
    appendOwnerInstruction({ ...base, effect: "batch", text: "Group into one" })
      .effect?.times
  ).toEqual(["09:00"]);
  expect(
    appendOwnerInstruction({
      ...base,
      effect: "later",
      home: true,
      text: "Quand je rentre",
    }).effect
  ).toEqual({ about: "all", home: true, kind: "later" });
  // An edit restating the effect without timing keeps the line's own; one naming timing replaces it whole.
  const twice = appendOwnerInstruction({
    ...base,
    effect: "batch",
    text: "Twice a day",
    times: ["08:00", "17:30"],
  });
  expect(
    appendOwnerInstruction({
      ...base,
      effect: "batch",
      replaces: twice.id,
      text: "Twice a day, on everything",
    }).effect?.times
  ).toEqual(["08:00", "17:30"]);
  const home = appendOwnerInstruction({
    ...base,
    effect: "later",
    home: true,
    text: "When I'm home",
  });
  expect(
    appendOwnerInstruction({
      ...base,
      effect: "later",
      replaces: home.id,
      text: "Tonight instead",
      times: ["20:00"],
    }).effect
  ).toEqual({ about: "all", kind: "later", times: ["20:00"] });
  expect(() =>
    appendOwnerInstruction({
      ...base,
      effect: "quiet",
      text: "quiet",
      times: ["09:00"],
    })
  ).toThrow();
  expect(() =>
    appendOwnerInstruction({
      ...base,
      effect: "batch",
      text: "at 9",
      times: ["9:00"],
    })
  ).toThrow();
});

test("voice preferences never evaluate or close matters, while normal controls and ordinary instructions keep working", async () => {
  const { file, id } = openMatterIn("Order tea from the supplier");
  const fail = (name: string) =>
    mock(() => {
      throw new Error(`unexpected ${name} call`);
    });
  const readOpen = fail("readOpen");
  const match = fail("match");
  const dismiss = fail("dismiss");
  const neverOps = { dismiss, match, readOpen };

  // Intact adoption, edit, and restore for Personality.
  const prior = appendOwnerInstruction({
    said: "Be direct and warm.",
    scope: "My tone",
    text: "Be direct and warm.",
  });
  const adopted = await applyInstruction(
    {
      replaces: prior.id,
      said: prior.said,
      scope: "Life personality",
      text: prior.text,
    },
    neverOps
  );
  expect(adopted.closed).toEqual([]);
  const editedPersonality = await applyInstruction(
    {
      replaces: adopted.line.id,
      said: "Be concise too.",
      scope: "Life personality",
      text: "Be direct, warm, and concise.",
    },
    neverOps
  );
  expect(editedPersonality.closed).toEqual([]);
  const restoredPersonality = await applyInstruction(
    {
      replaces: editedPersonality.line.id,
      restore: adopted.line.id,
      said: "Go back to the previous tone.",
      scope: "Life personality",
      text: adopted.line.text,
    },
    neverOps
  );
  expect(restoredPersonality.closed).toEqual([]);

  // Create, edit, end, and restore for Reply format.
  const format = await applyInstruction(
    {
      said: "Use short paragraphs.",
      scope: "Life reply format",
      text: "Use short paragraphs.",
    },
    neverOps
  );
  expect(format.closed).toEqual([]);
  const editedFormat = await applyInstruction(
    {
      replaces: format.line.id,
      said: "Use bullet points.",
      scope: "Life reply format",
      text: "Use bullet points.",
    },
    neverOps
  );
  expect(editedFormat.closed).toEqual([]);
  const endedFormat = await applyInstruction(
    {
      replaces: editedFormat.line.id,
      said: "Reset reply format.",
      scope: "Life reply format",
      text: editedFormat.line.text,
      until: "now",
    },
    neverOps
  );
  expect(endedFormat.closed).toEqual([]);
  const restoredFormat = await applyInstruction(
    {
      replaces: endedFormat.line.id,
      restore: format.line.id,
      said: "Restore short paragraphs.",
      scope: "Life reply format",
      text: format.line.text,
    },
    neverOps
  );
  expect(restoredFormat.closed).toEqual([]);

  // Normal scoped control still saves without evaluating matters.
  const control = await applyInstruction(
    {
      effect: "quiet",
      said: "Keep Sam quiet",
      scope: "person:sam",
      text: "Keep Sam quiet",
    },
    neverOps
  );
  expect(control.closed).toEqual([]);
  expect(control.line.effect).toEqual({ about: "person:sam", kind: "quiet" });

  expect(readOpen).not.toHaveBeenCalled();
  expect(match).not.toHaveBeenCalled();
  expect(dismiss).not.toHaveBeenCalled();
  expect(
    readUnmergedMatters(NO_DELETIONS, file).find((m) => m.id === id)?.lifecycle
  ).toBe("open");

  // Ordinary standing instruction still evaluates and closes matching open work.
  const ordinary = await applyInstruction(
    {
      said,
      scope: "the supplier's orders",
      text: "Supplier orders: nothing",
    },
    {
      ...matterOpsOf(undefined, file),
      match: (_r, live) => Promise.resolve([...live]),
    }
  );
  expect(ordinary.closed.map((c) => c.id)).toEqual([id]);
  expect(
    readUnmergedMatters(NO_DELETIONS, file).find((m) => m.id === id)?.closed
      ?.ending
  ).toBe("dropped");
});

// Regression (#2553): applying a broader grant surfaces narrower standing restraints that `decidingOf` keeps in force.
test("broader grant surfaces standing narrower restraints without lifting them", async () => {
  const { file } = openMatterIn("Garage roof");
  const ops = {
    ...matterOpsOf(undefined, file),
    match: () => Promise.resolve([]),
  };
  const ana = appendOwnerInstruction({
    about: "person:ana",
    effect: "private",
    said: "Keep Ana private",
    scope: "person:ana",
    text: "Keep Ana private",
  });
  const bo = appendOwnerInstruction({
    about: "person:bo",
    effect: "private",
    said: "Keep Bo private",
    scope: "person:bo",
    text: "Keep Bo private",
  });
  // A lifted narrower restraint (superseded by a newer grant on the same person) must NOT be surfaced.
  const liftedOld = appendOwnerInstruction({
    about: "person:sam",
    effect: "private",
    said: "Keep Sam private",
    scope: "person:sam",
    text: "Keep Sam private",
  });
  appendOwnerInstruction({
    about: "person:sam",
    effect: "offer",
    replaces: liftedOld.id,
    said: "Show Sam again",
    scope: "person:sam",
    text: "Show Sam again",
  });

  const broad = await applyInstruction(
    {
      about: "project:garage",
      effect: "offer",
      said: "Show garage project matters",
      scope: "project:garage",
      text: "Show garage project matters",
    },
    ops
  );
  expect(
    broad.standingRestraints?.map((r) => [r.id, r.about, r.effect])
  ).toEqual([
    [ana.id, "person:ana", "private"],
    [bo.id, "person:bo", "private"],
  ]);

  // Applying a refusal itself (or a grant with no standing narrower restraints) omits standingRestraints.
  const quiet = await applyInstruction(
    {
      about: "all",
      effect: "quiet",
      said: "Quiet on everything",
      scope: "all",
      text: "Quiet on everything",
    },
    ops
  );
  expect(quiet.standingRestraints).toBeUndefined();
});

// Regression (#2553): a `matter:` refusal on an unrelated matter is NOT surfaced for a non-`all` grant.
test("unrelated matter refusal is not surfaced for a scoped grant, while a matching matter refusal is", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-apply-instruction-matters-"));
  dirs.push(dir);
  const file = join(dir, "matter-log.jsonl");
  const garageMatterId = "matter_000000002551";
  const kitchenMatterId = "matter_000000002552";
  seedMatterEvents(
    [
      {
        at: "2026-12-01T09:00:00Z",
        goal: "Repair garage door",
        id: garageMatterId,
        impact: "low",
        matterKey: "garage-door",
        people: ["person:ana"],
        primary: {
          at: "2026-12-01T08:00:00Z",
          channel: "whatsapp",
          ref: "msg:whatsapp|m1",
        },
        projects: ["garage"],
        steps: [{ kind: "to_do", ref: "obs_000000000001" }],
        title: "Garage door",
      },
      {
        at: "2026-12-01T09:00:00Z",
        goal: "Paint kitchen wall",
        id: kitchenMatterId,
        impact: "low",
        matterKey: "kitchen-wall",
        people: ["person:bo"],
        primary: {
          at: "2026-12-01T08:00:00Z",
          channel: "mail",
          ref: "msg:mail|m2",
        },
        projects: ["kitchen"],
        steps: [{ kind: "to_do", ref: "obs_000000000002" }],
        title: "Kitchen wall",
      },
    ],
    file
  );
  const ops = {
    ...matterOpsOf(undefined, file),
    match: () => Promise.resolve([]),
  };

  const garageRefusal = appendOwnerInstruction({
    about: `matter:${garageMatterId}`,
    effect: "private",
    said: "Keep garage door private",
    scope: `matter:${garageMatterId}`,
    text: "Keep garage door private",
  });
  const kitchenRefusal = appendOwnerInstruction({
    about: `matter:${kitchenMatterId}`,
    effect: "private",
    said: "Keep kitchen wall private",
    scope: `matter:${kitchenMatterId}`,
    text: "Keep kitchen wall private",
  });

  // Grant on `project:garage` surfaces only the garage matter refusal, not the unrelated kitchen matter refusal.
  const projectGrant = await applyInstruction(
    {
      about: "project:garage",
      effect: "offer",
      said: "Show garage project matters",
      scope: "project:garage",
      text: "Show garage project matters",
    },
    ops
  );
  expect(projectGrant.standingRestraints?.map((r) => r.id)).toEqual([
    garageRefusal.id,
  ]);

  // Grant on `person:bo` surfaces only the kitchen matter refusal (involves person:bo).
  const personGrant = await applyInstruction(
    {
      about: "person:bo",
      effect: "offer",
      said: "Show Bo matters",
      scope: "person:bo",
      text: "Show Bo matters",
    },
    ops
  );
  expect(personGrant.standingRestraints?.map((r) => r.id)).toEqual([
    kitchenRefusal.id,
  ]);

  // Grant on `channel:whatsapp` surfaces only the garage matter refusal (primary.channel is whatsapp).
  const channelGrant = await applyInstruction(
    {
      about: "channel:whatsapp",
      effect: "offer",
      said: "Show WhatsApp matters",
      scope: "channel:whatsapp",
      text: "Show WhatsApp matters",
    },
    ops
  );
  expect(channelGrant.standingRestraints?.map((r) => r.id)).toEqual([
    garageRefusal.id,
  ]);

  // Grant on `all` surfaces both matter refusals.
  const allGrant = await applyInstruction(
    {
      about: "all",
      effect: "offer",
      said: "Show everything",
      scope: "all",
      text: "Show everything",
    },
    ops
  );
  expect(allGrant.standingRestraints?.map((r) => r.id)).toEqual([
    garageRefusal.id,
    kitchenRefusal.id,
  ]);
});

test("a model pause leaves the original work due without spending a try", async () => {
  const paused = Object.assign(new Error("waiting"), { name: "model_paused" });
  const { file, id } = openMatterIn("Restock cups");
  const ops = matterOpsOf(undefined, file);
  const result = await applyInstruction(
    { said, scope: "supplier orders", text: said },
    { ...ops, match: () => Promise.reject(paused) }
  );
  expect(result.matchingPaused).toBe(true);
  expect(instructionsNow()).toHaveLength(1);
  await expect(
    retryPausedRules({ ...ops, match: () => Promise.reject(paused) })
  ).rejects.toBe(paused);
  await retryPausedRules({
    ...ops,
    match: (_r, live) => Promise.resolve([...live]),
  });
  expect(
    readUnmergedMatters(NO_DELETIONS, file).find((m) => m.id === id)?.closed
      ?.ending
  ).toBe("dropped");
});

test("a paused instruction ended before retry never closes anything", async () => {
  const { file } = openMatterIn("Restock cups");
  const ops = matterOpsOf(undefined, file);
  const rule = { said, scope: "supplier orders", text: said };
  const paused = Object.assign(new Error("waiting"), { name: "model_paused" });
  const { line } = await applyInstruction(rule, {
    ...ops,
    match: () => Promise.reject(paused),
  });
  await applyInstruction({ ...rule, replaces: line.id, until: "now" }, ops);
  const match = mock(() => Promise.resolve([]));
  await retryPausedRules({ ...ops, match });
  expect(match).not.toHaveBeenCalled();
  expect(readUnmergedMatters(NO_DELETIONS, file)[0]?.lifecycle).toBe("open");
});
