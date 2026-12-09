import { afterEach, expect, test } from "bun:test";
import {
  readSettings,
  rereadSettings,
  SETTINGS,
  writeSettings,
} from "../../../core/settings";
import { rpc, token } from "../../../test-data/connector/mcp-test-harness";

// His settings through the connector (`read_settings`, `change_setting`): his tap, his words, his "Are you sure?", and
// an agent's token refused. The gate's own rules are `settings-gate.test.ts`'s.

const BEFORE = readSettings();
afterEach(() => {
  writeSettings(SETTINGS, BEFORE);
  rereadSettings();
});

const his = () => token({ agent: undefined, client_id: "phone" });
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
