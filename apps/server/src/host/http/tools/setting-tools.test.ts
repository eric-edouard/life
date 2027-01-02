import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod";

import { insideDataTagOf } from "../../../core/data-tag";
import { rowsOf } from "../../../core/jsonl";
import { OWNER_DATA_DIR } from "../../../core/paths";
import { readSettings, SETTINGS, writeSettings } from "../../../core/settings";
import { recordModelAttempt } from "../../../models/ai-privacy";
import { OwnerChange } from "../../../records/owner-change";
import {
  RESOURCE,
  rpc,
  token,
} from "../../../test-data/connector/mcp-test-harness";
import { voiceServer } from "../../../test-data/store-fixtures";
import { OWNER_CHANGES } from "../../health/owner-changes";
import { changeSetting } from "../../settings/settings-gate";
import { buildServer } from "../mcp";

// His settings through the connector (`read_settings`, `change_setting`): his tap, his words, his "Are you sure?", and
// a paired agent's refused, whatever words it claims. The gate's own rules are `settings-gate.test.ts`'s.

const BEFORE = readSettings();
const AGENT_CAP_USD = 50;
afterEach(async (): Promise<void> => {
  writeSettings(SETTINGS, BEFORE);
  await rm(OWNER_CHANGES, { force: true });
});

const ToolReply = z.object({
  result: z.object({
    content: z.tuple([z.object({ text: z.string() })]),
    isError: z.boolean().default(false),
  }),
});
const SettingsView = z
  .object({
    cut: z.unknown().optional(),
    profile: z.object({ called: z.string().optional() }).loose().optional(),
    settings: z.array(
      z
        .object({
          hasLiveDefault: z.boolean().optional(),
          info: z.object({ title: z.string().optional() }).loose().optional(),
          key: z.string(),
        })
        .loose()
    ),
  })
  .loose();

const his = () => token({ agent: undefined, client_id: "phone", phone: true });
const call = async (bearer: string, name: string, args: object) => {
  const raw: unknown = (
    await rpc(bearer, "tools/call", { arguments: args, name })
  ).json;
  const { result } = ToolReply.parse(raw);
  return {
    isError: result.isError,
    text: result.content[0].text,
  };
};

test("only a whole owner settings read carries reporting periods without IDs", async () => {
  const id = crypto.randomUUID();
  writeSettings(SETTINGS, {
    ...BEFORE,
    reporting: { analytics: [id, 123], diagnostics: false },
  });
  const app = await his();
  const whole = await call(app, "read_settings", {});
  expect(JSON.parse(whole.text)).toMatchObject({
    analyticsSince: 123,
    diagnosticsSince: null,
  });
  expect(whole.text).not.toContain(id);
  for (const result of [
    await call(app, "read_settings", { key: "reporting.analytics" }),
    await call(await token(), "read_settings", {}),
  ]) {
    expect(result.text).not.toContain("analyticsSince");
    expect(result.text).not.toContain("diagnosticsSince");
  }
});

test("only the first paired reporting answer wins, including two refusals", async () => {
  const app = await his();
  const read = async () =>
    z
      .object({ reportingUnanswered: z.boolean() })
      .parse(JSON.parse((await call(app, "read_settings", {})).text));
  const answer = (value: boolean) => ({
    changes: ["reporting.analytics", "reporting.diagnostics"].map((key) => ({
      key,
      value,
    })),
    confirmed: true,
    initialReporting: true,
  });
  writeSettings(SETTINGS, { ...BEFORE, reporting: { setup: false } });
  expect((await read()).reportingUnanswered).toBe(true);
  for (const invalid of [
    { ...answer(true), confirmed: false },
    { ...answer(true), said: "enable reporting" },
    { ...answer(true), changes: answer(true).changes.slice(1) },
    {
      ...answer(true),
      changes: answer(true).changes.map(() => ({
        key: "reporting.analytics",
        value: true,
      })),
    },
    {
      ...answer(true),
      changes: [
        ...answer(true).changes,
        { key: "reporting.setup", value: true },
      ],
    },
  ])
    expect((await call(app, "change_setting", invalid)).isError).toBe(true);
  expect(
    (await call(await token(), "change_setting", answer(true))).isError
  ).toBe(true);
  expect(readSettings().reporting).toEqual({ setup: false });
  expect((await call(app, "change_setting", answer(false))).isError).toBe(
    false
  );
  expect((await read()).reportingUnanswered).toBe(false);
  expect((await call(app, "change_setting", answer(true))).text).toBe("[]");
  expect(readSettings().reporting).toEqual({
    analytics: false,
    diagnostics: false,
    setup: false,
  });
  writeSettings(SETTINGS, { ...BEFORE, reporting: { analytics: false } });
  expect((await read()).reportingUnanswered).toBe(false);
  await call(app, "change_setting", answer(true));
  expect(readSettings().reporting).toEqual({ analytics: false });
});

