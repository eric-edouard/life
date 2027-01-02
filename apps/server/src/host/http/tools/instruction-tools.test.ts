import { afterEach, describe, expect, test as it, spyOn } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";

import { z } from "zod";

import { appendJsonl } from "../../../core/jsonl";
import {
  deletionsNow,
  readCorrections,
} from "../../../memory/corrections/corrections";
import { isGone } from "../../../memory/corrections/deletions";
import { applyInstruction } from "../../../memory/matters/apply-instruction";
import {
  INSTRUCTIONS,
  instructionsNow,
  readInstructions,
  standingInstructionsFor,
} from "../../../memory/matters/instructions";
import { matterOpsOf } from "../../../memory/matters/matter-controls";
import { readUnmergedMatters } from "../../../memory/matters/matter-index-reads";
import {
  CORRECTIONS,
  LEARNED_SKILLS,
  MATTER_LOG,
} from "../../../memory/store/memory-paths";
import { LearnedSkillEvent } from "../../../records/learned-skill";
import { rpc, token } from "../../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../../test-data/connector/wire-fixture";
import { madeBy } from "../../../test-data/record-fixtures";
import type { MatterSeed } from "../../../test-data/test-matters";
import { seedMatterEvents } from "../../../test-data/test-matters";
import { isOwnerWriteOf } from "../../cli";
import { runCommander } from "../../commands/cli-output";
import { buildInstructionsCommand } from "../../commands/instructions-command";

// His instructions through the connector (`read_instructions`, `apply_owner_instruction`) and the terminal
// (`bun life instructions`). Made-up people and words; scopes no open matter falls under, so no model is asked.

afterEach(() => {
  rmSync(LEARNED_SKILLS, { force: true });
  rmSync(INSTRUCTIONS, { force: true });
  rmSync(CORRECTIONS, { force: true });
  rmSync(MATTER_LOG, { force: true });
});

const Line = z
  .object({
    at: z.string().optional(),
    deciding: z.boolean().optional(),
    id: z.string(),
    label: z.string().optional(),
    name: z.string().optional(),
    overriddenFor: z
      .array(z.object({ name: z.string(), scope: z.string() }))
      .optional(),
    replacedBy: z.string().optional(),
    restoreTarget: z.string().optional(),
    said: z.string().optional(),
    scope: z.string().optional(),
    text: z.string().optional(),
    until: z.string().optional(),
    via: z.string().optional(),
  })
  .loose();
const Added = z.object({ line: Line }).loose();
const DefaultRow = z
  .object({
    choices: z.array(
      z.object({ effect: z.string().nullable(), label: z.string() }).loose()
    ),
    effect: z.string().nullable(),
    family: z.string(),
    line: z.string().optional(),
  })
  .loose();
const PreferenceRow = z
  .object({
    current: z.string(),
    defaultText: z.string(),
    scope: z.string(),
  })
  .loose();
const ReadView = z
  .object({
    defaults: z.array(DefaultRow),
    groups: z.array(
      z.object({ lines: z.array(Line), title: z.string() }).loose()
    ),
    history: z.array(Line).optional(),
    preferences: z.array(PreferenceRow),
  })
  .loose();
const DeletePreview = z
  .object({
    confirm: z.string(),
    refs: z.array(z.object({ id: z.string(), kind: z.string() }).loose()),
  })
  .loose();
const DeleteDone = z.object({ refs: z.array(z.string()) }).loose();
const RpcToolResult = z.object({
  result: z.object({
    content: z.array(z.object({ text: z.string() })).min(1),
    isError: z.boolean().default(false),
  }),
});
const parseJson = (text: string): unknown => JSON.parse(text);

/** An open matter of `title`, as the observer would write it. */
const matterOf = (title: string): MatterSeed => ({
  at: "2026-12-01T09:00:00Z",
  goal: `${title} is done`,
  id: "matter_000000001001",
  impact: "low",
  matterKey: "m-1",
  primary: { at: "2026-12-01T08:00:00Z", ref: "msg:mail|m1" },
  steps: [{ kind: "to_do", ref: "obs_000000000001" }],
  title,
});

const his = () => token({ agent: undefined, client_id: "phone", phone: true });
const call = async (bearer: string, name: string, args: object) => {
  const raw: unknown = (
    await rpc(bearer, "tools/call", { arguments: args, name })
  ).json;
  const { result } = RpcToolResult.parse(raw);
  const first = result.content[0];
  if (first === undefined) {
    throw new Error("expected tool content");
  }
  return { isError: result.isError, text: first.text };
};
const read = async (args: object = {}) =>
  ReadView.parse(
    parseJson((await call(await his(), "read_instructions", args)).text)
  );

