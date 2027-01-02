import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { agentInRole } from "../../agent-service-reads/agent-service-read";
import { READS_THREAD_PREFIXES } from "../../agent-service-reads/t3-thread-class";
import { threadEntriesAskedIn } from "../../agent-service-reads/thread-reads";
import * as reporting from "../../core/developer-reporting";
import * as lifeLog from "../../core/log";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { setSettings } from "../../core/settings";
import { readLifeConversation } from "../../host/life-thread/life-thread";
import { presentThreadFailure } from "../../wire/main-session-wire";
import type { Runtime } from "../contracts/contract";
import { PrePromptCancelled } from "../contracts/contract";
import { T3CallFailed } from "../runtimes/t3/t3-client";
import { t3RuntimesOf } from "../runtimes/t3/t3-runtime";
import { T3ServerRefused } from "../runtimes/t3/t3-server";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import { fakeT3Runtime as fakeT3 } from "../test-support/t3-runtime-harness";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  advance,
  seeding,
  setup,
  askedOf,
} from "../test-support/test-agent-service";
import {
  isHostUpdatedHandled,
  recordVerifiedHostUpdate,
  runPendingHostUpdatedTurn,
} from "./host-updated-turn";
import { askLife } from "./main-session";
import { COULD_NOT_START } from "./main-turn-end";
import { chatPrefix } from "./plugin-chat-record";
import { runChatTurn } from "./plugin-chat-turn";

// Acceptance cases 1, 2, 6: classified pre-prompt refusals show fixed owner lines, one action each,
// fixed telemetry categories, only check_unavailable is resumable, and raw block/provider text stays in logs only.

let t: TestAgentService;
beforeEach(() => {
  t = setup();
});
afterAll(() => setSettings({ agentService: null }));

const LIFE_SETTINGS = {
  hostedWebSearchOffThreads: [...READS_THREAD_PREFIXES],
  personalConfig: false,
  toolHooks: [{ argv: ["guard"], event: "preToolUse" }],
};

const baseProvider = (overrides: Record<string, unknown> = {}) => ({
  auth: { status: "authenticated", type: "chatgpt" },
  displayName: "Codex",
  driver: "codex",
  enabled: true,
  hostHooks: {
    hostInstructions: true,
    personalConfigOff: true,
    toolHooks: true,
  },
  installed: true,
  setup: { canAuthenticate: true },
  instanceId: "codex",
  models: [
    {
      capabilities: {
        optionDescriptors: [
          {
            id: "reasoningEffort",
            label: "Reasoning",
            options: [{ id: "medium", isDefault: true, label: "Medium" }],
            role: "reasoning",
            type: "select",
          },
        ],
      },
      isDefault: true,
      name: "GPT-6.3-Astra",
      slug: "gpt-6.3-astra",
    },
  ],
  status: "ready",
  ...overrides,
});

function withT3Config(config: () => Promise<unknown>, onRefresh?: () => void) {
  const harness = fakeT3();
  const baseClientOf = harness.deps.clientOf;
  const set = t3RuntimesOf({
    ...harness.deps,
    clientOf: (endpoint) => {
      const client = baseClientOf(endpoint);
      return {
        ...client,
        config,
        refreshProvider: () => {
          onRefresh?.();
          return Promise.resolve();
        },
      };
    },
  });
  t.agentService.runtimes = {};
  t.agentService.instances = set;
}

