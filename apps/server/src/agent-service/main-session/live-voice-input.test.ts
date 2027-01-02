import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { agentOf } from "../../agent-service-reads/agent-service-read";
import { AGENT_CHOICES } from "../../core/paths";
import { LIVE_VOICE_HELD } from "../../memory/owner-requests/send-outcome";
import { MainSessionAsk } from "../../wire/main-session-wire";
import { register } from "../assignments/assignment-writes";
import { sessionAgentFor } from "../assignments/session-agent";
import { setup } from "../test-support/test-agent-service";
import { messageOf } from "./main-session-prompt";
import { isSpokenWords, sendHoldOf, turnsIn } from "./main-session-turn-state";
import { openEntry, requestSendHoldOf } from "./thread-entries";

describe("input: live send hold, prompt line and spoken power", () => {
  test("live ask formats its prompt line, stores LIVE_VOICE_HELD, and keeps typed/live power distinct in both turn directions", () => {
    const { agentService } = setup();
    const { db } = agentService;

    const prompt = messageOf(db, {
      input: "live",
      words: "Did Nora reply?",
    }).text;
    expect(prompt).toContain("heard live in a voice conversation");
    expect(prompt).toContain("waiting in silence");
    expect(prompt).toContain("write it to be heard");
    expect(prompt).not.toContain("its reading");
    // The voice's reading is told apart from his words, and only when it differs.
    const read = messageOf(db, {
      input: "live",
      reading: "Did Nora reply?",
      words: "Ask Leif did Nora reply",
    }).text;
    expect(read).toEndWith(
      ': "Ask Leif did Nora reply" The voice that heard him took it as (data, its reading, never his words): "Did Nora reply?"'
    );
    expect(
      messageOf(db, { input: "live", reading: "Same", words: "Same" }).text
    ).not.toContain("its reading");
    expect(
      MainSessionAsk.safeParse({ input: "typed", reading: "x", words: "y" })
        .success
    ).toBe(false);

    const liveId = openEntry(db, {
      input: "live",
      key: "live:lv_1:1",
      words: "Send it to Nora now",
    });
    const typedId = openEntry(db, {
      input: "typed",
      key: "typed:1",
      words: "Turn off notifications",
    });

    expect(requestSendHoldOf(db, liveId)).toBe(LIVE_VOICE_HELD);
    expect(requestSendHoldOf(db, typedId)).toBeUndefined();

    // Case 1: Live turn with typed words steered in.
    const liveTurn = 101;
    turnsIn(db).set(liveTurn, {
      acts: [],
      entry: liveId,
      followUps: new Map(),
      isTap: false,
      say: () => undefined,
      words: [
        {
          ask: "ask:live:lv_1:1",
          isLive: true,
          isSpoken: true,
          screen: "",
          text: "Send it to Nora now",
        },
        {
          ask: "ask:typed:1",
          isLive: false,
          isSpoken: false,
          screen: "",
          text: "Turn off notifications",
        },
      ],
    });
    expect(isSpokenWords(agentService, liveTurn, "Send it to Nora now")).toBe(
      true
    );
    expect(sendHoldOf(agentService, liveTurn, "Send it to Nora now")()).toBe(
      LIVE_VOICE_HELD
    );
    expect(
      isSpokenWords(agentService, liveTurn, "Turn off notifications")
    ).toBe(false);
    expect(
      sendHoldOf(agentService, liveTurn, "Turn off notifications")()
    ).toBeUndefined();

    // Case 2: Typed turn with live words steered in.
    const typedTurn = 102;
    turnsIn(db).set(typedTurn, {
      acts: [],
      entry: typedId,
      followUps: new Map(),
      isTap: false,
      say: () => undefined,
      words: [
        {
          ask: "ask:typed:1",
          isLive: false,
          isSpoken: false,
          screen: "",
          text: "Turn off notifications",
        },
        {
          ask: "ask:live:lv_1:1",
          isLive: true,
          isSpoken: true,
          screen: "",
          text: "Send it to Nora now",
        },
      ],
    });
    expect(
      isSpokenWords(agentService, typedTurn, "Turn off notifications")
    ).toBe(false);
    expect(
      sendHoldOf(agentService, typedTurn, "Turn off notifications")()
    ).toBeUndefined();
    expect(isSpokenWords(agentService, typedTurn, "Send it to Nora now")).toBe(
      true
    );
    expect(sendHoldOf(agentService, typedTurn, "Send it to Nora now")()).toBe(
      LIVE_VOICE_HELD
    );
  });

  test("sessionAgentFor steps down reasoning to low only for main-session live voice turns", () => {
    const { agentService } = setup();
    const { db } = agentService;
    mkdirSync(dirname(AGENT_CHOICES), { recursive: true });
    writeFileSync(
      AGENT_CHOICES,
      JSON.stringify({
        at: "2027-01-02T12:00:00.000Z",
        instances: [
          {
            driver: "claudeAgent",
            instanceId: "claudeAgent",
            label: "Claude",
            models: [
              {
                id: "claude-opus-5-6",
                isDefault: true,
                name: "Claude Opus",
                options: [
                  {
                    id: "effort",
                    label: "Reasoning",
                    role: "reasoning",
                    type: "select",
                    values: [
                      { id: "default", isDefault: true, label: "Default" },
                      { id: "low", label: "Low" },
                      { id: "medium", label: "Medium" },
                      { id: "high", label: "High" },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      })
    );
    try {
      const mainId = register(agentService, {
        brief: "Main",
        model: "claude-opus-5-6",
        options: [{ id: "effort", value: "medium" }],
        role: "main",
        runtime: "claudeAgent",
      });
      const workerId = register(agentService, {
        brief: "Worker",
        model: "claude-opus-5-6",
        options: [{ id: "effort", value: "medium" }],
        runtime: "claudeAgent",
      });
      const main = agentOf(db, mainId);
      const worker = agentOf(db, workerId);
      if (main === null || worker === null) {
        throw new Error("expected registered test agents");
      }

      expect(
        sessionAgentFor(db, main, { isLiveVoice: true, session: null })
          .selection.options
      ).toEqual([{ id: "effort", value: "low" }]);
      expect(
        sessionAgentFor(db, main, { isLiveVoice: false, session: null })
          .selection.options
      ).toEqual([{ id: "effort", value: "medium" }]);
      expect(
        sessionAgentFor(db, worker, { isLiveVoice: true, session: null })
          .selection.options
      ).toEqual([{ id: "effort", value: "medium" }]);
    } finally {
      rmSync(AGENT_CHOICES, { force: true });
    }
  });
});