/** `bun life instructions …` as a shell runs it: its exit code and what it printed. */
async function cli(
  ...args: string[]
): Promise<{ code: number; json: unknown }> {
  const out = spyOn(console, "log").mockImplementation(() => undefined);
  const err = spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const code = await runCommander(buildInstructionsCommand, args);
    const printed = out.mock.calls.map((c) => String(c[0])).join("\n");
    return { code, json: printed ? parseJson(printed) : undefined };
  } finally {
    out.mockRestore();
    err.mockRestore();
  }
}

it("his tap records a line through the connector, an agent's token is refused, and the read groups and labels it", async () => {
  const tapped = await call(await his(), "apply_owner_instruction", {
    effect: "interrupt",
    said: "Test Ana: interrupt me",
    scope: "person:test-ana",
    text: "Test Ana: interrupt me",
    via: "tap",
  });
  expect(tapped.isError).toBe(false);
  const refused = await call(await token(), "apply_owner_instruction", {
    said: "x",
    scope: "all",
    text: "x",
  });
  expect(refused.isError).toBe(true);
  await call(await his(), "apply_owner_instruction", {
    effect: "quiet",
    said: "Keep quiet this week",
    scope: "all",
    text: "Keep quiet",
  });
  const { groups } = await read();
  expect(groups.map((g) => [g.title, g.lines.map((l) => l.label)])).toEqual([
    ["Everything", ["Limit interruptions"]],
    ["People and organizations", ["Interrupt me"]],
  ]);
  const person = groups[1]?.lines[0];
  // The later broader "quiet" stands beside it and a refusal beats a grant (`effectOf`): Test Ana's line does not hold,
  // and "quiet" is not overridden for her.
  expect([person?.name, person?.via, person?.deciding]).toEqual([
    "Test Ana",
    "tap",
    false,
  ]);
  expect(groups[0]?.lines[0]?.overriddenFor).toBeUndefined();
});

const writePreference: (
  text: string,
  extra?: object
) => Promise<string> = async (
  text: string,
  extra: object = {}
): Promise<string> => {
  const reply = await call(await his(), "apply_owner_instruction", {
    said: text,
    scope: "everything",
    text,
    via: "tap",
    ...extra,
  });
  if (reply.isError) {
    throw new TypeError(reply.text);
  }
  return Added.parse(parseJson(reply.text)).line.id;
};

it("what Life understood is kept while its words stand, dropped when they change, and read back", async () => {
  const understood = "Quiet from goblin until castle.";
  const text = "When I say goblin, no notifications until I say castle";
  const understoodNow = (of: string) =>
    instructionsNow().find((i) => i.id === of)?.understood;
  const id = await writePreference(text, { understood });
  expect(JSON.stringify(await read())).toContain(understood);
  const same = await writePreference(text, { replaces: id });
  expect(understoodNow(same)).toBe(understood);
  const other = await writePreference("When I say goblin, only the wedding", {
    replaces: same,
  });
  expect(instructionsNow().map((i) => i.id)).toContain(other);
  expect(understoodNow(other)).toBeUndefined();
});

it("what Life understood goes when only the expiry or the control changes, and stays when the line just ends", async () => {
  const text = "Keep quiet";
  const held = {
    effect: "quiet",
    scope: "all",
    understood: "Quiet until Friday.",
    until: "2099-12-04T22:00:00Z",
  };
  const save = (extra: object) =>
    writePreference(text, { ...held, understood: undefined, ...extra });
  const understoodOf = (id: string) =>
    readInstructions().find((i) => i.id === id)?.understood;
  const first = await writePreference(text, held);
  // The same instant spelled another way is no change.
  const same = await save({
    replaces: first,
    until: "2099-12-04T22:00:00.000Z",
  });
  expect(understoodOf(same)).toBe(held.understood);
  const ended = await save({ replaces: same, until: "now" });
  expect(understoodOf(ended)).toBe(held.understood);
  for (const change of [
    { until: "2099-12-11T22:00:00Z" },
    { until: "never" },
    { effect: "interrupt" },
  ]) {
    const id = await writePreference(text, held);
    expect(
      understoodOf(await save({ replaces: id, ...change }))
    ).toBeUndefined();
  }
  const id = await writePreference(text, held);
  const again = await save({
    replaces: id,
    understood: "Quiet for a week more.",
    until: "2099-12-11T22:00:00Z",
  });
  expect(understoodOf(again)).toBe("Quiet for a week more.");
});

