import { expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import * as outputs from "../../core/outputs";
import { LIFE_STATE_DIR } from "../../core/paths";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { register } from "../assignments/assignment-writes";
import { mainSessionFetch } from "../main-session/main-session-requests";
import {
  isAssistantConsentIn,
  turnsIn,
} from "../main-session/main-session-turn-state";
import { openEntry } from "../main-session/thread-entries";
import {
  callAgentToolOf,
  seeding,
  setup,
} from "../test-support/test-agent-service";

const ToolCallResult = z.object({
  content: z.array(z.object({ text: z.string() })),
  isError: z.boolean().optional(),
});
const ToolCallAnswer = z.object({ result: ToolCallResult });
const firstText = (result: z.infer<typeof ToolCallResult>): string =>
  result.content[0]?.text ?? "";

const sseToolText = (sse: string) => {
  const dataLine = sse.split("\n").find((line) => line.startsWith("data: "));
  const parsed = ToolCallAnswer.parse(
    JSON.parse((dataLine ?? "").slice("data: ".length))
  );
  return firstText(parsed.result);
};

async function until(check: () => boolean) {
  const limit = Date.now() + 3000;
  while (!check() && Date.now() < limit) {
    await Bun.sleep(5);
  }
  expect(check()).toBe(true);
}

function installSyntheticPlugin(id: string) {
  const pluginsDir = join(LIFE_STATE_DIR, "plugins");
  const dir = join(pluginsDir, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "plugin.json"),
    JSON.stringify({
      capabilities: ["tools", "events"],
      command: ["bun", "index.mjs"],
      events: ["message.received"],
      id,
      name: `Plugin ${id}`,
      permissions: { memoryRead: ["messages"] },
    })
  );
  writeFileSync(join(dir, "index.mjs"), "export default {};\n");
  return pluginsDir;
}

async function readPluginSetting(phoneJwt: string, key: string) {
  const res = ToolCallAnswer.parse(
    (
      await rpc(phoneJwt, "tools/call", {
        arguments: { key },
        name: "read_settings",
      })
    ).json
  ).result;
  expect(res.isError, firstText(res)).not.toBe(true);
  return z
    .object({
      settings: z.array(z.object({ key: z.string(), value: z.unknown() })),
    })
    .parse(JSON.parse(firstText(res)))
    .settings.find((s) => s.key === key)?.value;
}

