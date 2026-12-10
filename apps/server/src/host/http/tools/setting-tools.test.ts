import { afterEach, expect, test } from "bun:test";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { insideDataTagOf } from "../../../core/data-tag";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../../core/settings";
import {
  RESOURCE,
  rpc,
  token,
} from "../../../test-data/connector/mcp-test-harness";
import { buildServer } from "../mcp";

// His settings through the connector (`read_settings`, `change_setting`): his tap, his words, his "Are you sure?", and
// an agent's token refused. The gate's own rules are `settings-gate.test.ts`'s.

const BEFORE = readSettings();
afterEach(() => {
  writeSettings(SETTINGS, BEFORE);
});

const his = () => token({ agent: undefined, client_id: "phone", phone: true });
const call = async (bearer: string, name: string, args: object) => {
  const { json } = await rpc(bearer, "tools/call", { arguments: args, name });
  return {
    isError: json.result.isError as boolean,
    text: json.result.content[0].text as string,
  };
};

test("his tap changes a setting, his yes only from his tap; an empty change and an agent's token are refused", async () => {
  const read = JSON.parse((await call(await his(), "read_settings", {})).text);
  expect(
    read.settings.some((s: { key: string }) => s.key === "budget.monthlyUsd")
  ).toBe(true);
  // A reset of a set one whose default is live asks his yes: the read says which.
  expect(
    read.settings.some((s: { hasLiveDefault?: boolean }) => s.hasLiveDefault)
  ).toBe(true);

  const tapped = await call(await his(), "change_setting", {
    changes: [{ key: "budget.monthlyUsd", value: 40 }],
  });
  expect(tapped.isError).toBe(false);
  expect(readSettings().budget?.monthlyUsd).toBe(40);

  // `confirmed` is his tap's "Are you sure?": with words of his it is no yes.
  const worded = await call(await his(), "change_setting", {
    changes: [{ key: "backfillFrom", value: "2021-03-04" }],
    confirmed: true,
    said: "start from March 2021",
  });
  expect([worded.isError, worded.text]).toEqual([
    true,
    expect.stringContaining('"Are you sure?"'),
  ]);
  const yes = await call(await his(), "change_setting", {
    changes: [{ key: "backfillFrom", value: "2021-03-04" }],
    confirmed: true,
  });
  expect(yes.isError).toBe(false);
  expect(readSettings().backfillFrom).toBe("2021-03-04");

  const empty = await call(await his(), "change_setting", { changes: [] });
  expect([empty.isError, empty.text]).toEqual([
    true,
    expect.stringContaining("name a setting"),
  ]);
  const agent = await call(await token(), "change_setting", {
    changes: [{ key: "budget.monthlyUsd", value: 50 }],
  });
  expect(agent.isError).toBe(true);
  expect(readSettings().budget?.monthlyUsd).toBe(40);
});

test("settings-reads-budget: read_settings stays under the reads server's 30 KB budget by omitting info unless key is given, while connector keeps info, profile and agentPostRepos", async () => {
  setSettings({ desk: { agentPostRepos: ["acme/site"], runtimes: {} } });
  const connectorRead = JSON.parse(
    (await call(await his(), "read_settings", {})).text
  );
  expect(connectorRead.profile).toMatchObject({
    about: "The owner, in tests.",
    called: "Test",
    goals: [{ number: 1, projects: [], text: "Be well." }],
    languages: [],
    mayKeep: null,
  });
  expect(connectorRead.agentPostRepos).toEqual(["acme/site"]);
  expect(connectorRead.settings[0].info).toBeDefined();

  const reads = createMcpHandler(() => buildServer("reads").mcp);
  const callReads = async (args: object) => {
    const res = await reads.fetch(
      new Request(RESOURCE, {
        body: JSON.stringify({
          id: 1,
          jsonrpc: "2.0",
          method: "tools/call",
          params: { arguments: args, name: "read_settings" },
        }),
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        method: "POST",
      })
    );
    const body = await res.text();
    const data = body.split("\n").find((l) => l.startsWith("data:"));
    const json = JSON.parse(data ? data.slice(5) : body);
    return insideDataTagOf(json.result.content[0].text as string);
  };
  const wholeText = await callReads({});
  expect(wholeText.length).toBeLessThanOrEqual(30_000);
  const whole = JSON.parse(wholeText);
  expect(whole.cut).toBeUndefined();
  expect(whole.profile).toBeUndefined();
  expect(whole.agentPostRepos).toEqual(["acme/site"]);
  expect(
    whole.settings.every((s: { info?: unknown }) => s.info === undefined)
  ).toBe(true);

  const profileSection = JSON.parse(await callReads({ section: "profile" }));
  expect(profileSection.profile.called).toBe("Test");

  const one = JSON.parse(await callReads({ key: "budget.monthlyUsd" }));
  expect(one.settings[0].info?.title).toBe("Monthly limit");
});

test("settings-non-phone-cannot-confirm: only verified phone tokens may omit words or assert confirmation", async () => {
  const external = await token({ agent: undefined, client_id: "phone" });
  for (const args of [
    { changes: [{ key: "budget.monthlyUsd", value: 40 }] },
    {
      changes: [{ key: "backfillFrom", value: "2021-03-04" }],
      confirmed: true,
    },
    {
      changes: [{ key: "backfillFrom", value: "2021-03-04" }],
      confirmed: true,
      said: "read from March",
    },
  ]) {
    // biome-ignore lint/performance/noAwaitInLoops: each rejected write must leave the shared settings unchanged
    const result = await call(external, "change_setting", args);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("phone");
  }
  expect(
    (
      await call(external, "change_setting", {
        changes: [{ key: "budget.monthlyUsd", value: 40 }],
        said: "set my monthly limit",
      })
    ).isError
  ).toBe(false);
});