test("p0-1-classified-pre-prompt-refusals: every reason shows its fixed line, action, resumability and telemetry category; unknown stays generic", async () => {
  const reports = spyOn(reporting, "reportToDeveloper").mockImplementation(
    () => undefined
  );
  const logged = spyOn(lifeLog, "log");
  try {
    // 1. signed_out
    setSettings({
      agentService: {
        defaultSelection: { instanceId: "codex", model: "gpt-6.3-astra" },
      },
    });
    withT3Config(() =>
      Promise.resolve({
        providers: [
          baseProvider({
            auth: { status: "unauthenticated" },
            message: "SECRET_RAW_PATH /Users/private/token",
            status: "error",
          }),
        ],
        settings: LIFE_SETTINGS,
      })
    );
    const signedOut = await askLife(
      t.agentService,
      { key: "refuse-signed-out", words: "Check my day" },
      () => undefined
    );
    expect(signedOut).toMatchObject({
      action: "sign_in_on_computer",
      kind: "error",
      what: "On your computer, open Life’s menu and choose AI accounts. Sign in to Codex, then ask again.",
    });
    expect("code" in signedOut ? signedOut.code : undefined).toBeUndefined();
    expect(JSON.stringify(signedOut)).not.toContain("SECRET_RAW_PATH");
    expect(reports.mock.calls.at(-1)?.[1]).toBe("ask_refused_signed_out");

    // 2. memory_only (DeepSeek-only setup, Acceptance case 6)
    setSettings({
      agentService: { setupProvider: "none" },
      engine: "openrouter",
    });
    const memoryOnly = await askLife(
      t.agentService,
      { key: "refuse-memory-only", words: "Check my day" },
      () => undefined
    );
    expect(memoryOnly).toMatchObject({
      action: "open_agents_settings",
      kind: "error",
      what: "DeepSeek covers memory only. Choose an account for Ask Life.",
    });
    expect("code" in memoryOnly ? memoryOnly.code : undefined).toBeUndefined();
    expect(reports.mock.calls.at(-1)?.[1]).toBe("ask_refused_memory_only");

    // 3. account_mismatch (existing Codex main session vs Claude setupProvider)
    setSettings({
      agentService: { setupProvider: "claudeAgent" },
    });
    seeding(t.agentService.db).run(
      "insert into agent (id, brief, folder, runtime, role, status, created_at) values ('agt_main_mismatch', 'main', '/tmp', 'codex', 'main', 'active', '2026-12-20T00:00:00Z')"
    );
    withT3Config(() =>
      Promise.resolve({
        providers: [
          baseProvider(),
          baseProvider({
            auth: { status: "authenticated", type: "pro" },
            displayName: "Claude",
            driver: "claudeAgent",
            instanceId: "claudeAgent",
          }),
        ],
        settings: LIFE_SETTINGS,
      })
    );
    const mismatch = await askLife(
      t.agentService,
      { key: "refuse-mismatch", words: "Check my day" },
      () => undefined
    );
    expect(mismatch).toMatchObject({
      action: "open_agents_settings",
      kind: "error",
      what: "Ask Life is set to a different account than this session. Choose one in Settings › AI usage.",
    });
    expect("code" in mismatch ? mismatch.code : undefined).toBeUndefined();
    expect(reports.mock.calls.at(-1)?.[1]).toBe("ask_refused_account_mismatch");
    seeding(t.agentService.db).run("delete from agent where role = 'main'");

    // 4. model_unavailable (model no longer offered)
    setSettings({
      agentService: {
        defaultSelection: { instanceId: "codex", model: "retired-model-9" },
      },
    });
    withT3Config(() =>
      Promise.resolve({
        providers: [baseProvider()],
        settings: LIFE_SETTINGS,
      })
    );
    const modelGone = await askLife(
      t.agentService,
      { key: "refuse-model-gone", words: "Check my day" },
      () => undefined
    );
    expect(modelGone).toMatchObject({
      action: "open_agents_settings",
      kind: "error",
      what: "Codex no longer offers retired-model-9. Pick another model.",
    });
    expect("code" in modelGone ? modelGone.code : undefined).toBeUndefined();
    expect(reports.mock.calls.at(-1)?.[1]).toBe(
      "ask_refused_model_unavailable"
    );

    // 5. account_unavailable (removed / not listed in T3)
    setSettings({
      agentService: {
        defaultSelection: { instanceId: "codex", model: "gpt-6.3-astra" },
      },
    });
    withT3Config(() =>
      Promise.resolve({
        providers: [],
        settings: LIFE_SETTINGS,
      })
    );
    const accountGone = await askLife(
      t.agentService,
      { key: "refuse-account-gone", words: "Check my day" },
      () => undefined
    );
    expect(accountGone).toMatchObject({
      action: "open_ai_accounts",
      kind: "error",
      what: "Codex isn't available on your computer now.",
    });
    expect(
      "code" in accountGone ? accountGone.code : undefined
    ).toBeUndefined();
    expect(reports.mock.calls.at(-1)?.[1]).toBe(
      "ask_refused_account_unavailable"
    );

    // 6. missing_host_hooks
    withT3Config(() =>
      Promise.resolve({
        providers: [
          baseProvider({
            hostHooks: {
              hostInstructions: true,
              personalConfigOff: false,
              toolHooks: false,
            },
          }),
        ],
        settings: LIFE_SETTINGS,
      })
    );
    const missingHooks = await askLife(
      t.agentService,
      { key: "refuse-missing-hooks", words: "Check my day" },
      () => undefined
    );
    expect(missingHooks).toMatchObject({
      action: "open_ai_accounts",
      kind: "error",
      what: "Life can't run safely on Codex right now.",
    });
    expect(
      "code" in missingHooks ? missingHooks.code : undefined
    ).toBeUndefined();
    expect(reports.mock.calls.at(-1)?.[1]).toBe(
      "ask_refused_missing_host_hooks"
    );

    // 7. check_unavailable (T3CallFailed transport/catalog failure -> ONLY resumable refusal)
    withT3Config(() =>
      Promise.reject(new T3CallFailed("ECONNREFUSED 127.0.0.1:49999", "lost"))
    );
    const checkDown = await askLife(
      t.agentService,
      { key: "refuse-check-down", words: "Check my day" },
      () => undefined
    );
    expect(checkDown).toMatchObject({
      code: "interrupted",
      kind: "error",
      what: "Life couldn't check your AI account. Try again in a moment.",
    });
    expect(
      "action" in checkDown ? checkDown.action : undefined
    ).toBeUndefined();
    expect(JSON.stringify(checkDown)).not.toContain("ECONNREFUSED");
    expect(reports.mock.calls.at(-1)?.[1]).toBe(
      "ask_refused_check_unavailable"
    );

    // 8. Unexpected exception during production T3 checkSelection stays generic (NOT check_unavailable, NOT resumable)
    let configCalls = 0;
    withT3Config(() => {
      configCalls += 1;
      if (configCalls === 1) {
        return Promise.resolve({
          providers: [baseProvider()],
          settings: LIFE_SETTINGS,
        });
      }
      return Promise.reject(new Error("INTERNAL_SECRET_STACK_TRACE"));
    });
    const unknown = await askLife(
      t.agentService,
      { key: "refuse-unknown", words: "Check my day" },
      () => undefined
    );
    expect(configCalls).toBeGreaterThanOrEqual(2);
    expect(unknown).toMatchObject({
      kind: "error",
      what: COULD_NOT_START,
    });
    expect("action" in unknown ? unknown.action : undefined).toBeUndefined();
    expect("code" in unknown ? unknown.code : undefined).toBeUndefined();
    expect(JSON.stringify(unknown)).not.toContain(
      "INTERNAL_SECRET_STACK_TRACE"
    );
    expect(reports.mock.calls.at(-1)?.[1]).toBe("ask_start_failed");
    expect(
      logged.mock.calls.some(
        ([kind, fields]) =>
          kind === "agent-service.turn" &&
          fields?.what === "main.failed" &&
          String(fields.why).includes("INTERNAL_SECRET_STACK_TRACE")
      )
    ).toBe(true);
  } finally {
    reports.mockRestore();
    logged.mockRestore();
  }
});