it("what Life understood comes back with a line he ended and restores, unless it told of an expiry that is gone", async () => {
  const restoredOf = async (until?: string) => {
    const line = { effect: "quiet", scope: "all" };
    const text = "Keep quiet";
    const id = await writePreference(text, {
      ...line,
      understood: "Quiet while it stands.",
      ...(until !== undefined && { until }),
    });
    const ended = await writePreference(text, {
      ...line,
      replaces: id,
      until: "now",
    });
    const back = await writePreference(text, {
      ...line,
      replaces: ended,
      restore: ended,
      until: "never",
    });
    return readInstructions().find((i) => i.id === back)?.understood;
  };
  expect(await restoredOf()).toBe("Quiet while it stands.");
  expect(await restoredOf("2099-12-04T22:00:00Z")).toBeUndefined();
});

it("the read lists his default on Everything; a pick replaces the line, the default's ends it with no model asked", async () => {
  const rows = async () => (await read()).defaults;
  expect(
    (await rows()).map((r) => [
      r.family,
      r.effect,
      r.choices.filter((c) => c.effect === null).map((c) => c.label),
    ])
  ).toEqual([["loudness", null, ["Normal"]]]);
  await writePreference("Keep quiet", {
    scope: "all",
    effect: "quiet",
    until: "2099-12-01T22:00:00Z",
  });
  const [quiet] = await rows();
  expect(quiet?.effect).toBe("quiet");
  await writePreference("Interrupt me", {
    scope: "all",
    effect: "interrupt",
    replaces: quiet?.line,
    until: "never",
  });
  const [interrupt] = await rows();
  expect(interrupt?.effect).toBe("interrupt");
  expect(instructionsNow(new Date("2100-01-01"))[0]?.id).toBe(interrupt?.line);
  // Normal: the line ends now; ending one runs no model (`applyInstruction`'s matcher is never asked).
  let asked = 0;
  await applyInstruction(
    {
      effect: "interrupt",
      replaces: interrupt?.line,
      said: "Normal",
      scope: "all",
      text: "Normal",
      until: new Date().toISOString(),
      via: "tap",
    },
    {
      ...matterOpsOf(),
      match: () => {
        asked += 1;
        return Promise.resolve([]);
      },
    }
  );
  expect([(await rows())[0]?.effect, (await rows())[0]?.line, asked]).toEqual([
    null,
    undefined,
    0,
  ]);
});