test("concurrent reporting submissions and retries never replace the first pair", async () => {
  writeSettings(SETTINGS, { ...BEFORE, reporting: {} });
  const save = (value: boolean) =>
    changeSetting(
      [
        { key: "reporting.analytics", value },
        { key: "reporting.diagnostics", value: !value },
      ],
      "first answer",
      "tap",
      { by: "tap", initialReporting: true }
    );
  const results = await Promise.all([save(true), save(false)]);
  expect(results.map((r) => r.length).sort((a, b) => a - b)).toEqual([0, 2]);
  const first = readSettings().reporting;
  expect(Array.isArray(first?.analytics)).not.toBe(
    Array.isArray(first?.diagnostics)
  );
  expect(await save(true)).toEqual([]);
  expect(readSettings().reporting).toEqual(first);
  await changeSetting(
    [{ key: "reporting.analytics", value: false }],
    "manual",
    "tap",
    { by: "tap" }
  );
  expect(readSettings().reporting?.analytics).toBe(false);
});

test("his tap changes a setting, his yes only from his tap; an empty change and an agent's token are refused", async () => {
  const read = SettingsView.parse(
    JSON.parse((await call(await his(), "read_settings", {})).text)
  );
  expect(read.settings.some((s) => s.key === "budget.monthlyUsd")).toBe(true);
  // A reset of a set one whose default is live asks his yes: the read says which.
  expect(read.settings.some((s) => s.hasLiveDefault === true)).toBe(true);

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
  expect(worded.isError).toBe(true);
  expect(worded.text).toContain('"Are you sure?"');
  const yes = await call(await his(), "change_setting", {
    changes: [{ key: "backfillFrom", value: "2021-03-04" }],
    confirmed: true,
  });
  expect(yes.isError).toBe(false);
  expect(readSettings().backfillFrom).toBe("2021-03-04");

  const empty = await call(await his(), "change_setting", { changes: [] });
  expect(empty.isError).toBe(true);
  expect(empty.text).toContain("name a setting");
  const agent = await call(await token(), "change_setting", {
    changes: [{ key: "budget.monthlyUsd", value: 50 }],
  });
  expect(agent.isError).toBe(true);
  expect(readSettings().budget?.monthlyUsd).toBe(40);
});

/** The voice server's two routes for what he keeps of recordings, as its own tests pin them. */
const recordingChoices = (
  myConversationsNeeds: "local_speech" | "nothing" | "owner_voice" = "nothing"
) => {
  let choice: Record<string, unknown> | null = null;
  const puts: unknown[] = [];
  const server = voiceServer({
    "/recording-choice": (body) => {
      if (body !== undefined) {
        puts.push(body);
        choice = z.record(z.string(), z.unknown()).parse(body);
      }
      return { choice, myConversationsNeeds };
    },
  });
  return { puts, server };
};
const VOICES = "voice.keptVoices";
const mine = [{ key: VOICES, value: "my_conversations" }];

test("what he keeps of recordings changes only by a tap on his paired phone", async () => {
  const { puts, server } = recordingChoices();
  try {
    const mac = () =>
      token({ agent: undefined, client_id: "mac", macApp: true });
    for (const [bearer, args] of [
      [await token(), { changes: mine, said: "keep my conversations" }],
      [await his(), { changes: mine, said: "keep my conversations" }],
      [await mac(), { changes: mine }],
    ] as const) {
      const refused = await call(bearer, "change_setting", args);
      expect(refused.isError).toBe(true);
    }
    for (const from of ["tap", "terminal", "card", "setup"] as const) {
      await expect(
        changeSetting(mine, "test", from, { by: "tap" })
      ).rejects.toThrow("Life on his phone");
    }
    expect(puts).toEqual([]);
    expect(readSettings().voice?.recordingChoice).toBeUndefined();

    const tapped = await call(await his(), "change_setting", { changes: mine });
    expect(tapped.isError).toBe(false);
    expect(JSON.parse(tapped.text)).toMatchObject([
      { value: "my_conversations" },
    ]);
    expect(puts).toHaveLength(1);
  } finally {
    server.close();
  }
});