test("p0-1-refused-first-ask-checks-runtime-once: refused first ask carries classified refusal with zero extra runtime checks", async () => {
  const reports = spyOn(reporting, "reportToDeveloper").mockImplementation(
    () => undefined
  );
  try {
    // 1. Direct runtime refusal counter with no standing main agent yet.
    const fake = fakeRuntime();
    let refusalCalls = 0;
    const runtime: Runtime = {
      ...fake.runtime,
      refusal: () => {
        refusalCalls += 1;
        return Promise.resolve({
          detail: "Codex needs sign-in",
          refusal: { program: "Codex", reason: "signed_out" },
        });
      },
    };
    t.agentService.instances = undefined;
    t.agentService.runtimes = { codex: runtime };
    setSettings({
      agentService: {
        defaultSelection: { instanceId: "codex", model: "gpt-6.3-astra" },
      },
    });
    const first = await askLife(
      t.agentService,
      { key: "first-ask-single-check", words: "Hello" },
      () => undefined
    );
    expect(refusalCalls).toBe(1);
    expect(first).toMatchObject({
      action: "sign_in_on_computer",
      kind: "error",
      what: "On your computer, open Life’s menu and choose AI accounts. Sign in to Codex, then ask again.",
    });
    expect(reports.mock.calls.at(-1)?.[1]).toBe("ask_refused_signed_out");

    // 2. Real T3 runtime path: signed-out first ask triggers at most one interactive refreshProvider.
    let refreshCount = 0;
    withT3Config(
      () =>
        Promise.resolve({
          providers: [
            baseProvider({
              auth: { status: "unauthenticated" },
              status: "warning",
            }),
          ],
          settings: LIFE_SETTINGS,
        }),
      () => {
        refreshCount += 1;
      }
    );
    const second = await askLife(
      t.agentService,
      { key: "first-ask-t3-single-refresh", words: "Hello" },
      () => undefined
    );
    expect(refreshCount).toBe(1);
    expect(second).toMatchObject({
      action: "sign_in_on_computer",
      kind: "error",
    });
  } finally {
    reports.mockRestore();
  }
});