it("a later narrower line overrides a broader one for its scope, and History keeps what it replaced", async () => {
  await cli(
    "add",
    "--scope",
    "all",
    "--effect",
    "quiet",
    "--text",
    "Keep quiet",
    "--said",
    "Keep quiet"
  );
  const ana = await cli(
    "add",
    "--scope",
    "person:test-ana",
    "--effect",
    "interrupt",
    "--text",
    "Interrupt me about Test Ana",
    "--said",
    "Interrupt me about Test Ana"
  );
  const anaId = Added.parse(ana.json).line.id;
  const all = (await read()).groups[0]?.lines[0];
  expect([all?.deciding, all?.overriddenFor]).toEqual([
    true,
    [{ name: "Test Ana", scope: "person:test-ana" }],
  ]);
  const replaced = await cli(
    "replace",
    anaId,
    "--text",
    "Interrupt me about Test Ana, always",
    "--said",
    "Always"
  );
  const replacedLine = Added.parse(replaced.json).line;
  expect(replacedLine).toMatchObject({
    effect: { about: "person:test-ana", kind: "interrupt" },
    replaces: anaId,
    scope: "person:test-ana",
  });
  const withHistory = await read({ history: true });
  // The phone's Instructions page decodes this (Kit's `InstructionsView`); its version digests ids made now, so it is pinned.
  expectWire(
    "read_instructions",
    { ...withHistory, version: "0123456789abcdef" },
    true
  );
  const history = withHistory.history ?? [];
  expect(history.map((l) => l.id)).toEqual([anaId]);
  expect(history[0]?.replacedBy).toBe(replacedLine.id);
  // End: neither holds, both in History.
  await cli("end", replacedLine.id, "--said", "Stop that");
  expect(
    (await read({ history: true, limit: 1, cursor: "1" })).history
  ).toStrictEqual((await read({ history: true })).history?.slice(1, 2));
  expect(instructionsNow().map((i) => i.scope)).toEqual(["all"]);
  expect((await cli("add", "--scope", "all")).code).toBe(2);
  // His later `direct` on Test Ana does not mean `interrupt`, so his `quiet` on all stays un-overridden for her.
  const direct = await cli(
    "add",
    "--scope",
    "person:test-ana",
    "--effect",
    "direct",
    "--text",
    "Answer Test Ana directly",
    "--said",
    "Answer Test Ana directly"
  );
  const quiet = (await read()).groups[0]?.lines[0];
  expect(quiet?.overriddenFor).toBeUndefined();
  await cli("end", Added.parse(direct.json).line.id, "--said", "Stop that");
  // A rule added on her page, his words alone, reads by her name there and nowhere by her id.
  const words = await cli(
    "add",
    "--scope",
    "person:test-ana",
    "--text",
    "Write in French",
    "--said",
    "Write in French"
  );
  const { id: wordsId } = Added.parse(words.json).line;
  const named = (await read()).groups
    .flatMap((g) => g.lines)
    .find((l) => l.id === wordsId);
  expect(named).toMatchObject({ name: "Test Ana", scope: "person:test-ana" });
  await cli("end", wordsId, "--said", "Stop that");
  // The verb comes first, where the agent service's refusal and the send guard read it: flags before it write nothing.
  expect(
    (await cli("--said", "x", "--scope", "all", "--text", "x", "add")).code
  ).toBe(2);
  expect(instructionsNow().map((i) => i.scope)).toEqual(["all"]);
});

it("case instruction-delete-by-ref: an instruction is deleted by its id, a preview first, then one `deleted` correction", async () => {
  const added = await cli(
    "add",
    "--scope",
    "person:test-ana",
    "--text",
    "Never bring up the move",
    "--said",
    "Never bring up the move"
  );
  const { id } = Added.parse(added.json).line;
  const preview = DeletePreview.parse(
    (await cli("delete", id, "--said", "Delete that one")).json
  );
  expect(preview.refs).toMatchObject([{ id, kind: "instruction" }]);
  expect(instructionsNow().map((i) => i.id)).toEqual([id]);
  const done = DeleteDone.parse(
    (
      await cli(
        "delete",
        id,
        "--said",
        "Delete that one",
        "--digest",
        preview.confirm
      )
    ).json
  );
  expect(done.refs).toEqual([id]);
  expect(isGone(id, deletionsNow())).toBe(true);
  expect(instructionsNow()).toEqual([]);
  // Gone from History too, and from the connector's read.
  expect(await read({ history: true })).toMatchObject({
    groups: [],
    history: [],
  });
  // The same deletion through the connector: `delete_from_memory` takes the bare id.
  const again = await call(await his(), "delete_from_memory", {
    refs: [id],
    said: "Delete that one",
  });
  const againParsed = DeletePreview.parse(parseJson(again.text));
  // `confirm` is a digest of the made-now id: fixed here so the fixture compares.
  expectWire(
    "delete_from_memory",
    { ...againParsed, confirm: "0123456789abcdef" },
    true
  );
  expect(againParsed.refs[0]?.kind).toBe("instruction");
});

it("case instruction-delete-by-ref: deleting a rule leaves the matters it closed closed, and its lines in words stand together", async () => {
  seedMatterEvents([matterOf("Order tea from the supplier")]);
  const rule = await applyInstruction(
    {
      said: "Ignore supplier orders",
      scope: "supplier orders",
      text: "Supplier orders",
    },
    { ...matterOpsOf(), match: (_r, live) => Promise.resolve([...live]) }
  );
  await applyInstruction(
    {
      said: "Ignore the gym",
      scope: "the gym",
      text: "The gym",
    },
    matterOpsOf()
  );
  const { groups } = await read();
  // Words alone stand together: no code decides between them, every model reads both.
  expect(groups[0]?.lines.map((l) => l.deciding)).toEqual([
    undefined,
    undefined,
  ]);
  const preview = DeletePreview.parse(
    (await cli("delete", rule.line.id, "--said", "Delete that rule")).json
  );
  await cli(
    "delete",
    rule.line.id,
    "--said",
    "Delete that rule",
    "--digest",
    preview.confirm
  );
  const deleted = readCorrections().filter((c) => c.kind === "deleted");
  expect(deleted.map((c) => ("refs" in c ? c.refs : []))).toEqual([
    [rule.line.id],
  ]);
  expect(
    readUnmergedMatters().find((m) => m.title === "Order tea from the supplier")
      ?.closed?.ending
  ).toBe("dropped");
});

