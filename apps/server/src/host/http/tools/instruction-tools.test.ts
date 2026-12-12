import { afterEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import {
  deletionsNow,
  readCorrections,
} from "../../../memory/corrections/corrections";
import { isGone } from "../../../memory/corrections/deletions";
import { applyInstruction } from "../../../memory/ledger/apply-instruction";
import {
  INSTRUCTIONS,
  instructionsNow,
} from "../../../memory/ledger/instructions";
import { matterOpsOf } from "../../../memory/matters/matter-catch";
import { readUnmergedMatters } from "../../../memory/matters/matter-index-reads";
import { CORRECTIONS, MATTER_LOG } from "../../../memory/store/memory-paths";
import { rpc, token } from "../../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../../test-data/connector/wire-fixture";
import type { MatterSeed } from "../../../test-data/test-matters";
import { seedMatterEvents } from "../../../test-data/test-matters";
import { isOwnerWriteOf } from "../../cli";
import { runCommander } from "../../commands/cli-output";
import { buildInstructionsCommand } from "../../commands/instructions-command";

// His instructions through the connector (`read_instructions`, `apply_owner_instruction`) and the terminal
// (`bun life instructions`). Made-up people and words; scopes no open matter falls under, so no model is asked.

afterEach(() => {
  rmSync(INSTRUCTIONS, { force: true });
  rmSync(CORRECTIONS, { force: true });
  rmSync(MATTER_LOG, { force: true });
});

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
  const { json } = await rpc(bearer, "tools/call", { arguments: args, name });
  const text: string = json.result.content[0].text;
  return { isError: json.result.isError as boolean, text };
};
const read = async (args: object = {}) =>
  JSON.parse((await call(await his(), "read_instructions", args)).text);

/** `bun life instructions …` as a shell runs it: its exit code and what it printed. */
async function cli(...args: string[]) {
  const out = spyOn(console, "log").mockImplementation(() => undefined);
  const err = spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const code = await runCommander(buildInstructionsCommand, args);
    const printed = out.mock.calls.map((c) => String(c[0])).join("\n");
    return { code, json: printed ? JSON.parse(printed) : undefined };
  } finally {
    out.mockRestore();
    err.mockRestore();
  }
}

test("his tap records a line through the connector, an agent's token is refused, and the read groups and labels it", async () => {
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
  expect(
    groups.map((g: { lines: { label: string }[]; title: string }) => [
      g.title,
      g.lines.map((l) => l.label),
    ])
  ).toEqual([
    ["Everything", ["Limit interruptions"]],
    ["People and organizations", ["Interrupt me"]],
  ]);
  const [person] = groups[1].lines;
  // The later broader "quiet" stands beside it and a refusal beats a grant (`effectOf`): Test Ana's line does not hold,
  // and "quiet" is not overridden for her.
  expect([person.name, person.via, person.deciding]).toEqual([
    "Test Ana",
    "tap",
    false,
  ]);
  expect(groups[0].lines[0].overriddenFor).toBeUndefined();
});