test("connected assistant cannot turn on a denied or disabled plugin directly or via ask_life, nor widen _chats; turning off and owner paths keep working", async () => {
  const t = setup();
  const { agentService, dir, fake } = t;
  const mainId = register(agentService, {
    brief: "Main session",
    folder: dir,
    runtime: "fake",
  });
  seeding(agentService.db).run("update agent set role = 'main' where id = ?", [
    mainId,
  ]);

  const deniedId = "gap4-denied-plugin";
  const disabledId = "gap4-disabled-plugin";
  const pluginsDir = installSyntheticPlugin(deniedId);
  installSyntheticPlugin(disabledId);

  const phoneToken = await token({
    agent: undefined,
    client_id: "phone",
    phone: true,
  });
  const isEnabled = async (id: string) =>
    (await readPluginSetting(phoneToken, `plugin.${id}._enabled`)) === true;

  // State matching a denied plugin (disabled with installId, no pendingApproval) and an owner-disabled plugin.
  writeFileSync(
    join(pluginsDir, "state.json"),
    JSON.stringify({
      disabled: [deniedId, disabledId],
      installs: {
        [deniedId]: "inst-denied-1",
        [disabledId]: "inst-disabled-1",
      },
    })
  );
  expect(await isEnabled(deniedId)).toBe(false);
  expect(await isEnabled(disabledId)).toBe(false);

  const setChatsRes = ToolCallAnswer.parse(
    (
      await rpc(phoneToken, "tools/call", {
        arguments: {
          changes: [
            { key: `plugin.${disabledId}._chats`, value: "wa:family, wa:home" },
          ],
        },
        name: "change_setting",
      })
    ).json
  ).result;
  expect(setChatsRes.isError, firstText(setChatsRes)).not.toBe(true);

  const assistantToken = await token({
    agent: undefined,
    client_id: "claude-desktop",
    phone: false,
  });

  // 1. Direct change_setting from connected assistant: denied & disabled, true & null & batch.
  for (const id of [deniedId, disabledId]) {
    const res = ToolCallAnswer.parse(
      (
        await rpc(assistantToken, "tools/call", {
          arguments: {
            changes: [{ key: `plugin.${id}._enabled`, value: true }],
            said: `Turn on ${id}`,
          },
          name: "change_setting",
        })
      ).json
    ).result;
    expect(res.isError, `direct ${id} value=true`).toBe(true);
    expect(firstText(res)).toContain("Life app");
    expect(await isEnabled(id)).toBe(false);

    // Resetting to null resolves to the default (false), never turning a plugin on.
    const nullRes = ToolCallAnswer.parse(
      (
        await rpc(assistantToken, "tools/call", {
          arguments: {
            changes: [{ key: `plugin.${id}._enabled`, value: null }],
            said: `Reset ${id}`,
          },
          name: "change_setting",
        })
      ).json
    ).result;
    expect(nullRes.isError, `direct ${id} value=null`).not.toBe(true);
    expect(await isEnabled(id)).toBe(false);
  }

  // Batch change containing a valid narrowing + a refused plugin enable must fail all-or-nothing.
  const batchRes = ToolCallAnswer.parse(
    (
      await rpc(assistantToken, "tools/call", {
        arguments: {
          changes: [
            { key: `plugin.${disabledId}._chats`, value: "wa:family" },
            { key: `plugin.${disabledId}._enabled`, value: true },
          ],
          said: "Narrow chats and enable disabled plugin in batch",
        },
        name: "change_setting",
      })
    ).json
  ).result;
  expect(batchRes.isError).toBe(true);
  expect(await isEnabled(disabledId)).toBe(false);
  expect(
    await readPluginSetting(phoneToken, `plugin.${disabledId}._chats`)
  ).toBe("wa:family, wa:home");

  // Direct _chats narrowing stays allowed for connected assistant.
  const narrowRes = ToolCallAnswer.parse(
    (
      await rpc(assistantToken, "tools/call", {
        arguments: {
          changes: [{ key: `plugin.${disabledId}._chats`, value: "wa:family" }],
          said: "Narrow allowed chats to family",
        },
        name: "change_setting",
      })
    ).json
  ).result;
  expect(narrowRes.isError, firstText(narrowRes)).not.toBe(true);
  expect(
    await readPluginSetting(phoneToken, `plugin.${disabledId}._chats`)
  ).toBe("wa:family");

  // Direct _chats widening (null, empty, or adding a chat) is refused for connected assistant.
  for (const value of [null, "", "wa:family, wa:work"] as const) {
    const widenRes = ToolCallAnswer.parse(
      (
        await rpc(assistantToken, "tools/call", {
          arguments: {
            changes: [{ key: `plugin.${disabledId}._chats`, value }],
            said: "Allow more chats for plugin",
          },
          name: "change_setting",
        })
      ).json
    ).result;
    expect(widenRes.isError, `widen _chats=${String(value)}`).toBe(true);
    expect(
      await readPluginSetting(phoneToken, `plugin.${disabledId}._chats`)
    ).toBe("wa:family");
  }

  // 2. ask_life from connected assistant -> main session calling change_setting.
  const offSpy = spyOn(outputs, "off").mockImplementation(() => undefined);
  const realFetch = globalThis.fetch;
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (url.endsWith("/main-session")) {
          const req = input instanceof Request ? input : new Request(url, init);
          return await mainSessionFetch(agentService, req);
        }
        return await realFetch(input, init);
      },
      { preconnect: realFetch.preconnect }
    )
  );

  try {
    for (const id of [deniedId, disabledId]) {
      const words = `Please turn on plugin ${id}`;
      const before = fake.said.length;
      const askPromise = rpc(assistantToken, "tools/call", {
        arguments: { words },
        name: "ask_life",
      });
      await until(() => fake.said.length > before);
      const ref = fake.said.at(-1)?.ref ?? "";

      const turnRes = sseToolText(
        await callAgentToolOf(t, mainId, "change_setting", {
          changes: [{ key: `plugin.${id}._enabled`, value: true }],
          said: words,
        })
      );
      expect(turnRes).toContain("Life app");
      expect(await isEnabled(id)).toBe(false);

      const nullRes = sseToolText(
        await callAgentToolOf(t, mainId, "change_setting", {
          changes: [{ key: `plugin.${id}._enabled`, value: null }],
          said: words,
        })
      );
      expect(nullRes).not.toContain("Not done");
      expect(await isEnabled(id)).toBe(false);

      fake.hear(ref, { kind: "words", text: "Needs the Life app." });
      fake.exit(ref, true);
      await askPromise;
    }

    // Mixed/steered turn tainted by an assistant ask also marks both quotes as assistant-originated.
    const assistantEntry = openEntry(agentService.db, {
      fromConnectedAssistant: true,
      words: "Turn on gap4-disabled-plugin",
    });
    const ownerEntry = openEntry(agentService.db, {
      words: "Check my calendar",
    });
    const mixedTurnId = 9050;
    turnsIn(agentService.db).set(mixedTurnId, {
      acts: [],
      entry: assistantEntry,
      followUps: new Map(),
      isTap: false,
      say: () => undefined,
      words: [
        {
          ask: `entry:${assistantEntry}`,
          isFromConnectedAssistant: true,
          isSpoken: false,
          screen: "",
          text: "Turn on gap4-disabled-plugin",
        },
        {
          ask: `entry:${ownerEntry}`,
          isFromConnectedAssistant: false,
          isSpoken: false,
          screen: "",
          text: "Check my calendar",
        },
      ],
    });
    expect(
      isAssistantConsentIn(
        agentService,
        mixedTurnId,
        "Turn on gap4-disabled-plugin"
      )
    ).toBe(true);
    expect(
      isAssistantConsentIn(agentService, mixedTurnId, "Check my calendar")
    ).toBe(true);
    turnsIn(agentService.db).delete(mixedTurnId);

    // Later owner turn quoting an assistant's earlier ask still refuses plugin enable.
    const laterBefore = fake.said.length;
    const laterAskPromise = rpc(phoneToken, "tools/call", {
      arguments: { words: "Do what was asked earlier" },
      name: "ask_life",
    });
    await until(() => fake.said.length > laterBefore);
    const laterRef = fake.said.at(-1)?.ref ?? "";
    const laterRes = sseToolText(
      await callAgentToolOf(t, mainId, "change_setting", {
        changes: [{ key: `plugin.${disabledId}._enabled`, value: true }],
        said: `Please turn on plugin ${disabledId}`,
      })
    );
    expect(laterRes).toContain("Not done");
    expect(await isEnabled(disabledId)).toBe(false);
    fake.hear(laterRef, { kind: "words", text: "Needs the Life app." });
    fake.exit(laterRef, true);
    await laterAskPromise;

    // 3. Owner's own phone app CAN turn on a plugin with explicit confirmation, and assistant CAN turn one OFF.
    const phoneEnable = ToolCallAnswer.parse(
      (
        await rpc(phoneToken, "tools/call", {
          arguments: {
            changes: [{ key: `plugin.${deniedId}._enabled`, value: true }],
            confirmed: true,
          },
          name: "change_setting",
        })
      ).json
    ).result;
    expect(phoneEnable.isError, firstText(phoneEnable)).not.toBe(true);
    expect(await isEnabled(deniedId)).toBe(true);

    // Connected assistant turning a plugin OFF stays allowed.
    const assistantDisable = ToolCallAnswer.parse(
      (
        await rpc(assistantToken, "tools/call", {
          arguments: {
            changes: [{ key: `plugin.${deniedId}._enabled`, value: false }],
            said: `Turn off ${deniedId}`,
          },
          name: "change_setting",
        })
      ).json
    ).result;
    expect(assistantDisable.isError, firstText(assistantDisable)).not.toBe(
      true
    );
    expect(await isEnabled(deniedId)).toBe(false);

    // 4. Unconfirmed ask_life -> main session cannot turn on a plugin without an explicit Settings tap.
    const ownerWords = `Turn on plugin ${disabledId}`;
    const beforeOwner = fake.said.length;
    const ownerAskPromise = rpc(phoneToken, "tools/call", {
      arguments: { words: ownerWords },
      name: "ask_life",
    });
    await until(() => fake.said.length > beforeOwner);
    const ownerRef = fake.said.at(-1)?.ref ?? "";
    const ownerTurnRes = sseToolText(
      await callAgentToolOf(t, mainId, "change_setting", {
        changes: [{ key: `plugin.${disabledId}._enabled`, value: true }],
        said: ownerWords,
      })
    );
    expect(ownerTurnRes).toContain("Not done");
    expect(await isEnabled(disabledId)).toBe(false);
    fake.hear(ownerRef, { kind: "words", text: "Turn it on in Settings." });
    fake.exit(ownerRef, true);
    await ownerAskPromise;
  } finally {
    fetchSpy.mockRestore();
    offSpy.mockRestore();
  }
});