test("p0-1-block-raw-text-never-reaches-owner: raw provider text from blockOf is logged only and replaced with fixed refusal", async () => {
  const reports = spyOn(reporting, "reportToDeveloper").mockImplementation(
    () => undefined
  );
  const logged = spyOn(lifeLog, "log");
  rmSync(AGENT_SERVICE_STORE, { force: true });
  const storeDb = openAgentServiceStore(AGENT_SERVICE_STORE);
  const agentService = { ...t.agentService, db: storeDb };
  try {
    const fake = fakeRuntime();
    fake.blocked =
      "RAW_PROVIDER_STDERR: /Users/secret/home/.codex/auth.json EACCES";
    agentService.runtimes = { codex: fake.runtime };
    setSettings({
      agentService: {
        defaultSelection: { instanceId: "codex", model: "gpt-6.3-astra" },
      },
    });
    // First start (no standing main agent yet)
    const first = await askLife(
      agentService,
      { key: "raw-block-first", words: "Hello" },
      () => undefined
    );
    expect(first).toMatchObject({
      action: "open_ai_accounts",
      kind: "error",
      what: "Codex isn't available on your computer now.",
    });
    expect(JSON.stringify(first)).not.toContain("RAW_PROVIDER_STDERR");
    expect(JSON.stringify(first)).not.toContain("auth.json");
    expect(reports.mock.calls.at(-1)?.[1]).toBe(
      "ask_refused_account_unavailable"
    );

    // Existing standing main agent
    seeding(agentService.db).run(
      "insert into agent (id, brief, folder, runtime, role, status, created_at) values ('agt_main_raw', 'main', '/tmp', 'codex', 'main', 'active', '2026-12-20T00:00:00Z')"
    );
    expect(agentInRole(agentService.db, "main")?.runtime).toBe("codex");
    const existing = await askLife(
      agentService,
      { key: "raw-block-existing", words: "Hello again" },
      () => undefined
    );
    expect(existing).toMatchObject({
      action: "open_ai_accounts",
      kind: "error",
      what: "Codex isn't available on your computer now.",
    });
    expect(JSON.stringify(existing)).not.toContain("RAW_PROVIDER_STDERR");
    expect(
      logged.mock.calls.some(
        ([kind, fields]) =>
          kind === "agent-service.turn" &&
          String(fields?.why).includes("RAW_PROVIDER_STDERR")
      )
    ).toBe(true);

    // Thread read surfaces fixed wording and action without raw text.
    advance(1000);
    const convo = await readLifeConversation({ isHisPhone: true });
    if (!("items" in convo)) {
      throw new Error("Expected conversation items");
    }
    const entry = convo.items.find(
      (item) => item.kind === "entry" && item.id === existing.entry
    );
    expect(entry).toMatchObject({
      error: "Codex isn't available on your computer now.",
      failureAction: "open_ai_accounts",
      kind: "entry",
    });
    expect(JSON.stringify(entry)).not.toContain("RAW_PROVIDER_STDERR");
  } finally {
    storeDb.close();
    rmSync(AGENT_SERVICE_STORE, { force: true });
    reports.mockRestore();
    logged.mockRestore();
  }
});