it("the terminal's owner writes are refused under the agent service, its reads are not", () => {
  expect(isOwnerWriteOf("ask")).toBe(true);
  expect(
    ["add", "replace", "end", "delete", "convert-v2"].every((v) =>
      isOwnerWriteOf("instructions", v)
    )
  ).toBe(true);
  expect(isOwnerWriteOf("instructions", "list")).toBe(false);
  expect(isOwnerWriteOf("memory", "search")).toBe(false);
});

it("instruction-until-now: until 'now' stamps Life's clock, stores an ISO instant, skips rule matching, and ends the instruction immediately", async () => {
  const added = await call(await his(), "apply_owner_instruction", {
    effect: "quiet",
    said: "Keep quiet",
    scope: "all",
    text: "Keep quiet",
    via: "tap",
  });
  expectWire("apply_owner_instruction", parseJson(added.text), true);
  const liveId = Added.parse(parseJson(added.text)).line.id;
  let asked = 0;
  const ended = await applyInstruction(
    {
      effect: "quiet",
      replaces: liveId,
      said: "Normal",
      scope: "all",
      text: "Normal",
      until: "now",
      via: "tap",
    },
    {
      ...matterOpsOf(),
      match: () => {
        asked += 1;
        return Promise.resolve([]);
      },
    }
  );
  expect(ended.line.until).toBe(ended.line.at);
  expect(ended.line.until).not.toBe("now");
  expect(asked).toBe(0);
  expect(instructionsNow()).toEqual([]);
  // Also accepted directly over the connector's `apply_owner_instruction`.
  const viaConnector = await call(await his(), "apply_owner_instruction", {
    effect: "quiet",
    said: "Stop quiet",
    scope: "all",
    text: "Stop quiet",
    until: "now",
  });
  expect(viaConnector.isError).toBe(false);
  const connectorLine = Added.parse(parseJson(viaConnector.text)).line;
  expect(connectorLine.until).toBe(connectorLine.at);
  expect(instructionsNow()).toEqual([]);
});

it("instruction-tap-requires-phone: an external owner token cannot claim a screen tap", async () => {
  const external = await token({ agent: undefined, client_id: "external" });
  const request = {
    effect: "quiet",
    said: "Keep quiet",
    scope: "all",
    text: "Keep quiet",
    via: "tap",
  };
  const externalReply = await call(
    external,
    "apply_owner_instruction",
    request
  );
  expect(externalReply.isError).toBe(true);
  expect(externalReply.text).toContain("only his phone");
  expect(instructionsNow().length).toBe(0);
  expect(
    (await call(await his(), "apply_owner_instruction", request)).isError
  ).toBe(false);
});

describe("preference controls", () => {
  it("rewording preserves a scoped control until explicitly cleared", async () => {
    const id = await writePreference("No drafts for the shop", {
      effect: "no-drafts",
      about: "person:shop",
      scope: "the shop",
    });
    const replaces = await writePreference("Never draft replies for the shop", {
      replaces: id,
      scope: "the shop",
    });
    expect(instructionsNow()[0]?.effect).toStrictEqual({
      about: "person:shop",
      kind: "no-drafts",
    });
    expect(standingInstructionsFor({ step: "main" }).block).toContain(
      "[no-drafts]"
    );
    await writePreference("Use a formal tone", {
      effect: "none",
      replaces,
      scope: "the shop",
    });
    expect(instructionsNow()[0]?.effect).toBeUndefined();
  });
});
describe("editable preferences", () => {
  it("amend and consolidate through the phone without stacking versions", async () => {
    const brief = await writePreference("Keep it short.");
    const travel = await writePreference("Quote fares in euros.");
    const detail = await writePreference("Explain strategy thoroughly.", {
      scope: "strategy",
    });
    const revised = await writePreference("Be concise.", {
      replaces: brief,
      said: "Use fewer words.",
    });
    const combined = "Be concise except when explaining strategy.";
    const merged = await writePreference(combined, {
      replaces: revised,
      alsoReplaces: [detail],
      said: "Keep both exceptions together.",
    });
    const view = await read({ history: true });
    expect(view.groups[0]?.lines.map((l) => l.id)).toStrictEqual([
      travel,
      merged,
    ]);
    expect((view.history ?? []).map((l) => l.restoreTarget)).toStrictEqual([
      merged,
      merged,
      merged,
    ]);
    expect(view.history?.find((l) => l.id === revised)?.said).toBe(
      "Use fewer words."
    );
    for (const step of ["main", "observer", "agent"] as const) {
      const { block } = standingInstructionsFor({ step });
      expect(block).toContain(combined);
      expect(block).toContain("Quote fares in euros.");
      expect(block).not.toContain("Keep both exceptions together.");
      expect(block).not.toContain("Explain strategy thoroughly.");
    }
    expect(standingInstructionsFor({ step: "main" }).block).toContain(
      "alsoReplaces"
    );
  });
});