test("each choice goes whole and newer to the voice server, and Life keeps the copy it is started with", async () => {
  const { puts, server } = recordingChoices();
  try {
    await call(await his(), "change_setting", { changes: mine });
    await call(await his(), "change_setting", {
      changes: [{ key: "voice.keptAudio", value: "words" }],
    });
    expect(puts).toMatchObject([
      { audio: "audio_and_words", revision: 1, voices: "my_conversations" },
      { audio: "words", revision: 2, voices: "my_conversations" },
    ]);
    const { recordingChoice } = readSettings().voice ?? {};
    expect(puts[1]).toEqual(recordingChoice);
    const read = z
      .object({
        myConversationsNeeds: z.string(),
        settings: z.array(z.object({ key: z.string(), value: z.unknown() })),
      })
      .parse(
        JSON.parse(
          (await call(await his(), "read_settings", { section: "pendant" }))
            .text
        )
      );
    expect(
      read.settings
        .filter((s) => s.key.startsWith("voice.kept"))
        .map((s) => s.value)
    ).toEqual(["my_conversations", "words"]);
    expect(read.myConversationsNeeds).toBe("nothing");
  } finally {
    server.close();
  }
});

test("My conversations is refused with why while this computer can't tell his voice, and Words only still goes", async () => {
  for (const [needs, why] of [
    ["local_speech", "only Everyone works here"],
    ["owner_voice", "teach Life your voice first"],
  ] as const) {
    const { puts, server } = recordingChoices(needs);
    try {
      const refused = await call(await his(), "change_setting", {
        changes: mine,
      });
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain(why);
      expect(puts).toEqual([]);
      const words = await call(await his(), "change_setting", {
        changes: [{ key: "voice.keptAudio", value: "words" }],
      });
      expect([words.isError, puts.length]).toEqual([false, 1]);
    } finally {
      server.close();
      writeSettings(SETTINGS, BEFORE);
    }
  }
});

const privacyOf = (text: string) =>
  z
    .object({ aiOverview: z.object({ privacy: z.unknown().optional() }) })
    .parse(JSON.parse(text)).aiOverview.privacy;

test("only paired owner apps see direct model attempts on whole and section reads", async () => {
  recordModelAttempt("openrouter", true, "attempted");
  const mac = await token({ agent: undefined, macApp: true, client_id: "mac" });
  const generic = await token({ agent: undefined });
  for (const args of [{}, { section: "ai" }]) {
    const read = async (bearer: string) =>
      privacyOf((await call(bearer, "read_settings", args)).text);
    for (const app of [await his(), mac]) {
      const privacy = z
        .strictObject({
          coverage: z.literal("partial"),
          events: z.array(z.unknown()),
          since: z.string(),
        })
        .parse(await read(app));
      expect(privacy.events[0]).toMatchObject({
        recipient: "openrouter",
        categories: ["text", "image"],
        outcome: "attempted",
      });
    }
    expect(await read(generic)).toBeUndefined();
  }
});

test("settings-reads-budget: read_settings stays under the reads server's 30 KB budget by omitting info unless key is given, while connector keeps info and profile", async () => {
  const connectorRead = SettingsView.parse(
    JSON.parse((await call(await his(), "read_settings", {})).text)
  );
  expect(connectorRead.profile).toMatchObject({
    about: "The owner, in tests.",
    called: "Test",
    goals: [{ number: 1, projects: [], text: "Be well." }],
    languages: [],
    mayKeep: null,
  });
  expect(connectorRead.settings[0]?.info).toBeDefined();
  const stepIds = SetupRead.parse(connectorRead).setupSteps.map((s) => s.id);
  for (const id of ["ai", "google", "notifications", "interview"]) {
    expect(stepIds).toContain(id);
  }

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
    const json = ToolReply.parse(
      JSON.parse(data !== undefined && data !== "" ? data.slice(5) : body)
    );
    return insideDataTagOf(json.result.content[0].text);
  };
  const wholeText = await callReads({});
  expect(wholeText.length).toBeLessThanOrEqual(30_000);
  const whole = SettingsView.parse(JSON.parse(wholeText));
  expect(whole.cut).toBeUndefined();
  expect(privacyOf(wholeText)).toBeUndefined();
  expect(privacyOf(await callReads({ section: "ai" }))).toBeUndefined();
  expect(whole.profile).toBeUndefined();
  expect(wholeText).not.toContain("setupSteps");
  expect(whole.settings.every((s) => s.info === undefined)).toBe(true);

  const profileSection = SettingsView.parse(
    JSON.parse(await callReads({ section: "profile" }))
  );
  expect(profileSection.profile?.called).toBe("Test");

  const one = SettingsView.parse(
    JSON.parse(await callReads({ key: "budget.monthlyUsd" }))
  );
  expect(one.settings[0]?.info?.title).toBe("Monthly limit");

  const todoList = { account: "work@example.test", backend: "google" };
  writeSettings(SETTINGS, { ...BEFORE, todoList });
  const gog = await import("../../../core/gog");
  const probe = spyOn(gog, "gogJson").mockRejectedValue(
    new gog.GoogleAccessRefused("private details", "google_scope")
  );
  try {
    const query = { key: "todoList" };
    for (const text of [
      await callReads(query),
      (await call(await his(), "read_settings", query)).text,
    ]) {
      expect(JSON.parse(text)).toMatchObject({
        settings: [
          { destinationAccess: { state: "google_scope" }, value: todoList },
        ],
      });
      expect(text).not.toContain("private details");
    }
  } finally {
    probe.mockRestore();
  }
});

