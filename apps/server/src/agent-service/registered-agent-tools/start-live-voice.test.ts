import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { currentAssignmentOf } from "../../agent-service-reads/agent-service-read";
import { LIFE_STATE_DIR } from "../../core/paths";
import { startsLiveVoiceOfStored } from "../../wire/main-session-wire";
import { register } from "../assignments/assignment-writes";
import { turnsIn } from "../main-session/main-session-turn-state";
import { openEntry } from "../main-session/thread-entries";
import { claimTurn } from "../store/turn-writes";
import {
  agentToolRpcOf,
  listAgentTools,
  setup,
} from "../test-support/test-agent-service";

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
  test("isOffered tracks enabled live_voice plugin through the MCP tool list, requires his words of this turn, and records liveVoice act", async () => {
    const { agentService } = setup();
    const mainId = register(agentService, {
      brief: "Main session test",
      folder: tmpdir(),
      role: "main",
      runtime: "fake",
    });
    const listNames = async () =>
      (await listAgentTools(agentService, mainId)).map((t) => t.name);

    // Not offered when no live_voice plugin is installed.
    expect(await listNames()).not.toContain("start_live_voice");

    // Offered when enabled, hidden again when disabled.
    writeVoicePluginState(true);
    expect(await listNames()).toContain("start_live_voice");
    writeVoicePluginState(false);
    expect(await listNames()).not.toContain("start_live_voice");
    writeVoicePluginState(true);
    expect(await listNames()).toContain("start_live_voice");

    const callStartLiveVoice = (said: string) =>
      agentToolRpcOf(agentService, "mcp", mainId, {
        method: "tools/call",
        params: { arguments: { said }, name: "start_live_voice" },
      });

    // Open a real turn with his words of this turn.
    const entryId = openEntry(agentService.db, {
      key: "ask-lv-1",
      words: "Let's switch to voice",
    });
    const assignment = currentAssignmentOf(agentService.db, mainId);
    if (assignment === null) {
      throw new Error("missing main assignment");
    }
    const turnId = claimTurn(agentService.db, {
      agentId: mainId,
      assignmentId: assignment.id,
      cause: "main_ask",
      model: "claude:default",
      move: null,
      session: null,
      startedAt: "2026-12-29T10:00:00.000Z",
      threadEntryId: entryId,
    });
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

    // Refuses non-matching words ("Send a voice note").
    const wrongWords = await callStartLiveVoice("Send a voice note");
    expect(JSON.stringify(wrongWords)).toContain("isError");

    // Succeeds on matching words of this turn and records the liveVoice act.
    const ok = await callStartLiveVoice("Let's switch to voice");
    expect(JSON.stringify(ok)).not.toContain('"isError":true');
    const acts = turnsIn(agentService.db).get(turnId)?.acts ?? [];
    expect(acts).toContainEqual({ kind: "liveVoice" });
    expect(startsLiveVoiceOfStored(JSON.stringify(acts))).toBe(true);
  });
});
