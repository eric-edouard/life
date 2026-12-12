import { afterEach, expect, test } from "bun:test";
import { rowsOf } from "../../core/jsonl";
import type { Settings } from "../../core/settings";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import { OwnerChange } from "../../records/owner-change";
import { OWNER_CHANGES } from "../settings/owner-changes";
import { changeSetting } from "../settings/settings-gate";
import { changeAgentPostRepos, readAgentPostRepos } from "./agent-post-repos";

const BEFORE: Settings = readSettings();
afterEach(() => {
  writeSettings(SETTINGS, BEFORE);
});

test("his repos for agents' posts change only through their own writer: added once whatever the case, removed, each an owner change", async () => {
  setSettings({ desk: { runtimes: {} } });
  expect(
    changeAgentPostRepos(
      { action: "add", repo: "acme/site" },
      "let agents post on acme/site",
      "terminal"
    )
  ).toEqual(["acme/site"]);
  expect(
    changeAgentPostRepos({ action: "add", repo: "Acme/Site" }, "again", "tap")
  ).toEqual(["Acme/Site"]);
  expect(rowsOf(OWNER_CHANGES, OwnerChange).at(-1)).toMatchObject({
    act: "agent-post-repos",
    allowedBy: "again",
    from: "tap",
    ref: "desk.agentPostRepos",
  });
  expect(
    changeAgentPostRepos(
      { action: "remove", repo: "acme/site" },
      "stop",
      "terminal"
    )
  ).toEqual([]);
  // The agent service stays on, nothing listed.
  expect(readSettings().desk?.agentPostRepos).toBeUndefined();
  expect(() =>
    changeAgentPostRepos({ action: "add", repo: "not a repo" }, "x", "terminal")
  ).toThrow("owner/name");
  // Never a setting of the gate: Ask Life's and the screen's settings agent tool server refuse it.
  await expect(
    changeSetting(
      [{ key: "desk.agentPostRepos", value: ["acme/site"] }],
      "x",
      "typed",
      { by: "tap" }
    )
  ).rejects.toThrow("no setting `desk.agentPostRepos`");
  expect(readAgentPostRepos()).toEqual([]);
});

test("with his agents off, no repo is added", () => {
  setSettings({ desk: null });
  expect(() =>
    changeAgentPostRepos({ action: "add", repo: "acme/site" }, "x", "terminal")
  ).toThrow("agents are off");
});