test("ai-by-project-names: only his phone reads the names AI by project picks from, a finished project only while it holds a choice", async () => {
  const dir = join(OWNER_DATA_DIR, "truth", "projects");
  const files = ["zz-done", "zz-set", "zz-open"].map((id) =>
    join(dir, `${id}.md`)
  );
  for (const [i, status] of ["done", "done", "waiting"].entries()) {
    const id = ["zz-done", "zz-set", "zz-open"][i];
    await Bun.write(
      files[i] ?? "",
      `---\nid: ${id}\nname: The ${id}\nschemaVersion: 1\nstatus: ${status}\narea: home\n---\n`
    );
  }
  try {
    writeSettings(SETTINGS, {
      ...BEFORE,
      agentService: {
        ...BEFORE.agentService,
        scopes: { "project:zz-set": { allowed: ["codex"] } },
      },
    });
    const Scopes = z.object({
      agentScopes: z
        .array(
          z.object({
            area: z.string().optional(),
            id: z.string(),
            name: z.string(),
          })
        )
        .optional(),
    });
    const read = async (bearer: string, args: object) =>
      Scopes.parse(JSON.parse((await call(bearer, "read_settings", args)).text))
        .agentScopes;
    const names = await read(await his(), {});
    expect(names?.filter((s) => s.id.startsWith("project:zz-"))).toEqual([
      { area: "area:home", id: "project:zz-open", name: "The zz-open" },
      { area: "area:home", id: "project:zz-set", name: "The zz-set" },
    ]);
    expect(await read(await his(), { section: "agents" })).toEqual(names);
    expect(await read(await his(), { section: "ai" })).toBeUndefined();
    expect(await read(await token(), {})).toBeUndefined();
  } finally {
    await Promise.all(files.map((f) => rm(f, { force: true })));
  }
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
  // Retired `phone` rule: messaging signals change from any client carrying his words.
  expect(
    (
      await call(external, "change_setting", {
        changes: [{ key: "messaging.readReceipts", value: { whatsapp: true } }],
        said: "send read receipts on WhatsApp",
      })
    ).isError
  ).toBe(false);
  expect(readSettings().messaging.readReceipts).toStrictEqual({
    whatsapp: true,
  });
});

describe("paired agent setting refusals", (): void => {
  test("agent-setting-changes: refuses missing/blank words, confirmations, and unconfirmed leaves or confirm keys", async (): Promise<void> => {
    const agent = await token();
    await Promise.all(
      [
        { changes: [{ key: "budget.monthlyUsd", value: AGENT_CAP_USD }] },
        {
          changes: [{ key: "budget.monthlyUsd", value: AGENT_CAP_USD }],
          said: "   ",
        },
        {
          changes: [{ key: "backfillFrom", value: "2021-03-04" }],
          confirmed: true,
          said: "read from March 2021",
        },
        {
          changes: [{ key: "messaging.agentReplies", value: true }],
          said: "draft my replies",
        },
        {
          changes: [{ key: "backfillFrom", value: "2021-03-04" }],
          said: "read from March 2021",
        },
      ].map(async (args) => {
        const refused = await call(agent, "change_setting", args);
        expect(refused.isError, JSON.stringify(args)).toBe(true);
      })
    );
    expect(readSettings()).toStrictEqual(BEFORE);
  });
});

describe("paired agent setting words", (): void => {
  test("agent-setting-unchecked-words: a paired agent changes no setting on the words it claims; his own app does", async (): Promise<void> => {
    const change = {
      changes: [
        { key: "preferences.minInterruptImpact", value: "high" },
        { key: "messaging.typing", value: { whatsapp: true } },
      ],
      said: "only interrupt for big items, and show typing on WhatsApp",
    };
    const refused = await call(await token(), "change_setting", change);
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused)).toContain("paired as an agent");
    expect(readSettings()).toStrictEqual(BEFORE);
    expect(rowsOf(OWNER_CHANGES, OwnerChange)).toStrictEqual([]);
    const ownApp = await token({ agent: undefined, client_id: "phone" });
    const taken = await call(ownApp, "change_setting", change);
    expect(taken.isError).toBe(false);
    expect(readSettings().preferences?.minInterruptImpact).toBe("high");
  });
});