describe("preference history", () => {
  it("restores against the last seen revision even after an end", async () => {
    const phone = await his();
    const brief = await writePreference("Keep it short.");
    const travel = await writePreference("Quote fares in euros.");
    const merged = await writePreference("Be concise.", { replaces: brief });
    const restore = { replaces: merged, restore: brief };
    const restored = await writePreference("Keep it short.", restore);
    const stale = await call(phone, "apply_owner_instruction", {
      ...restore,
      said: "Keep it short.",
      scope: "everything",
      text: "Keep it short.",
      via: "tap",
    });
    expect(stale.isError).toBe(true);
    expect(instructionsNow().map((i) => i.id)).toStrictEqual([
      travel,
      restored,
    ]);
    const ended = await writePreference("Keep it short.", {
      replaces: restored,
      until: "now",
    });
    expect(instructionsNow().map((i) => i.id)).toStrictEqual([travel]);
    const revived = await writePreference("Keep it short.", {
      replaces: ended,
      restore: brief,
    });
    expect(instructionsNow().map((i) => i.id)).toStrictEqual([travel, revived]);
  });
});

it("Settings and sessions resolve one voice revision without changing unrelated controls", async () => {
  const { readInForce } = await import("../../../memory/matters/instructions");
  const owner = await his();
  const write = (request: object) =>
    call(owner, "apply_owner_instruction", request);
  const [tone, format] = (await read()).preferences;
  if (tone === undefined || format === undefined) {
    throw new Error("expected tone and format preferences");
  }
  expect(tone.current).toBe(tone.defaultText);
  expect(format.current).toBe(format.defaultText);
  const change = {
    scope: tone.scope,
    said: "Use that voice from now on",
    text: "Speak as a playful teammate who challenges assumptions.",
    via: "tap",
  };
  const id = Added.parse(parseJson((await write(change)).text)).line.id;
  expect((await write(change)).isError).toBe(true);
  expect(
    (await write({ ...change, replaces: id, effect: "quiet", about: "all" }))
      .isError
  ).toBe(true);
  const control = await write({
    said: "Mute all",
    scope: "all",
    effect: "quiet",
    text: "Mute all",
    via: "tap",
  });
  expect(control.isError).toBe(false);
  for (const step of ["agent", "main"] as const) {
    const active = readInForce(step);
    expect(active.split(change.text)).toHaveLength(2);
    expect(active).not.toContain(tone.defaultText);
    expect(active).toContain(format.defaultText);
    expect(active).toContain("Mute all");
  }
  const amended = {
    ...change,
    replaces: id,
    text: `${change.text} Be gentle with bad news.`,
  };
  const next = Added.parse(parseJson((await write(amended)).text)).line.id;
  expect((await write(amended)).isError).toBe(true);
  const view = await read({ history: true });
  expect(view.preferences[0]?.current).toBe(amended.text);
  expect(view.history?.find((entry) => entry.id === id)).toMatchObject({
    id,
    said: change.said,
    text: change.text,
  });
  expect(
    (await write({ ...amended, replaces: next, until: "now" })).isError
  ).toBe(false);
  expect((await read()).preferences[0]).toEqual(tone);
  expect(readInForce("main")).not.toContain(change.text);
  expect(readInForce("main")).toContain("Mute all");
});