test("p0-1-unexpected-startup-error-stays-generic: an unexpected T3 startup failure is not check_unavailable", async () => {
  const reports = spyOn(reporting, "reportToDeveloper").mockImplementation(
    () => undefined
  );
  try {
    setSettings({
      agentService: {
        defaultSelection: { instanceId: "codex", model: "gpt-6.3-astra" },
      },
    });
    const harness = fakeT3();
    t.agentService.runtimes = {};
    t.agentService.instances = t3RuntimesOf({
      ...harness.deps,
      prepare: () => Promise.reject(new Error("INTERNAL_STARTUP_BUG")),
    });
    const answer = await askLife(
      t.agentService,
      { key: "startup-unexpected", words: "Check my day" },
      () => undefined
    );
    expect(answer).toMatchObject({ kind: "error", what: COULD_NOT_START });
    expect("code" in answer ? answer.code : undefined).toBeUndefined();
    expect(JSON.stringify(answer)).not.toContain("INTERNAL_STARTUP_BUG");
    expect(reports.mock.calls.at(-1)?.[1]).toBe("ask_start_failed");
  } finally {
    reports.mockRestore();
  }
});

test("p0-1-startup-refused-is-check-unavailable: a known T3 startup refusal stays resumable", async () => {
  const reports = spyOn(reporting, "reportToDeveloper").mockImplementation(
    () => undefined
  );
  try {
    setSettings({
      agentService: {
        defaultSelection: { instanceId: "codex", model: "gpt-6.3-astra" },
      },
    });
    const harness = fakeT3();
    t.agentService.runtimes = {};
    t.agentService.instances = t3RuntimesOf({
      ...harness.deps,
      prepare: () => Promise.reject(new T3ServerRefused("port taken")),
    });
    await askLife(
      t.agentService,
      { key: "startup-refused", words: "Check my day" },
      () => undefined
    );
    expect(reports.mock.calls.at(-1)?.[1]).toBe(
      "ask_refused_check_unavailable"
    );
  } finally {
    reports.mockRestore();
  }
});

test("a paused model keeps the ask through restart and Continue carries its words after acceptance", async () => {
  const model = "example/large";
  const selection = { instanceId: "pi", model: `openrouter/${model}` };
  setSettings({ agentService: { defaultSelection: selection } });
  t.agentService.runtimes = {
    pi: {
      ...t.fake.runtime,
      refusal: () =>
        Promise.resolve({
          detail: "waiting",
          refusal: { reason: "model_paused" as const, model: "Large" },
        }),
    },
  };
  const ask = { key: "paused-model", words: "Find the blue book" };
  const first = await askLife(t.agentService, ask, () => undefined);
  expect(first).toMatchObject({
    kind: "error",
    code: "interrupted",
    action: "open_agents_settings",
    what: "Large may now keep a copy. Life stopped using it.",
  });
  if (first.kind !== "error" || first.entry === undefined)
    throw new Error("Missing paused ask");
  const db = openAgentServiceStore(t.path);
  try {
    const agentService = {
      ...t.agentService,
      db,
      runtimes: { pi: t.fake.runtime },
    };
    expect(
      presentThreadFailure(threadEntriesAskedIn(db, "", "9999")[0]?.error, {
        timeZoneOf: () => "UTC",
      })
    ).toMatchObject({ canContinue: true, action: "open_agents_settings" });
    setSettings({ openrouter: { mayKeepCopy: [model] } });
    const { answer } = await askedOf(
      { ...t, agentService },
      { key: "resume-paused", words: "Continue", continues: first.entry },
      (ref) => t.fake.hear(ref, { kind: "words", text: "Found it." })
    );
    expect(t.fake.said.at(-1)?.message).toContain(ask.words);
    expect(answer.kind).toBe("reply");
  } finally {
    db.close();
    setSettings({ openrouter: null });
  }
});