const SetupRead = z.object({
  settings: z.array(z.object({ key: z.string() })),
  setupSteps: z.array(
    z.object({
      id: z.string(),
      state: z.string(),
      undo: z.object({ key: z.string(), value: z.unknown() }).optional(),
    })
  ),
});

test("setup-step-skip-and-undo: a step he doesn't need is skipped for every phone, and its undo asks for it again; no list of settings shows it", async () => {
  const token = await his();
  const read = async () => {
    const view = SetupRead.parse(
      JSON.parse((await call(token, "read_settings", {})).text)
    );
    expect(view.settings.some((s) => s.key === "setupSkipped")).toBe(false);
    return view.setupSteps.find((s) => s.id === "interview");
  };
  expect((await read())?.state).toBe("unknown");
  await call(token, "change_setting", {
    changes: [{ key: "setupSkipped", value: ["interview"] }],
  });
  const step = await read();
  expect(step?.state).toBe("skipped");
  const undone = await call(token, "change_setting", { changes: [step?.undo] });
  expect(undone.isError).toBe(false);
  expect(readSettings().setupSkipped).toBeUndefined();
  expect((await read())?.state).toBe("unknown");
});

test("only an owner app tap records permission atomically, including a paused selection and concurrent saves", async () => {
  const app = await his();
  const args = (id: string) => ({
    acceptsRetention: id,
    changes: [{ key: "openrouter.model", value: id }],
  });
  const first = args("example/one");
  const save = (data: object) => call(app, "change_setting", data);
  expect(
    (await save({ ...first, said: "use this", confirmed: true })).isError
  ).toBe(true);
  expect((await call(await token(), "change_setting", first)).isError).toBe(
    true
  );
  expect(
    (await save({ ...first, acceptsRetention: "example/other" })).isError
  ).toBe(true);
  expect((await save(args("bad id"))).isError).toBe(true);
  expect(
    (
      await save({
        changes: [{ key: "openrouter.mayKeepCopy", value: ["example/one"] }],
      })
    ).isError
  ).toBe(true);
  expect(readSettings().openrouter).toEqual(BEFORE.openrouter);
  expect(
    (await save({ changes: first.changes, confirmed: true })).isError
  ).toBe(false);
  expect(readSettings().openrouter?.mayKeepCopy).toBeUndefined();
  expect(
    (await save({ changes: [], acceptsRetention: first.acceptsRetention }))
      .isError
  ).toBe(false);
  const saved = await Promise.all([
    save(args("example/two")),
    save(args("example/three")),
  ]);
  expect(saved.map((r) => r.isError)).toEqual([false, false]);
  expect(readSettings().openrouter?.mayKeepCopy?.toSorted()).toEqual([
    "example/one",
    "example/three",
    "example/two",
  ]);
});

test("messaging-notification-settings: read_settings surfaces chatNotifications and change_setting validates messageNotifications sources", async () => {
  const app = await his();
  const enabled = await call(app, "change_setting", {
    changes: [
      {
        key: "messaging.messageNotifications",
        value: { imessage: true, whatsapp: true },
      },
      { key: "messaging.groupNotifications", value: "quiet" },
    ],
  });
  expect(enabled.isError).toBe(false);
  expect(readSettings().messaging.messageNotifications).toEqual({
    imessage: true,
    whatsapp: true,
  });
  expect(readSettings().messaging.groupNotifications).toBe("quiet");
  // Unknown source name is refused.
  const bad = await call(app, "change_setting", {
    changes: [
      { key: "messaging.messageNotifications", value: { notarealapp: true } },
    ],
  });
  expect(bad.isError).toBe(true);
  const msgSection = z
    .object({
      chatNotifications: z.object({
        chatOverrides: z.number(),
        filters: z.array(z.unknown()),
        mutedChats: z.number(),
        personOverrides: z.number(),
        sourceDraftNotify: z.record(z.string(), z.unknown()),
      }),
    })
    .parse(
      JSON.parse(
        (await call(app, "read_settings", { section: "messaging" })).text
      )
    );
  expect(msgSection.chatNotifications).toMatchObject({
    chatOverrides: 0,
    mutedChats: 0,
    personOverrides: 0,
    sourceDraftNotify: {},
  });
  expect(Array.isArray(msgSection.chatNotifications.filters)).toBe(true);
});