test("the read lists his two defaults on Everything; a pick replaces the line, the default's ends it with no model asked", async () => {
  interface Row {
    choices: { effect: string | null; label: string }[];
    effect: string | null;
    family: string;
    line?: string;
  }
  const rows = async (): Promise<Row[]> => (await read()).defaults;
  expect(
    (await rows()).map((r) => [
      r.family,
      r.effect,
      r.choices.filter((c) => c.effect === null).map((c) => c.label),
    ])
  ).toEqual([
    ["mode", null, ["Handle it"]],
    ["loudness", null, ["Normal"]],
  ]);
  await call(await his(), "apply_owner_instruction", {
    effect: "quiet",
    said: "Keep quiet",
    scope: "all",
    text: "Keep quiet",
    via: "tap",
  });
  const [, quiet] = await rows();
  expect(quiet?.effect).toBe("quiet");
  // Normal: the line ends now; ending one runs no model (`applyInstruction`'s matcher is never asked).
  let asked = 0;
  await applyInstruction(
    {
      effect: "quiet",
      replaces: quiet?.line,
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
  expect([(await rows())[1]?.effect, (await rows())[1]?.line, asked]).toEqual([
    null,
    undefined,
    0,
  ]);
});

test("a later narrower line overrides a broader one for its scope, and History keeps what it replaced", async () => {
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
  const [all] = (await read()).groups[0].lines;
  expect([all.deciding, all.overriddenFor]).toEqual([
    true,
    [{ name: "Test Ana", scope: "person:test-ana" }],
  ]);
  const replaced = await cli(
    "replace",
    ana.json.line.id,
    "--text",
    "Interrupt me about Test Ana, always",
    "--said",
    "Always"
  );
  expect(replaced.json.line).toMatchObject({
    effect: "interrupt",
    replaces: ana.json.line.id,
    scope: "person:test-ana",
  });
  const withHistory = await read({ history: true });
  // The phone's Instructions page decodes this (Kit's `InstructionsView`); its version digests ids made now, so it is pinned.
  expectWire(
    "read_instructions",
    { ...withHistory, version: "0123456789abcdef" },
    true
  );
  const { history } = withHistory;
  expect(history.map((l: { id: string }) => l.id)).toEqual([ana.json.line.id]);
  expect(history[0].replacedBy).toBe(replaced.json.line.id);
  // End: neither holds, both in History.
  await cli("end", replaced.json.line.id, "--said", "Stop that");
  expect(
    (await read({ history: true, limit: 1, cursor: "1" })).history
  ).toStrictEqual((await read({ history: true })).history.slice(1, 2));
  expect(instructionsNow().map((i) => i.scope)).toEqual(["all"]);
  expect((await cli("add", "--scope", "all")).code).toBe(2);
  // His later `direct` on Test Ana reads as a grant there (`effectOf`): his `quiet` on all is overridden for her.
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
  const [quiet] = (await read()).groups[0].lines;
  expect(quiet.overriddenFor).toEqual([
    { name: "Test Ana", scope: "person:test-ana" },
  ]);
  await cli("end", direct.json.line.id, "--said", "Stop that");
  // The verb comes first, where the agent service's refusal and the send guard read it: flags before it write nothing.
  expect(
    (await cli("--said", "x", "--scope", "all", "--text", "x", "add")).code
  ).toBe(2);
  expect(instructionsNow().map((i) => i.scope)).toEqual(["all"]);
});

test("case instruction-delete-by-ref: an instruction is deleted by its id, a preview first, then one `deleted` correction", async () => {
  const added = await cli(
    "add",
    "--scope",
    "person:test-ana",
    "--text",
    "Never bring up the move",
    "--said",
    "Never bring up the move"
  );
  const { id } = added.json.line;
  const preview = await cli("delete", id, "--said", "Delete that one");
  expect(preview.json.refs).toEqual([
    expect.objectContaining({ id, kind: "instruction" }),
  ]);
  expect(instructionsNow().map((i) => i.id)).toEqual([id]);
  const done = await cli(
    "delete",
    id,
    "--said",
    "Delete that one",
    "--digest",
    preview.json.confirm
  );
  expect(done.json.refs).toEqual([id]);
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
  // `confirm` is a digest of the made-now id: fixed here so the fixture compares.
  expectWire(
    "delete_from_memory",
    { ...JSON.parse(again.text), confirm: "0123456789abcdef" },
    true
  );
  expect(JSON.parse(again.text).refs[0].kind).toBe("instruction");
});

test("case instruction-delete-by-ref: deleting a rule leaves the matters it closed closed, and its suppress lines stand together", async () => {
  seedMatterEvents([matterOf("Order tea from the supplier")]);
  const rule = await applyInstruction(
    {
      effect: "suppress",
      said: "Ignore supplier orders",
      scope: "all",
      text: "Supplier orders",
    },
    { ...matterOpsOf(), match: (_r, live) => Promise.resolve([...live]) }
  );
  await applyInstruction(
    {
      effect: "suppress",
      said: "Ignore the gym",
      scope: "all",
      text: "The gym",
    },
    matterOpsOf()
  );
  const { groups } = await read();
  expect(groups[0].lines.map((l: { deciding: boolean }) => l.deciding)).toEqual(
    [true, true]
  );
  const preview = await cli(
    "delete",
    rule.line.id,
    "--said",
    "Delete that rule"
  );
  await cli(
    "delete",
    rule.line.id,
    "--said",
    "Delete that rule",
    "--digest",
    preview.json.confirm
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

test("the terminal's owner writes are refused under the agent service, its reads are not", () => {
  expect(isOwnerWriteOf("ask")).toBe(true);
  expect(
    ["add", "replace", "end", "delete"].every((v) =>
      isOwnerWriteOf("instructions", v)
    )
  ).toBe(true);
  expect(isOwnerWriteOf("instructions", "list")).toBe(false);
  expect(isOwnerWriteOf("memory", "search")).toBe(false);
});

test("instruction-until-now: until 'now' stamps Life's clock, stores an ISO instant, skips rule matching, and ends the instruction immediately", async () => {
  const added = await call(await his(), "apply_owner_instruction", {
    effect: "quiet",
    said: "Keep quiet",
    scope: "all",
    text: "Keep quiet",
    via: "tap",
  });
  expectWire("apply_owner_instruction", JSON.parse(added.text), true);
  const liveId = JSON.parse(added.text).line.id as string;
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
  const connectorLine = JSON.parse(viaConnector.text).line;
  expect(connectorLine.until).toBe(connectorLine.at);
  expect(instructionsNow()).toEqual([]);
});

test("instruction-tap-requires-phone: an external owner token cannot claim a screen tap", async () => {
  const external = await token({ agent: undefined, client_id: "external" });
  const request = {
    effect: "quiet",
    said: "Keep quiet",
    scope: "all",
    text: "Keep quiet",
    via: "tap",
  };
  expect(
    await call(external, "apply_owner_instruction", request)
  ).toMatchObject({
    isError: true,
    text: expect.stringContaining("only his phone"),
  });
  expect(instructionsNow().length).toBe(0);
  expect(
    (await call(await his(), "apply_owner_instruction", request)).isError
  ).toBe(false);
});
