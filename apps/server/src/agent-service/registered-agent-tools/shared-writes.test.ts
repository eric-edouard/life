import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { agentOf } from "../../agent-service-reads/agent-service-read";
import { digest } from "../../core/hash";
import { rowsOf } from "../../core/jsonl";
import * as platform from "../../core/platform";
import {
  readMessagingSignals,
  readSettings,
  SETTINGS,
  writeSettings,
} from "../../core/settings";
import type { Caller } from "../../host/connector/tool-call";
import { OWNER_CHANGES } from "../../host/health/owner-changes";
import { descriptionOf, namingOwner, saysOf } from "../../host/http/mcp-tool";
import { DELETE_FROM_MEMORY } from "../../host/http/tools/memory-correction-tools";
import { CHANGE_LOCAL_CHAT_STATE } from "../../host/http/tools/messaging-tools";
import { SUBMIT_REQUEST_FOR_OWNER } from "../../host/http/tools/owner-request-tools";
import { CHANGE_SETTING } from "../../host/http/tools/setting-tools";
import type { WriteCaller } from "../../host/http/tools/shared-write";
import { connectorCallerOf, inputAt } from "../../host/http/tools/shared-write";
import { SHARED_WRITES as SHARED } from "../../host/http/tools/shared-writes";
import {
  CHAT_MARKS,
  CHAT_READ_THROUGH,
  readChatMarks,
} from "../../host/messaging/chat-marks";
import { TYPED_ONLY_REFUSAL } from "../../memory/owner-requests/request-submission";
import { LEDGER } from "../../memory/store/memory-paths";
import { OwnerChange } from "../../records/owner-change";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { register } from "../assignments/assignment-writes";
import {
  hisWordsIn,
  hisWordsOfThisTurn,
  turnsIn,
} from "../main-session/main-session-turn-state";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import {
  callAgentToolOf,
  fetchAtReadsOf,
  handWords,
  listAgentTools,
  on,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { agentToolCallerOf } from "./agent-tool-caller";
import DIGESTS from "./shared-write-digests.json" with { type: "json" };

// The fourteen writes the connector and the agent tool server share (one definition each, `host/http/tools/shared-write.ts`): what each
// surface lists for them, name, description, schema and annotations, pinned as a digest of its `tools/list` entry. A
// digest changes only with a deliberate change of what a client reads: update it in that change's PR. Each has one text
// (`says`): the connector's line, and through the agent tool server its role line then that line, or its line and page to an agent
// with no reads beside its agent tool server.

const dir = mkdtempSync(join(tmpdir(), "life-shared-writes-"));
const agentService: AgentService = {
  db: openAgentServiceStore(join(dir, "agent-service.sqlite")),
  runtimes: { fake: fakeRuntime().runtime },
};

type Listed = { description: string; name: string }[];

/** The main session's agent tool server, which lists all fourteen (one main session per agent service: made once). */
const main = register(agentService, {
  brief: "Test brief",
  folder: dir,
  runtime: "fake",
});
seeding(agentService.db).run("update agent set role = 'main' where id = ?", [
  main,
]);
const mainSessionTools = () => listAgentTools(agentService, main);

const digestsOf = (tools: Listed) =>
  Object.fromEntries(
    tools
      .filter((t) => t.name in DIGESTS)
      .map((t) => [t.name, digest("sha256", JSON.stringify(t), 16)])
  );

const ListedToolShape = z.object({
  annotations: z.object({ readOnlyHint: z.boolean() }),
  description: z.string(),
  name: z.string(),
});
const RpcToolsListSchema = z.object({
  result: z.object({
    tools: z.array(
      z.custom<Listed[number]>((v) => ListedToolShape.safeParse(v).success)
    ),
  }),
});

const stubMainCaller = (): Caller => ({
  can: {
    actsOnHisTurnOnly: true,
    isHisRead: false,
    requiresSaid: true,
    word: "his",
    writesQuietLine: false,
  },
  reader: { clientId: "test", kind: "app" },
  report: () => undefined,
  server: { mode: "registered-agent-tools" },
});

const mainAgentRow = () => {
  const row = agentOf(agentService.db, main);
  if (!row) {
    throw new Error("missing main agent");
  }
  return row;
};

test("each shared write lists exactly as before on the connector and through the agent tool server", async () => {
  const res = await rpc(await token(), "tools/list");
  const connector = digestsOf(RpcToolsListSchema.parse(res.json).result.tools);
  // His own Life's main session and a worker: the reads beside their agent tool server (`isReadingThisLife`).
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  const agentTool = digestsOf(await mainSessionTools());
  const worker = digestsOf(
    await listAgentTools(
      agentService,
      register(agentService, {
        brief: "Test brief",
        folder: dir,
        runtime: "fake",
      })
    )
  );
  own.mockRestore();
  expect(
    Object.fromEntries(
      Object.keys(DIGESTS).map((name) => [
        name,
        {
          agentTool: agentTool[name],
          connector: connector[name],
          ...(worker[name] === undefined ? {} : { worker: worker[name] }),
        },
      ])
    )
  ).toEqual(DIGESTS);
});

test("each shared write has one text: the connector shows its line, the agent tool server its role line then the same, or its whole text with no reads beside it", async () => {
  const res = await rpc(await token(), "tools/list");
  const connector: Listed = RpcToolsListSchema.parse(res.json).result.tools;
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  const agentTool: Listed = await mainSessionTools();
  own.mockReturnValue(false);
  const noReads: Listed = await mainSessionTools();
  own.mockRestore();
  const said = (tools: Listed, name: string) =>
    tools.find((t) => t.name === name)?.description;
  const words =
    "on {{owner}}'s words (`said`, {{owner}}'s own words from this or a recent ask): ";
  for (const w of SHARED) {
    const [line, page] = saysOf(w.says);
    // The main session passes his words wherever a write takes `said`, a card's optional one included.
    const hasSaid = "said" in inputAt(w.input, w.agentTool).shape;
    const role =
      w.allowedAgentRoles.join(",") === "main"
        ? `The main session only, ${words}`
        : hasSaid
          ? `The main session, ${words}`
          : "";
    expect([w.name, said(connector, w.name)]).toEqual([
      w.name,
      namingOwner(descriptionOf(w.name, line, page !== undefined, w.isHisOnly)),
    ]);
    expect([w.name, said(agentTool, w.name)]).toEqual([
      w.name,
      namingOwner(descriptionOf(w.name, `${role}${line}`, page !== undefined)),
    ]);
    expect([w.name, said(noReads, w.name)]).toEqual([
      w.name,
      namingOwner(
        page === undefined ? `${role}${line}` : `${role}${line}\n\n${page}`
      ),
    ]);
  }
});

// worker-said-line-only-where-checked: a worker is told to quote its assignment's words only where `said` is required
// (`change_setting`), never on a card, whose optional `said` is the main session's alone.
test("a worker is told to quote the owner's words on change_setting, not on submit_request_for_owner", async () => {
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  const worker: Listed = await listAgentTools(
    agentService,
    register(agentService, {
      brief: "Test brief",
      folder: dir,
      runtime: "fake",
    })
  );
  own.mockRestore();
  const quotes = (name: string) =>
    worker
      .find((t) => t.name === name)
      ?.description.startsWith("In `said`, quote the owner's words");
  expect([
    quotes("change_setting"),
    quotes("submit_request_for_owner"),
  ]).toEqual([true, false]);
});

// typed-card-only-from-his-app: his typed card is his phone's alone, never the main session's, even forced in.
test("the agent tool server's submit_request_for_owner shows no `typed`, and its caller refuses one forced in", async () => {
  const listed = (await mainSessionTools()).find(
    (t) => t.name === "submit_request_for_owner"
  );
  expect(listed?.inputSchema?.properties).not.toHaveProperty("typed");
  const caller = agentToolCallerOf(
    agentService,
    mainAgentRow(),
    on(agentService, main),
    undefined,
    stubMainCaller()
  );
  await expect(
    caller.submitRequestForOwner({
      typed: { draft: { channel: "whatsapp", text: "Hi", to: "Mai" } },
    })
  ).rejects.toThrow(TYPED_ONLY_REFUSAL);
});

// send-on-his-ask: only the main session, quoting his words of this very ask, sends a card at once (21 Dec 2026).
test("send-on-his-ask: `sendNow` is the main session's alone, on his words of this turn; the connector has no `sendNow`", async () => {
  const card = {
    context: "He asked.",
    deadline: new Date(Date.now() + 3_600_000).toISOString(),
    draft: { channel: "whatsapp", text: "On my way", to: "Kit" },
    onSilence: "wait",
    options: [
      { id: "send", label: "Send", outgoing: true as const },
      { id: "wait", label: "Don't send" },
    ],
    question: "Send this to Kit?",
    sendNow: true as const,
    title: "Tell Kit",
  };
  expect(
    inputAt(SUBMIT_REQUEST_FOR_OWNER.input, SUBMIT_REQUEST_FOR_OWNER.connector)
      .shape
  ).not.toHaveProperty("sendNow");
  await expect(
    SUBMIT_REQUEST_FOR_OWNER.run(
      { ...card, said: "Tell Kit I'm on my way" },
      await callerForRole("worker", "Tell Kit I'm on my way")
    )
  ).rejects.toThrow("may use sendNow");
  // The main session's route checks his words of a turn first: none open here, so nothing is asked.
  await expect(
    SUBMIT_REQUEST_FOR_OWNER.run(
      { ...card, said: "Tell Kit I'm on my way" },
      await callerForRole("main")
    )
  ).rejects.toThrow("acts only on a turn of his words");
  // On a turn, only his words of that very turn: no paraphrase, no earlier ask, nothing.
  const turn = 9_901;
  turnsIn(agentService.db).set(turn, {
    acts: [],
    entry: turn,
    followUps: new Map(),
    isTap: false,
    say: () => undefined,
    words: [
      {
        ask: "test-send",
        isSpoken: false,
        screen: "null",
        text: "What did Kit reply? Tell Kit I'm on my way",
      },
    ],
  });
  try {
    expect(
      hisWordsOfThisTurn(agentService, turn, "Tell Kit I'm on my way")
    ).toBe("Tell Kit I'm on my way");
    for (const said of [undefined, "  ", "Say to Kit I am coming"]) {
      expect(() => hisWordsOfThisTurn(agentService, turn, said)).toThrow(
        "rests on his words of this ask alone"
      );
    }
    // Words he only tapped, which Life wrote, approve no send and no deletion; asked in his own words they do.
    const [words] = turnsIn(agentService.db).get(turn)?.words ?? [];
    if (words) words.isTap = true;
    expect(() =>
      hisWordsOfThisTurn(agentService, turn, "Tell Kit I'm on my way")
    ).toThrow("he only tapped these words");
    expect(() =>
      hisWordsIn(agentService, turn, "Tell Kit I'm on my way", "consent")
    ).toThrow("he only tapped these words");
    // Typed words steered into the tap's turn lend it nothing: not by standing in for it, nor by holding a part of it.
    const typed = {
      ask: "test-typed",
      isSpoken: false,
      screen: "null",
      text: "Kit, on my way or not?",
    };
    const state = turnsIn(agentService.db).get(turn);
    state?.words.push(typed);
    for (const said of ["Tell Kit I'm on my way", "on my way"]) {
      expect(() => hisWordsIn(agentService, turn, said, "consent")).toThrow(
        "he only tapped these words"
      );
      expect(() => hisWordsOfThisTurn(agentService, turn, said)).toThrow(
        "he only tapped these words"
      );
    }
    // Consent is a quote: a paraphrase never rests on his last words.
    expect(() =>
      hisWordsIn(agentService, turn, "He agreed", "consent")
    ).toThrow("in his own words");
    // The very words of the tap, typed by him, are his.
    typed.text = "Tell Kit I'm on my way";
    expect(
      hisWordsOfThisTurn(agentService, turn, "Tell Kit I'm on my way")
    ).toBe("Tell Kit I'm on my way");
    state?.words.pop();
    expect(hisWordsIn(agentService, turn, "Tell Kit I'm on my way")).toBe(
      "Tell Kit I'm on my way"
    );
    if (words) words.isTap = false;
    expect(
      hisWordsIn(agentService, turn, "Tell Kit I'm on my way", "consent")
    ).toBe("Tell Kit I'm on my way");
    // His Stop: nothing is sent on that ask.
    if (state) state.isStopped = true;
    expect(() =>
      hisWordsOfThisTurn(agentService, turn, "Tell Kit I'm on my way")
    ).toThrow("he stopped this ask");
  } finally {
    turnsIn(agentService.db).delete(turn);
  }
});

/** A caller of `change_setting` as each surface builds it: a plain app on his token, his phone, or an agent. */
const settingCaller = (
  isHisPhone: boolean,
  word: "his" | "agent" = "his"
): WriteCaller => ({
  ...connectorCallerOf({
    can: {
      actsOnHisTurnOnly: false,
      isHisRead: word === "his",
      requiresSaid: false,
      word,
      writesQuietLine: false,
    },
    isHisPhone,
    reader: { clientId: "test", kind: "app" },
    report: () => undefined,
    server: { mode: "connector" },
  }),
  acted: () => undefined,
  askedVia: { via: "connector", why: "test" },
  hisWords: (said?: string) => said ?? "",
  isSpoken: () => false,
});

const BEFORE_SETTINGS = readSettings();
const REMINDER_TEST_MINUTES = 5;
const MARGIN_TEST_HOURS = 6;
const PAGE_HEAD = 80;

/** A caller of the agent tool server: the main session, or a worker whose assignment was handed his words `said` (none: Life opened it). */
async function callerForRole(
  role: "main" | "worker",
  said?: string
): Promise<WriteCaller> {
  if (role === "main") {
    return agentToolCallerOf(
      agentService,
      mainAgentRow(),
      on(agentService, main),
      undefined,
      stubMainCaller()
    );
  }
  const worker = register(agentService, {
    brief: `Test worker ${crypto.randomUUID()}`,
    folder: dir,
    runtime: "fake",
  });
  const s = on(agentService, worker);
  if (said !== undefined) {
    await handWords(agentService, s.id, said);
  }
  return agentToolCallerOf(agentService, null, s, undefined, {
    can: {
      actsOnHisTurnOnly: false,
      isHisRead: false,
      requiresSaid: false,
      word: "agent",
      writesQuietLine: true,
    },
    reader: { clientId: "test", kind: "app" },
    report: () => undefined,
    server: { mode: "connector" },
  });
}

describe("messaging switches and worker setting refusals", (): void => {
  test("messaging-switches-and-worker-refusals: keeps main-turn, non-blank words, and leaves confirmation checks", async (): Promise<void> => {
    const on = {
      changes: [{ key: "messaging.readReceipts", value: { whatsapp: true } }],
    };
    const mainCaller = await callerForRole("main");
    const workerCaller = await callerForRole("worker", "Draft my replies");
    await expect(
      CHANGE_SETTING.run({ ...on, said: "Turn on read receipts" }, mainCaller)
    ).rejects.toThrow("Not done");
    await expect(
      CHANGE_SETTING.run({ ...on, said: "   " }, workerCaller)
    ).rejects.toThrow("quote his words from this assignment");
    await expect(
      CHANGE_SETTING.run(
        {
          changes: [{ key: "messaging.agentReplies", value: true }],
          said: "Draft my replies",
        },
        workerCaller
      )
    ).rejects.toThrow("typed words");
    expect(readMessagingSignals("whatsapp").readReceipts).toBe(false);
  });
});

describe("messaging switches and worker setting writes", (): void => {
  test("messaging-switches-by-words: retired phone rule lets non-phone apps change a switch on his words", async (): Promise<void> => {
    const on = {
      changes: [{ key: "messaging.readReceipts", value: { whatsapp: true } }],
    };
    try {
      const byWords = await CHANGE_SETTING.run(
        { ...on, said: "Turn on WhatsApp read receipts" },
        settingCaller(false)
      );
      expect(byWords).toStrictEqual([
        {
          default: {},
          key: "messaging.readReceipts",
          value: { whatsapp: true },
        },
      ]);
      const now = await CHANGE_SETTING.run(on, settingCaller(true));
      expect(now).toStrictEqual([
        {
          default: {},
          key: "messaging.readReceipts",
          value: { whatsapp: true },
        },
      ]);
      expectWire("change_setting", now);
      expect(readMessagingSignals("whatsapp")).toStrictEqual({
        readReceipts: true,
        typing: false,
      });
    } finally {
      writeSettings(SETTINGS, BEFORE_SETTINGS);
      await rm(OWNER_CHANGES, { force: true });
    }
  });
});

describe("a worker's words on change_setting", (): void => {
  test("worker-settings-set-and-reset: a worker sets a setting on his words, then resets it on his words", async (): Promise<void> => {
    const workerCaller = await callerForRole(
      "worker",
      "Remind me 5 minutes ahead. Later: Reset the reminder to default"
    );
    try {
      await CHANGE_SETTING.run(
        {
          changes: [
            {
              key: "preferences.calendarReminderMinutes",
              value: REMINDER_TEST_MINUTES,
            },
          ],
          said: "Remind me 5 minutes ahead",
        },
        workerCaller
      );
      expect(rowsOf(OWNER_CHANGES, OwnerChange).at(-1)).toMatchObject({
        act: "setting",
        allowedBy: "Remind me 5 minutes ahead",
        from: "agent",
        ref: "preferences.calendarReminderMinutes",
        what: "preferences.calendarReminderMinutes set to 5 (was 30)",
      });
      await CHANGE_SETTING.run(
        {
          changes: [
            { key: "preferences.calendarReminderMinutes", value: undefined },
          ],
          said: "Reset the reminder to default",
        },
        workerCaller
      );
      expect(rowsOf(OWNER_CHANGES, OwnerChange).at(-1)).toMatchObject({
        act: "setting",
        allowedBy: "Reset the reminder to default",
        from: "agent",
        ref: "preferences.calendarReminderMinutes",
        what: "preferences.calendarReminderMinutes reset to default 30 (was 5)",
      });
    } finally {
      writeSettings(SETTINGS, BEFORE_SETTINGS);
      await rm(OWNER_CHANGES, { force: true });
    }
  });
});

describe("a worker's setting rests on its assignment's words", (): void => {
  test("worker-setting-words-from-assignment: a worker changes a setting only on a quote of the words he gave its assignment", async (): Promise<void> => {
    const ask = {
      changes: [
        {
          key: "preferences.calendarReminderMinutes",
          value: REMINDER_TEST_MINUTES,
        },
      ],
    };
    try {
      await CHANGE_SETTING.run(
        { ...ask, said: "remind me 5 minutes ahead" },
        await callerForRole(
          "worker",
          "Please remind me 5 minutes ahead from now on."
        )
      );
      expect(rowsOf(OWNER_CHANGES, OwnerChange).at(-1)).toMatchObject({
        allowedBy: "remind me 5 minutes ahead",
        from: "agent",
        ref: "preferences.calendarReminderMinutes",
      });
      // Words he never gave this assignment.
      await expect(
        CHANGE_SETTING.run(
          { ...ask, said: "Remind me 5 minutes ahead" },
          await callerForRole("worker", "Book the dentist for Tuesday")
        )
      ).rejects.toThrow("quote his words from this assignment");
      // Work Life opened holds no words of his.
      await expect(
        CHANGE_SETTING.run(
          { ...ask, said: "Remind me 5 minutes ahead" },
          await callerForRole("worker")
        )
      ).rejects.toThrow("this assignment holds no words of his");
    } finally {
      writeSettings(SETTINGS, BEFORE_SETTINGS);
      await rm(OWNER_CHANGES, { force: true });
    }
  });
});

describe("typed-only settings through a worker", (): void => {
  test("worker-typed-only-setting: a worker never changes a typed-only setting, for it can't show he typed the words; an ordinary one it does", async (): Promise<void> => {
    const worker = await callerForRole(
      "worker",
      "Show my screen on my phone and remind me 5 minutes ahead"
    );
    try {
      await expect(
        CHANGE_SETTING.run(
          {
            changes: [{ key: "host.screenOnPhone", value: true }],
            said: "Show my screen on my phone",
          },
          worker
        )
      ).rejects.toThrow("only on typed words");
      expect(rowsOf(OWNER_CHANGES, OwnerChange)).toStrictEqual([]);
      await CHANGE_SETTING.run(
        {
          changes: [
            {
              key: "preferences.calendarReminderMinutes",
              value: REMINDER_TEST_MINUTES,
            },
          ],
          said: "remind me 5 minutes ahead",
        },
        worker
      );
      expect(readSettings().preferences?.calendarReminderMinutes).toBe(
        REMINDER_TEST_MINUTES
      );
    } finally {
      writeSettings(SETTINGS, BEFORE_SETTINGS);
      await rm(OWNER_CHANGES, { force: true });
    }
  });
});

describe("worker MCP change_setting", (): void => {
  test("worker-mcp-change-setting: a registered worker calls change_setting over its MCP server with his words, and cannot pass confirmed or widen leaves", async (): Promise<void> => {
    rmSync(LEDGER, { force: true });
    seeding(agentService.db).run("delete from cursor");
    const testService = setup();
    const worker = register(testService.agentService, {
      brief: "Test brief: worker settings",
      folder: dir,
      runtime: "fake",
    });
    await handWords(
      testService.agentService,
      on(testService.agentService, worker).id,
      "Read from March 2021. Draft my replies. And push cards 6 hours before their deadline"
    );
    const callWorker = (args: unknown): Promise<string> =>
      callAgentToolOf(testService, worker, "change_setting", args);
    try {
      expect(
        await callWorker({
          changes: [{ key: "backfillFrom", value: "2021-03-01" }],
          confirmed: true,
          said: "Read from March 2021",
        })
      ).toContain('"isError":true');
      expect(
        await callWorker({
          changes: [
            {
              key: "preferences.calendarReminderMinutes",
              value: REMINDER_TEST_MINUTES,
            },
          ],
        })
      ).toContain('"isError":true');
      expect(
        await callWorker({
          changes: [{ key: "messaging.agentReplies", value: true }],
          said: "Draft my replies",
        })
      ).toContain('"isError":true');
      const ok = await callWorker({
        changes: [
          {
            key: "preferences.cardDeadlineMarginHours",
            value: MARGIN_TEST_HOURS,
          },
        ],
        said: "Push cards 6 hours before their deadline",
      });
      expect(ok).toContain('"isError":false');
      expect(rowsOf(OWNER_CHANGES, OwnerChange).at(-1)).toMatchObject({
        act: "setting",
        allowedBy: "push cards 6 hours before their deadline",
        from: "agent",
        ref: "preferences.cardDeadlineMarginHours",
        what: "preferences.cardDeadlineMarginHours set to 6 (was 3)",
      });
    } finally {
      writeSettings(SETTINGS, BEFORE_SETTINGS);
      await rm(OWNER_CHANGES, { force: true });
    }
  });
});

// chat-marks-his-words: Ask Life marks a chat on his words of this ask, never on words he did not say.
test("chat-marks-his-words: the agent tool server's change_local_chat_state writes on his words and refuses words of no ask", async () => {
  const quiet = { notify: "quiet" as const, person: "person:mai" };
  const agentTool = agentToolCallerOf(
    agentService,
    mainAgentRow(),
    on(agentService, main),
    undefined,
    stubMainCaller()
  );
  await expect(
    CHANGE_LOCAL_CHAT_STATE.run({ ...quiet, said: "Make Mai quiet" }, agentTool)
  ).rejects.toThrow("Not done");
  const acted: unknown[] = [];
  const baseAskLife = await callerForRole("main");
  const askLife: WriteCaller = {
    ...baseAskLife,
    acted: (a) => {
      acted.push(a);
    },
    byOf: (said?: string) => ({ from: "spoken", said: said ?? "" }),
  };
  try {
    await CHANGE_LOCAL_CHAT_STATE.run(
      { ...quiet, said: "Make Mai quiet" },
      askLife
    );
    expect(readChatMarks().people["person:mai"]).toEqual({ notify: "quiet" });
    expect(
      rowsOf(OWNER_CHANGES, OwnerChange)
        .filter((c) => c.act === "chat-marks")
        .map((c) => [c.allowedBy, c.from, c.ref])
    ).toEqual([["Make Mai quiet", "spoken", "person:mai"]]);
    expect(acted).toEqual([
      { kind: "done", what: "Changed chat marks in Life" },
    ]);
  } finally {
    for (const f of [CHAT_MARKS, CHAT_READ_THROUGH, OWNER_CHANGES]) {
      rmSync(f, { force: true });
    }
  }
});

/** What `fetch(ref)` answers on agent `id`'s reads beside its agent tool server, in his own Life. */
async function fetchAtReads(id: string, ref: string) {
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  try {
    return await fetchAtReadsOf(agentService, id, ref);
  } finally {
    own.mockRestore();
  }
}

test("the reads beside an agent tool server open the tool pages of the shared writes its role holds, and name them on a miss", async () => {
  const page = namingOwner(saysOf(CHANGE_SETTING.says)[1] ?? "");
  expect(await fetchAtReads(main, "ask/change_setting")).toContain(
    page.slice(0, PAGE_HEAD)
  );
  const worker = register(agentService, {
    brief: "Test brief: a made-up worker",
    folder: dir,
    runtime: "fake",
  });
  expect(await fetchAtReads(worker, "ask/change_setting")).toContain(
    page.slice(0, PAGE_HEAD)
  );
  const missed = await fetchAtReads(worker, "ask/revoke_paired_app");
  expect(missed).toContain("no page ask/revoke_paired_app");
  expect(missed).toContain("ask/change_setting");
  expect(missed).toContain("ask/submit_request_for_owner");
  expect(missed).toContain("ask/correct_memory");
});

test("a deletion asks for his words as consent, which an answer he only tapped never is", async () => {
  const caller: WriteCaller = {
    ...(await callerForRole("main")),
    hisWords: (_said, mode) => {
      throw new Error(`asked for ${mode}`);
    },
  };
  await expect(
    DELETE_FROM_MEMORY.run({ refs: ["thread:1"], said: "Yes" }, caller)
  ).rejects.toThrow("asked for consent");
});

test("worker-chat-marks: a worker logs from=agent, requires assignment words, and has the main session's chat mark fields", async () => {
  const spamChat = "chat:whatsapp|spam1@s.whatsapp.net";
  const assignmentWords = "Disable notifications and pin spam contacts";
  const workerCaller = await callerForRole("worker", assignmentWords);
  try {
    // Refuses words not quoting the assignment.
    await expect(
      CHANGE_LOCAL_CHAT_STATE.run(
        {
          chats: [{ chat: spamChat }],
          notify: "off",
          said: "Words he never gave this worker",
        },
        workerCaller
      )
    ).rejects.toThrow("quote his words from this assignment");

    // Allowed: notify and pin on his quoted words.
    await CHANGE_LOCAL_CHAT_STATE.run(
      {
        chats: [{ chat: spamChat }],
        notify: "off",
        pinned: 1,
        said: assignmentWords,
      },
      workerCaller
    );
    expect(readChatMarks().chats[spamChat]).toEqual({
      notify: "off",
      pinned: 1,
    });
    expect(
      rowsOf(OWNER_CHANGES, OwnerChange)
        .filter((c) => c.act === "chat-marks")
        .map((c) => [c.allowedBy, c.from, c.ref])
    ).toEqual([
      [assignmentWords, "agent", spamChat],
      [assignmentWords, "agent", spamChat],
    ]);
  } finally {
    for (const f of [CHAT_MARKS, CHAT_READ_THROUGH, OWNER_CHANGES]) {
      rmSync(f, { force: true });
    }
  }
});