it("only the owner's phone can amend situational skills, without changing instructions", async () => {
  const id = "lsk_111111111111";
  const at = "2026-12-01T10:00:00.000Z";
  appendJsonl(LEARNED_SKILLS, LearnedSkillEvent, [
    {
      id,
      at,
      schemaVersion: 1,
      kind: "learned",
      description: "When scheduling",
      reason: "Shorter replies",
      refs: ["dec_111111111111"],
      madeBy,
      text: "Suggest one time.",
    },
  ]);
  const SkillRow = z.object({
    at: z.string(),
    status: z.string(),
    text: z.string(),
  });
  const SkillsView = z.object({ skills: z.array(SkillRow).optional() });
  const SuggestionView = z.object({ suggestion: z.unknown() });
  const phone = await his();
  const readSkill = async () => {
    const parsed = SkillsView.parse(
      JSON.parse(
        (await call(phone, "read_instructions", { history: true })).text
      )
    );
    const first = parsed.skills?.[0];
    if (!first) {
      throw new Error("Expected a learned skill");
    }
    return first;
  };
  const write = (
    bearer: string,
    revision: string,
    kind: string,
    text?: string
  ) =>
    call(bearer, "apply_owner_instruction", {
      via: "tap",
      scope: id,
      said: "Manage skill",
      text: "When scheduling",
      skillChange: { id, revision, kind, text },
    });
  const other = await token({
    agent: undefined,
    client_id: "desktop",
    phone: false,
  });
  expect((await write(other, at, "disabled")).isError).toBeTruthy();
  expect((await readSkill()).at).toBe(at);
  await write(phone, at, "edited", "Offer two times.");
  expect((await readSkill()).text).toBe("Offer two times.");
  expect((await write(phone, at, "removed")).isError).toBeTruthy();
  for (const kind of ["disabled", "enabled", "removed", "enabled"]) {
    await write(phone, (await readSkill()).at, kind);
    expect((await readSkill()).status).toBe(
      kind === "enabled" ? "active" : kind
    );
    const result = await call(phone, "read_instructions", { skill: id });
    expect(
      Boolean(SuggestionView.parse(JSON.parse(result.text)).suggestion)
    ).toBe(kind === "enabled");
  }
  expect(instructionsNow()).toEqual([]);

  // Workers cannot browse arbitrary unscoped learned skills via read_instructions({skill}).
  const agentRead = await call(await token(), "read_instructions", {
    skill: id,
  });
  expect(agentRead.isError).toBe(false);
  expect(SuggestionView.parse(JSON.parse(agentRead.text))).toMatchObject({
    suggestion: null,
  });

  // Corrupt learned-skills.jsonl never breaks read_instructions for the phone.
  writeFileSync(LEARNED_SKILLS, "{corrupt jsonl\n");
  const safeView = await call(phone, "read_instructions", { history: true });
  expect(safeView.isError).toBe(false);
  expect(SkillsView.parse(JSON.parse(safeView.text)).skills).toBeUndefined();

  // Tool help notes that ask-before-send on a person covers their 1:1 chat, not groups containing them (#4220).
  const page = await call(phone, "fetch", {
    id: "ask/apply_owner_instruction",
  });
  expect(page.isError).toBe(false);
  expect(page.text).toContain("1:1 chat, not groups containing them");
});

// Regression (#2553): apply_owner_instruction surfaces standing narrower restraints when a broader grant is applied.
it("apply_owner_instruction returns standingRestraints when a broader grant cannot lift narrower refusals", async () => {
  const bearer = await his();
  const narrow = await call(bearer, "apply_owner_instruction", {
    about: "person:test-ana",
    effect: "no-drafts",
    said: "No drafts for Ana",
    scope: "person:test-ana",
    text: "No drafts for Ana",
  });
  expect(narrow.isError).toBe(false);
  const narrowId = Added.parse(parseJson(narrow.text)).line.id;

  const broad = await call(bearer, "apply_owner_instruction", {
    about: "all",
    effect: "drafts",
    said: "Write drafts for everything",
    scope: "all",
    text: "Write drafts for everything",
  });
  expect(broad.isError).toBe(false);
  const body = z
    .object({
      line: Line,
      standingRestraints: z
        .array(
          z.object({
            about: z.string(),
            effect: z.string(),
            id: z.string(),
            text: z.string(),
          })
        )
        .optional(),
    })
    .loose()
    .parse(parseJson(broad.text));
  expect(body.standingRestraints).toEqual([
    expect.objectContaining({
      about: "person:test-ana",
      effect: "no-drafts",
      id: narrowId,
      text: "No drafts for Ana",
    }),
  ]);
});