test("scoped pre-prompt refusals surface actionable text in Ask Life, plugin chat and host update without leaking raw errors", async () => {
  const reports = spyOn(reporting, "reportToDeveloper").mockImplementation(
    () => undefined
  );
  const stateDir = mkdtempSync(join(tmpdir(), "life-scoped-refusal-"));
  try {
    setSettings({
      agentService: {
        defaultSelection: { instanceId: "pi", model: "openrouter/test/m" },
      },
    });
    // 1. Ask Life: isolated_unavailable and previous_work_unconfirmed
    for (const [reason, expected] of [
      [
        "isolated_unavailable",
        {
          action: "open_agents_settings",
          category: "ask_refused_account_unavailable",
          code: undefined,
          text: "This can't run in Isolated mode right now. Choose a supported OpenRouter model or switch to Full Access in Settings.",
        },
      ],
      [
        "previous_work_unconfirmed",
        {
          action: undefined,
          category: "ask_refused_check_unavailable",
          code: "interrupted",
          text: "Life couldn't confirm that earlier work on this finished. Check the computer where it ran, or start a new request.",
        },
      ],
    ] as const) {
      t.agentService.runtimes = {
        pi: {
          ...t.fake.runtime,
          talk: () =>
            Promise.reject(
              new PrePromptCancelled("RAW_INTERNAL_DETAIL_DO_NOT_LEAK", {
                reason,
              })
            ),
        },
      };
      const answer = await askLife(
        t.agentService,
        { key: `scoped-${reason}`, words: "Check my notes" },
        () => undefined
      );
      expect(answer).toMatchObject({ kind: "error", what: expected.text });
      expect("action" in answer ? answer.action : undefined).toBe(
        expected.action
      );
      expect("code" in answer ? answer.code : undefined).toBe(expected.code);
      expect(JSON.stringify(answer)).not.toContain(
        "RAW_INTERNAL_DETAIL_DO_NOT_LEAK"
      );
      expect(reports.mock.calls.at(-1)?.[1]).toBe(expected.category);
    }

    // 2. Plugin chat: runChatTurn surfaces scoped refusal text and invokes onRefusal
    const seenRefusals: string[] = [];
    t.agentService.runtimes["plugin-chat"] = {
      ...t.fake.runtime,
      talk: () =>
        Promise.reject(
          new PrePromptCancelled("RAW_PLUGIN_DETAIL", {
            reason: "isolated_unavailable",
          })
        ),
    };
    const chatErr = await runChatTurn(t.agentService, {
      access: true,
      dispatched: () => undefined,
      fresh: true,
      messageId: randomUUID(),
      model: "example/model",
      onRefusal: (line) => {
        seenRefusals.push(line);
      },
      prompt: "Hello",
      signal: new AbortController().signal,
      stillAllowed: () => true,
      switches: {
        accessToLife: true,
        continueConversation: false,
        knowsSituation: false,
      },
      threadId: chatPrefix(true) + randomUUID(),
      update: () => undefined,
    });
    expect(chatErr).toBe(
      "This can't run in Isolated mode right now. Choose a supported OpenRouter model or switch to Full Access in Settings."
    );
    expect(seenRefusals).toEqual([chatErr ?? ""]);

    // 3. Host update: isolated_unavailable settles permanently on first attempt with actionable scoped notice
    const updateDir = join(stateDir, "host-update");
    mkdirSync(updateDir, { recursive: true });
    writeFileSync(
      join(updateDir, "status.json"),
      JSON.stringify({
        at: Date.now(),
        current: "1.9.0",
        dataState: "ok",
        notes: "Release notes",
        phase: "updated",
        platform: "mac",
        stageAt: Date.now(),
        startedAt: Date.now() - 10_000,
        target: "1.9.0",
      })
    );
    const recorded = recordVerifiedHostUpdate(t.agentService.db, {
      readNotes: () => "Release notes",
      stateDir,
    });
    expect(recorded?.key).toBe("host_updated:previous>1.9.0");
    t.agentService.runtimes = {
      pi: {
        ...t.fake.runtime,
        talk: () =>
          Promise.reject(
            new PrePromptCancelled("RAW_HOST_UPDATE_DETAIL", {
              reason: "isolated_unavailable",
            })
          ),
      },
    };
    const out = await runPendingHostUpdatedTurn(t.agentService, {
      isAgentsOn: () => true,
      maxAttempts: 2,
    });
    expect(out.kind).toBe("fallback");
    expect(
      isHostUpdatedHandled(t.agentService.db, "host_updated:previous>1.9.0")
    ).toBe(true);
    const row = t.agentService.db
      .query<{ answer: string }, [string]>(
        "select answer from thread_entry where ask_key = ?"
      )
      .get("host_updated:previous>1.9.0");
    expect(row?.answer).toContain(
      "Life is updated. Your computer has Life 1.9.0."
    );
    expect(row?.answer).toContain(
      "This can't run in Isolated mode right now. Choose a supported OpenRouter model or switch to Full Access in Settings."
    );
    expect(row?.answer).not.toContain("RAW_HOST_UPDATE_DETAIL");
  } finally {
    rmSync(stateDir, { force: true, recursive: true });
    reports.mockRestore();
  }
});
