import { afterEach, expect, test } from "bun:test";

import { rowsOf } from "../../core/jsonl";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import { OwnerChange } from "../../records/owner-change";
import { OWNER_CHANGES } from "../settings/owner-changes";
import { connect } from "./tailscale";

const before = readSettings();
afterEach(() => writeSettings(SETTINGS, before));
test("settings-setup-cli-owner-gates: connect refuses paused connector before Tailscale and records only an adopted origin", async () => {
  const calls: string[][] = [];
  const run = (args: string[]) => {
    calls.push(args);
    return Promise.resolve(
      JSON.stringify({
        BackendState: "Running",
        Self: { DNSName: "computer.example.test." },
      })
    );
  };
  setSettings({
    connector: { off: true, origin: "https://kept.example.test" },
  });
  await expect(connect(false, run)).rejects.toThrow("connector is off");
  expect(calls).toEqual([]);
  setSettings({ connector: {} });
  expect(await connect(false, run)).toBe("https://computer.example.test");
  expect(rowsOf(OWNER_CHANGES, OwnerChange).at(-1)).toMatchObject({
    act: "setting",
    from: "terminal",
    ref: "connector.origin",
  });
  setSettings({ connector: { origin: "https://kept.example.test" } });
  calls.length = 0;
  await expect(connect(true, run)).rejects.toThrow("already has an origin");
  expect(calls).toEqual([["status", "--json"]]);
  expect(readSettings().connector?.origin).toBe("https://kept.example.test");
});
