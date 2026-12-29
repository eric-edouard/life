import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { LIFE_STATE_DIR } from "../../core/paths";
import { startsLiveVoiceOfStored } from "../../wire/main-session-wire";
import { turnsIn } from "../main-session/main-session-turn-state";
import { openEntry } from "../main-session/thread-entries";
import { setup } from "../test-support/test-agent-service";
import { mainSessionToolsOf } from "./main-session-tools";

const PLUGIN_ID = "test-live-voice-tool";
const pluginsDir = join(LIFE_STATE_DIR, "plugins");
const pluginDir = join(pluginsDir, PLUGIN_ID);
const statePath = join(pluginsDir, "state.json");

function writeVoicePluginState(enabled: boolean): void {
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    join(pluginDir, "plugin.json"),
    JSON.stringify({
      capabilities: ["live_voice"],
      command: ["bun", "index.mjs"],
      id: PLUGIN_ID,
      name: "Test Live Voice",
    })
  );
  writeFileSync(join(pluginDir, "index.mjs"), "export default {};\n");
  writeFileSync(
    statePath,
    JSON.stringify({
      disabled: enabled ? [] : [PLUGIN_ID],
      installs: { [PLUGIN_ID]: "inst-1" },
    })
  );
}

afterEach(() => {
  rmSync(pluginDir, { force: true, recursive: true });
  rmSync(statePath, { force: true });
});

describe("start_live_voice main session tool", () => {
  test("isOffered tracks enabled live_voice plugin, requires his words of this turn, and records liveVoice act", async () => {
    const { agentService } = setup();
    const tool = mainSessionToolsOf(agentService).find(
      (t) => t.name === "start_live_voice"
    );
    expect(tool).toBeDefined();
    if (tool === undefined) return;

    // Not offered when no live_voice plugin is installed.
    expect(tool.isOffered?.()).toBe(false);

    // Offered when enabled, hidden again when disabled.
    writeVoicePluginState(true);
    expect(tool.isOffered?.()).toBe(true);
    writeVoicePluginState(false);
    expect(tool.isOffered?.()).toBe(false);
    writeVoicePluginState(true);
    expect(tool.isOffered?.()).toBe(true);

    const entryId = openEntry(agentService.db, {
      key: "ask-lv-1",
      words: "Let's switch to voice",
    });
    const turnId = 77;
    const fakeTurn: NonNullable<Parameters<typeof tool.run>[2]> = {
      agent_id: "main",
      assignment_id: "asg_main",
      begun_at: null,
      ended_at: null,
      error: null,
      id: turnId,
      mode: "ask",
      opened_at: "2026-12-29T10:00:00.000Z",
      outcome: null,
      power: "full",
      runtime_ref: null,
      session_id: null,
    };
    turnsIn(agentService.db).set(turnId, {
      acts: [],
      entry: entryId,
      followUps: new Map(),
      isTap: false,
      say: () => undefined,
      words: [
        {
          ask: "ask:ask-lv-1",
          isSpoken: false,
          screen: "",
          text: "Let's switch to voice",
        },
      ],
    });

    // Refuses outside an active turn or with non-matching words.
    expect(() =>
      tool.run({ said: "Let's switch to voice" }, { agent: "main" }, undefined)
    ).toThrow(/active turn/);
    expect(() =>
      tool.run({ said: "Send a voice note" }, { agent: "main" }, fakeTurn)
    ).toThrow();

    // Succeeds on matching words of this turn and records the liveVoice act.
    const result = await tool.run(
      { said: "Let's switch to voice" },
      { agent: "main" },
      fakeTurn
    );
    expect(result).toMatchObject({ ok: true });
    const acts = turnsIn(agentService.db).get(turnId)?.acts ?? [];
    expect(acts).toContainEqual({ kind: "liveVoice" });
    expect(startsLiveVoiceOfStored(JSON.stringify(acts))).toBe(true);
  });
});
