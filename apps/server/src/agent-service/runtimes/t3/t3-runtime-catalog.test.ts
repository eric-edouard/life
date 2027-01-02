import { expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";

import { z } from "zod";

import { readAgentChoices } from "../../../agent-service-reads/agent-choices";
import { READS_THREAD } from "../../../agent-service-reads/t3-thread-class";
import { AGENT_CHOICES } from "../../../core/paths";
import { readSettings, SETTINGS, writeSettings } from "../../../core/settings";
import { PrePromptCancelled } from "../../contracts/contract";
import {
  expectOneT3Dispatch as expectOneDispatch,
  fakeT3Runtime as fakeT3,
  t3Dispatched as dispatched,
  t3RuntimeOf,
  t3TestAgent as agent,
} from "../../test-support/t3-runtime-harness";
import { readsRefusalOf } from "../tool-guard";
import {
  instructionsOf,
  lifeTitleOf,
  REAL_T3_RUNTIME_DEPS,
  readsLimitOf,
  t3RuntimesOf,
  toolDoorsOf,
} from "./t3-runtime";

test("every session gets the agent tool server's host-armed HTTP door, by the names its tools take", () => {
  const doors = toolDoorsOf("http://127.0.0.1:9");
  const agentService = z
    .object({
      enabled: z.literal(true),
      transport: z.object({
        type: z.literal("http"),
        url: z.string(),
      }),
    })
    .parse(doors.agent_service);
  expect(agentService.transport.url).toBe("http://127.0.0.1:9/mcp/host-armed");
});

test("a read-only turn runs on a thread the send guard holds to Life's tools: a full thread is never resumed by it, its own is (its reminder), and a full turn never resumes it", async () => {
  const f = fakeT3();
  const rt = t3RuntimeOf(f.deps);
  const reader = agent({ isMainSession: false, power: "reads" });
  const r = await rt.talk(reader, "id_1", "x", () => undefined);
  expect(r.ref.startsWith(READS_THREAD)).toBe(true);
  expect(f.calls.find((c) => c.kind === "launch")?.value).toMatchObject({
    threadId: r.ref,
  });
  expect(f.instructionsSet.at(-1)).toMatchObject({
    text: `Test rules.\n\n${readsLimitOf(["agent_service"])}`,
    threadId: r.ref,
  });
  expect(readsRefusalOf(r.ref, "Bash")).toContain("a read-only turn");
  expect(readsRefusalOf(r.ref, "mcp__life_connector__search")).toBeUndefined();
  // A read-only turn never delegates: T3's task tools are refused on its thread like every other tool.
  for (const tool of [
    "mcp__t3-code__delegate_task",
    "mcp__t3_code__task_status",
    "mcp__t3-code__orchestrator_capabilities",
  ]) {
    expect(readsRefusalOf(r.ref, tool)).toContain("a read-only turn");
  }
  f.run(r.ref, "id_2", "completed");
  await r.ended;
  const again = await rt.talk(reader, r.ref, "remind", () => undefined);
  expect(again.ref).toBe(r.ref);
  f.run(r.ref, "id_3", "completed");
  await again.ended;
  const full = await rt.talk(
    agent({ isMainSession: false }),
    r.ref,
    "y",
    () => undefined
  );
  expect(full.ref).not.toBe(r.ref);
  expect(full.ref.startsWith(READS_THREAD)).toBe(false);
  expect(f.instructionsSet.at(-1)?.text).toMatch(
    /^Test rules\.\n\nTasks you delegate/
  );
  expect(readsRefusalOf(full.ref, "Bash")).toBeUndefined();
});

test("a Claude ask runs on T3's Claude instance at its effort, with its rules given to its thread alone", async () => {
  const f = fakeT3();
  const rt = t3RuntimeOf(f.deps, "claudeAgent");
  const r = await rt.talk(
    agent({
      selection: {
        instanceId: "claudeAgent",
        model: "sonnet",
        options: [{ id: "effort", value: "high" }],
      },
    }),
    null,
    "Who is my landlord?",
    () => undefined
  );
  expect(f.calls.find((c) => c.kind === "launch")?.value).toMatchObject({
    modelSelection: {
      instanceId: "claudeAgent",
      model: "sonnet",
      options: [{ id: "effort", value: "high" }],
    },
    runtimeMode: "full-access",
  });
  expect(f.instructionsSet).toHaveLength(1);
  expect(f.instructionsSet[0]?.subject).toBe("agt_test");
  expect(f.instructionsSet[0]?.threadId).toBe(r.ref);
  expect(f.instructionsSet[0]?.text).toMatch(
    /^Test rules\.\n\nLife's built-in skills/
  );
  f.run(r.ref, "id_2", "completed");
  await r.ended;
});

test("Claude and Codex share one embedded T3 server; an instance T3 doesn't list blocks its runtime alone, before its prompt", async () => {
  const f = fakeT3({ unlisted: ["claudeAgent"] });
  let starts = 0;
  const set = t3RuntimesOf({
    ...f.deps,
    start: (settings) => {
      starts += 1;
      return f.deps.start(settings);
    },
  });
  expect(await set.runtime("codex").block()).toBeUndefined();
  expect(await set.runtime("claudeAgent").block()).toBe(
    "claudeAgent isn't ready on the embedded T3: T3 lists no instance claudeAgent"
  );
  // An instance without host instructions is refused like any unlisted one.
  expect(await set.runtime("pi").block()).toContain("pi isn't ready");
  expect(starts).toBe(1);
  // A turn on an unlisted selection is refused before its prompt in T3's words, nothing launched or armed, nothing in its place.
  const refused = set
    .runtime("claudeAgent")
    .talk(
      agent({ selection: { instanceId: "claudeAgent", model: "sonnet" } }),
      null,
      "go",
      () => undefined
    );
  await expect(refused).rejects.toBeInstanceOf(PrePromptCancelled);
  await expect(refused).rejects.toThrow(
    "claudeAgent can't run agents on T3 now (T3 lists no instance claudeAgent)"
  );
  expect(f.calls.filter((c) => c.kind === "launch")).toEqual([]);
  // A poll's read never asks T3 to check again; a turn asks once before it refuses.
  expect(
    f.calls.filter((c) => c.kind === "refresh").map((c) => c.value)
  ).toEqual([{ instanceId: "claudeAgent" }]);
});

test("a model or option T3 no longer offers is refused before the prompt, never replaced; no model runs on the instance's default", async () => {
  const f = fakeT3();
  const rt = t3RuntimeOf(f.deps);
  for (const selection of [
    { instanceId: "codex", model: "gone-model" },
    {
      instanceId: "codex",
      model: "gpt-test",
      options: [{ id: "reasoningEffort", value: "abyssal" }],
    },
  ]) {
    await expect(
      rt.talk(agent({ selection }), null, "go", () => undefined)
    ).rejects.toBeInstanceOf(PrePromptCancelled);
  }
  expect(f.calls.filter((c) => c.kind === "launch")).toEqual([]);
  expect(f.calls.filter((c) => c.kind === "refresh")).toEqual([]);
  await rt.talk(
    agent({ selection: { instanceId: "codex", model: null } }),
    null,
    "go",
    () => undefined
  );
  expect(
    f.calls.find((c) => c.kind === "launch")?.value.modelSelection
  ).toEqual({ instanceId: "codex", model: "sonnet" });
});

test("any instance id has its one runtime, whatever its driver, refused from the live catalog; the owner's choices are written from it", async () => {
  const f = fakeT3({ unlisted: ["claudeAgent"] });
  const set = t3RuntimesOf(f.deps);
  expect(set.runtime("made_up")).toBe(set.runtime("made_up"));
  expect(await set.runtime("made_up").block()).toContain("made_up isn't ready");
  try {
    await set.refreshChoices();
    expect(readAgentChoices()?.instances.map((i) => i.instanceId)).toEqual([
      "codex",
    ]);
  } finally {
    rmSync(AGENT_CHOICES, { force: true });
  }
});

test("Life's threads and projects show in the owner's T3 app tagged as Life's", () => {
  expect(lifeTitleOf("Book the dentist")).toBe("Life · Book the dentist");
  expect(lifeTitleOf("Life")).toBe("Life");
  expect(lifeTitleOf("Life · Book the dentist")).toBe(
    "Life · Book the dentist"
  );
  expect(lifeTitleOf("Lifestyle notes")).toBe("Life · Lifestyle notes");
  expect(lifeTitleOf("Life's taxes")).toBe("Life · Life's taxes");
  expect(lifeTitleOf("Life-coach call")).toBe("Life · Life-coach call");
});

test("the owner's T3 app is paired at T3's full-access level, never terminal, files or access", async () => {
  const f = fakeT3();
  const c = await t3RuntimesOf(f.deps).ownerPairingCredential();
  expect(c.credential).toBe("c");
  expect(f.calls.filter((call) => call.kind === "pairingCredential")).toEqual([
    {
      kind: "pairingCredential",
      value: {
        label: "Life (owner)",
        scopes: [
          "orchestration:read",
          "orchestration:operate",
          "settings:write",
          "source-control:write",
        ],
      },
    },
  ]);
});

test("instructions-per-thread: two overlapping agents each give their own thread their own instructions, never a shared file, both start orders", async () => {
  for (const order of [
    ["a", "b"],
    ["b", "a"],
  ] as const) {
    const f = fakeT3();
    const set = t3RuntimesOf(f.deps);
    const agents = {
      a: agent({
        agentToolConnection: {
          key: "trn_a",
          url: "http://127.0.0.1:1/mcp/agt_a",
        },
        id: "agt_a",
        inForce: "SENTINEL-A in force",
        isMainSession: false,
        rules: "You are SENTINEL-A.",
      }),
      b: agent({
        agentToolConnection: {
          key: "trn_b",
          url: "http://127.0.0.1:1/mcp/agt_b",
        },
        id: "agt_b",
        inForce: "SENTINEL-B in force",
        isMainSession: false,
        rules: "You are SENTINEL-B.",
      }),
    };
    const runs = await Promise.all(
      order.map((k) => set.runtime("codex").start(agents[k], `brief ${k}`))
    );
    const byThread = new Map(
      f.instructionsSet.map((i) => [i.threadId, i] as const)
    );
    expect(byThread.size).toBe(2);
    for (const [i, k] of order.entries()) {
      const given = byThread.get(runs[i]?.ref ?? "");
      const other = k === "a" ? "B" : "A";
      expect(given?.subject).toBe(`agt_${k}`);
      expect(given?.text).toContain(`SENTINEL-${k.toUpperCase()}`);
      expect(given?.text).not.toContain(`SENTINEL-${other}`);
      // What holds on every request goes with the instructions, never into the message as quoted text.
      expect(given?.text).toContain("in force");
      expect(
        f.calls.find(
          (c) => c.kind === "launch" && c.value.threadId === runs[i]?.ref
        )?.value
      ).toMatchObject({ initialMessage: { text: `brief ${k}` } });
    }
    // Each set lands before its own thread's prompt.
    for (const r of runs) {
      const at = (kind: string) =>
        f.calls.findIndex((c) => c.kind === kind && c.value.threadId === r.ref);
      expect(at("instructions")).toBeLessThan(at("launch"));
      f.run(r.ref, "x", "completed");
    }
  }
});

test("instructions-per-thread: each turn's revision is later than the one before, so a later turn's instructions supersede the earlier", async () => {
  const f = fakeT3();
  const rt = t3RuntimeOf(f.deps);
  const first = await rt.talk(agent(), null, "one", () => undefined);
  f.run(first.ref, "id_2", "completed");
  await first.ended;
  const second = await rt.talk(
    agent({ inForce: "Changed priority: the flight first." }),
    first.ref,
    "two",
    () => undefined
  );
  const [r1, r2] = f.instructionsSet;
  expect(r1?.threadId).toBe(first.ref);
  expect(r2?.threadId).toBe(first.ref);
  expect(r2?.revision ?? 0).toBeGreaterThan(r1?.revision ?? 0);
  expect(r2?.text).toContain("Changed priority: the flight first.");
  f.run(second.ref, "id_3", "completed");
  await second.ended;
});

test("instructions-per-thread: a turn whose instructions T3 refuses never starts", async () => {
  const f = fakeT3({ refuseInstructions: true });
  const rt = t3RuntimeOf(f.deps);
  await expect(
    rt.talk(agent(), null, "go", () => undefined)
  ).rejects.toBeInstanceOf(PrePromptCancelled);
  expect(
    f.calls.some((c) => c.kind === "launch" || c.kind === "dispatch")
  ).toBe(false);
});

test.each(["Windows", "macOS"])(
  "instructionsOf identifies %s without promising tools",
  (host) => {
    const words = instructionsOf({ power: "full" }, [], host, true);
    expect(words).toContain(`Current host: ${host}.`);
    expect(words).toMatch(/Check what is there\W+never assume/iu);
    // Life's skills are files an agent can open, on every provider.
    const skills = [...words.matchAll(/`([^`]+SKILL\.md)`/gu)].map((m) => m[1]);
    expect(skills).toHaveLength(5);
    expect(words).toContain("project-work");
    expect(words).toContain("desktop-use");
    expect(skills.filter((file) => !existsSync(file ?? ""))).toEqual([]);
    // A page to share is Life's own, whatever the AI provider offers.
    expect(words).toContain("`create_web_page_draft`, then `publish_web_page`");
    const second = instructionsOf(
      { power: "full", rules: "You have your registered agent tools only." },
      ["agent_service"],
      host,
      false
    );
    expect(second).not.toContain("The computer you run on");
    expect(second).toContain("registered agent tools only");
    expect(second).not.toContain("1Password");
    expect(
      instructionsOf({ power: "reads" }, ["agent_service"], host, true)
    ).toContain("only the tools of");
  }
);

// 23 Dec 2026: a browser tool answered "not connected" once, and the main session stopped there.
test("a full turn is told the computer is its to use and a closed app is its to open; a read-only turn never is", () => {
  const full = instructionsOf({ power: "full" }, [], "macOS", true);
  // The same day: a made picture went to a provider's page, for want of a way into the thread.
  expect(full).toContain("`keep_file`");
  expect(instructionsOf({ power: "full" }, [], "macOS", false)).not.toContain(
    "`keep_file`"
  );
  expect(full).toContain("Open the app or the right profile yourself");
  expect(full).toContain("This is about effort, never permission.");
  // The same day: a render left in the background was promised, then stopped by the turn's end.
  expect(full).toContain(
    "background commands, monitors and timers die with it"
  );
  expect(
    instructionsOf({ power: "reads" }, ["agent_service"], "macOS", true)
  ).not.toContain("The computer you run on");
});

test("host-access splits by role: main session is not told to go all in, and workers are not told to hand to a worker", () => {
  const main = instructionsOf(
    { isMainSession: true, power: "full" },
    [],
    "macOS",
    true
  );
  const worker = instructionsOf(
    { isMainSession: false, power: "full" },
    [],
    "macOS",
    true
  );
  expect(main).toContain("hand any follow-up or delivery");
  expect(main).toContain("In a live voice conversation");
  expect(main).not.toContain("go all in");
  expect(main).not.toContain("set_assignment_wake_conditions");
  expect(worker).toContain("go all in");
  expect(worker).toContain("set_assignment_wake_conditions");
  expect(worker).not.toContain("You have no wait tool");
  expect(worker).not.toContain("In a live voice conversation");
});

test("instructionsOf exposes independent web routes and Vault distinctions on full turns only", () => {
  const full = instructionsOf({ power: "full" }, [], "macOS", true);
  expect(full).toContain("isolated browser");
  expect(full).toContain("connected signed-in browser extensions");
  expect(full).toContain("worker's Vault sign-in card");
  expect(full).toContain("one failed route says nothing about the others");
  // Read-only turns never see the skill index or browser/Vault routes.
  const reads = instructionsOf(
    { power: "reads" },
    ["agent_service"],
    "macOS",
    true
  );
  expect(reads).not.toContain("web-automation");
  expect(reads).not.toContain("SKILL.md");
  expect(reads).not.toContain("Vault sign-in");
  // The linked guide distinguishes browser error vs genuine refusal, quiet alternate, and the three credential layers.
  const webSkillPath = /`([^`]+web-automation[/\\]SKILL\.md)`/u.exec(full)?.[1];
  expect(webSkillPath).toBeDefined();
  const guide = readFileSync(webSkillPath ?? "", "utf8");
  expect(guide).toContain("failed isolated `life browser` connection");
  expect(guide).toContain("is not a refusal");
  expect(guide).toContain("genuine refusal");
  expect(guide).toContain("don't ask the owner to install or connect");
  expect(guide).toMatch(/password manager is separate from .*1Password/iu);
  expect(guide).toContain("Only the owner can pick");
  expect(guide).toMatch(/Your Vault.*bring logins from a password app/iu);
  expect(guide).toContain("Agents cannot inspect");
  expect(guide).toContain("Never ask for a password");
  expect(guide).toMatch(/signin.*cards are .*worker-only/iu);
  expect(guide).toContain("site session, never credentials");
  expect(guide).toContain("works while the computer is locked");
});

test("instructionsOf puts the rules first, then what holds on every request, then a full turn's delegated tasks' facts; nothing blank", () => {
  const tasks = instructionsOf({ power: "full" }, []);
  expect(tasks).toStartWith("Tasks you delegate with `delegate_task`");
  expect(
    instructionsOf(
      { inForce: " Voice. ", power: "full", rules: " Rules. " },
      []
    )
  ).toBe(`Rules.\n\nVoice.\n\n${tasks}`);
  expect(
    instructionsOf({ inForce: "  ", power: "full", rules: "Rules." }, [])
  ).toBe(`Rules.\n\n${tasks}`);
  // The main session delegates nothing inside its turn: it is told of no such task.
  expect(
    instructionsOf({ isMainSession: true, power: "full" }, [])
  ).not.toContain("delegate_task");
  // A read-only turn can't delegate: it is told its own limit, never the tasks' facts.
  expect(
    instructionsOf({ power: "reads", rules: "Rules." }, ["agent_service"])
  ).not.toContain("delegate_task"); // A scope that limits its recipients says which programs a delegated task may name.
  expect(
    instructionsOf({ power: "full", recipients: ["codex"] }, [])
      .split("\n\n")
      .at(-1)
  ).toContain("only these agent programs see it: codex");
});

test("an unpriced instance's turns are priced at the dearest row, never free", () => {
  const usage = {
    contextFirst: null,
    contextLast: null,
    tokensCached: 0,
    tokensIn: 1_000_000,
    tokensOut: 0,
  };
  expect(REAL_T3_RUNTIME_DEPS.usdOf("pi", "default", usage)).toBeGreaterThan(0);
});

test("prompt suggestions: completed main-session turn ignores stale replay, captures matching suggestion with tools disarmed, then detaches", async () => {
  const f = fakeT3({ promptSuggestionWaitMs: 500 });
  const rt = t3RuntimeOf(f.deps);
  const suggestions: string[] = [];
  const r = await rt.talk(
    agent(),
    null,
    "Check my flights.",
    () => undefined,
    undefined,
    undefined,
    (text) => {
      suggestions.push(text);
    }
  );
  f.run(r.ref, "id_2", "running");
  f.run(r.ref, "id_2", "completed");
  await r.ended;
  // Still attached while waiting for T3's suggestion.
  await Bun.sleep(10);
  expect(dispatched(f, "provider-session.detach")).toHaveLength(0);
  const watcher = f.promptWatchers.get(r.ref);
  expect(watcher).toBeDefined();
  // Stale suggestion from a prior run is ignored.
  watcher?.({
    kind: "suggestion",
    suggestion: { runId: "run_0", text: "Stale suggestion" },
  });
  expect(suggestions).toEqual([]);
  // Matching suggestion arrives, invokes callback, and triggers detach.
  watcher?.({
    kind: "suggestion",
    suggestion: { runId: "run_1", text: "  Send me the confirmation PDF  " },
  });
  await rt.stop(r.ref);
  expect(suggestions).toEqual(["Send me the confirmation PDF"]);
  expectOneDispatch(f, "provider-session.detach", { threadId: r.ref });
});

test("prompt suggestions: timeout keeps healthy main turn warm; unexpected new run detaches; workers skip suggestions and stay warm when full-power and quiet", async () => {
  // Healthy main-session turn timeout ends suggestion wait without detaching (warm reuse).
  const fTimeout = fakeT3({ promptSuggestionWaitMs: 25 });
  const rtTimeout = t3RuntimeOf(fTimeout.deps);
  const r1 = await rtTimeout.talk(
    agent(),
    null,
    "Ping",
    () => undefined,
    undefined,
    undefined,
    () => undefined
  );
  fTimeout.run(r1.ref, "id_2", "running");
  fTimeout.run(r1.ref, "id_2", "completed");
  await r1.ended;
  await Bun.sleep(50);
  expect(dispatched(fTimeout, "provider-session.detach")).toHaveLength(0);

  // Unexpected new run aborts wait immediately and detaches.
  const fNewRun = fakeT3({ promptSuggestionWaitMs: 5000 });
  const rtNewRun = t3RuntimeOf(fNewRun.deps);
  const r2 = await rtNewRun.talk(
    agent(),
    null,
    "Ping",
    () => undefined,
    undefined,
    undefined,
    () => undefined
  );
  fNewRun.run(r2.ref, "id_2", "running");
  fNewRun.run(r2.ref, "id_2", "completed");
  await r2.ended;
  await Bun.sleep(10);
  fNewRun.run(r2.ref, "other_msg", "running", 99);
  await Bun.sleep(20);
  expectOneDispatch(fNewRun, "provider-session.detach", { threadId: r2.ref });

  // Healthy quiescent full-power worker launches without life-main- prefix, never subscribes, and stays warm.
  const fWorker = fakeT3({ promptSuggestionWaitMs: 5000 });
  const rtWorker = t3RuntimeOf(fWorker.deps);
  const rw = await rtWorker.start(
    agent({ id: "agt_w", isMainSession: false }),
    "Do background work"
  );
  expect(rw.ref.startsWith("life-main-")).toBe(false);
  fWorker.run(rw.ref, "id_2", "running");
  fWorker.run(rw.ref, "id_2", "completed");
  await rw.ended;
  await Bun.sleep(10);
  expect(
    fWorker.calls.filter((c) => c.kind === "watchPromptSuggestion")
  ).toHaveLength(0);
  expect(dispatched(fWorker, "provider-session.detach")).toHaveLength(0);

  // Read-only worker still strictly detaches.
  const fReads = fakeT3({ promptSuggestionWaitMs: 5000 });
  const rtReads = t3RuntimeOf(fReads.deps);
  const rr = await rtReads.start(
    agent({ id: "agt_r", isMainSession: false, power: "reads" }),
    "Read only work"
  );
  fReads.run(rr.ref, "id_2", "running");
  fReads.run(rr.ref, "id_2", "completed");
  await rr.ended;
  await Bun.sleep(10);
  expectOneDispatch(fReads, "provider-session.detach", { threadId: rr.ref });
});

test("warm main-session lifecycle: healthy turn stays warm; non-quiescent disarm, unexpected post-turn run, and failed unload all fail closed", async () => {
  const f = fakeT3({ promptSuggestionWaitMs: 50 });
  let disarmResult = { hadStrayWhileDisarmed: false, inFlightAtDisarm: 0 };
  let unloadShouldFail = false;
  let unloadCalls = 0;
  // Runs T3 made that no turn of Life's followed; the turns' own are the harness's.
  let strayRuns: Record<string, unknown>[] = [];
  const origClientOf = f.deps.clientOf;
  f.deps.clientOf = (ep) => {
    const c = origClientOf(ep);
    return {
      ...c,
      armMcpDoors: () => Promise.resolve(undefined),
      disarmMcpDoors: () => Promise.resolve(disarmResult),
      projection: async (threadId) => {
        const shown = await c.projection(threadId);
        return { ...shown, runs: [...shown.runs, ...strayRuns] };
      },
      unloadThread: () => {
        unloadCalls += 1;
        if (unloadShouldFail) {
          return Promise.reject(new Error("unload failed"));
        }
        return Promise.resolve();
      },
    };
  };
  const rt = t3RuntimeOf(f.deps);

  // 1. Healthy quiescent main turn stays warm (0 unloads).
  const r1 = await rt.talk(agent(), null, "Hi", () => undefined);
  f.run(r1.ref, "id_2", "running");
  f.run(r1.ref, "id_2", "completed");
  await r1.ended;
  await Bun.sleep(10);
  expect(unloadCalls).toBe(0);

  // 2. Projection still shows run_1 as latest -> warm reuse without unload, then non-quiescent disarm forces unload.
  disarmResult = { hadStrayWhileDisarmed: false, inFlightAtDisarm: 1 };
  const r2 = await rt.talk(agent(), r1.ref, "Next", () => undefined);
  expect(unloadCalls).toBe(0);
  f.run(r2.ref, "id_3", "running");
  f.run(r2.ref, "id_3", "completed");
  await r2.ended;
  await Bun.sleep(10);
  expect(unloadCalls).toBe(1);

  // 3. Unexpected post-turn run outside suggestion window forces unload before next turn arms.
  disarmResult = { hadStrayWhileDisarmed: false, inFlightAtDisarm: 0 };
  const r2b = await rt.talk(agent(), r2.ref, "Warm again", () => undefined);
  f.run(r2b.ref, "id_4", "running", 2);
  f.run(r2b.ref, "id_4", "completed", 2);
  await r2b.ended;
  await Bun.sleep(10);
  expect(unloadCalls).toBe(1);
  // T3 moving the idle thread onto its prepared copy (patch 0018) is no unexpected run: the next turn stays warm.
  strayRuns = [
    {
      activeAttemptId: null,
      id: "run_98",
      ordinal: 98,
      startedAt: "2026-12-21T00:00:30.000Z",
      status: "completed",
      threadId: r2b.ref,
      userMessageId: `prepared-compact:${r2b.ref}:run_1`,
    },
  ];
  const swapped = await rt.talk(agent(), r2b.ref, "After", () => undefined);
  expect(unloadCalls).toBe(1);
  strayRuns = [];
  f.run(swapped.ref, "id_5", "running", 3);
  f.run(swapped.ref, "id_5", "completed", 3);
  await swapped.ended;
  await Bun.sleep(10);
  expect(unloadCalls).toBe(1);
  // T3 ran an unexpected run_99 while idle.
  strayRuns = [
    {
      activeAttemptId: null,
      id: "run_99",
      ordinal: 99,
      startedAt: "2026-12-21T00:01:00.000Z",
      status: "completed",
      threadId: r2b.ref,
      userMessageId: "stray",
    },
  ];
  // 4. Failed unload marks thread dirty and refuses next turn until unload succeeds.
  unloadShouldFail = true;
  await expect(
    rt.talk(agent(), r2b.ref, "Blocked by failed unload", () => undefined)
  ).rejects.toThrow("could not be unloaded cleanly");
  expect(unloadCalls).toBe(2);
  unloadShouldFail = false;
  const r4 = await rt.talk(agent(), r2b.ref, "Recovered", () => undefined);
  expect(unloadCalls).toBe(3);
  f.run(r4.ref, "id_6", "running", 4);
  f.run(r4.ref, "id_6", "completed", 4);
  await r4.ended;
});

test("warm main-session arming: starts with empty armedRuns, syncs adopted runIds, and marks dirty when T3 refuses rearm after stray", async () => {
  const f = fakeT3({ promptSuggestionWaitMs: 50 });
  const armCalls: { armedRuns?: string[]; updateRunsOnly?: boolean }[] = [];
  let refuseArmCount = 0;
  let unloadCalls = 0;
  const origClientOf = f.deps.clientOf;
  f.deps.clientOf = (ep) => {
    const c = origClientOf(ep);
    return {
      ...c,
      armMcpDoors: (input) => {
        armCalls.push({
          armedRuns: input.armedRuns,
          updateRunsOnly: input.updateRunsOnly,
        });
        if (refuseArmCount > 0 && input.updateRunsOnly !== true) {
          refuseArmCount -= 1;
          return Promise.reject(
            new Error(
              "thread saw stray MCP traffic while disarmed; unload required"
            )
          );
        }
        return Promise.resolve();
      },
      disarmMcpDoors: () =>
        Promise.resolve({
          hadStrayWhileDisarmed: false,
          inFlightAtDisarm: 0,
        }),
      unloadThread: () => {
        unloadCalls += 1;
        return Promise.resolve();
      },
    };
  };
  const rt = t3RuntimeOf(f.deps);
  const r1 = await rt.talk(agent(), null, "Hello", () => undefined);
  f.run(r1.ref, "id_2", "running");
  f.run(r1.ref, "id_2", "completed");
  await r1.ended;
  // Initial arm passed empty armedRuns (fail closed for children); adopting run_1 synced armedRuns: ["run_1"].
  expect(armCalls[0]).toEqual({ armedRuns: [], updateRunsOnly: undefined });
  expect(armCalls).toContainEqual({
    armedRuns: ["run_1"],
    updateRunsOnly: true,
  });

  // If T3 refuses rearm because of a recorded stray, runT3Turn automatically unloads, re-sets instructions, and retries once.
  refuseArmCount = 1;
  const r2 = await rt.talk(agent(), r1.ref, "After stray", () => undefined);
  expect(unloadCalls).toBe(1);
  f.run(r2.ref, "id_3", "running", 2);
  f.run(r2.ref, "id_3", "completed", 2);
  await r2.ended;

  // If T3 still refuses rearm even after unloading, the turn fails closed and marks dirty for the next turn.
  const unloadsBefore = unloadCalls;
  refuseArmCount = 2;
  await expect(
    rt.talk(agent(), r2.ref, "Still broken", () => undefined)
  ).rejects.toThrow("did not arm the turn's MCP doors");
  expect(unloadCalls).toBeGreaterThan(unloadsBefore);

  // If managed rearming throws during the stray-recovery retry, local tools are disarmed and the thread is marked dirty.
  const origHoldRecipients = f.deps.holdRecipients;
  let throwOnSecondHold = false;
  let holdCount = 0;
  f.deps.holdRecipients = (agentId, recipients) => {
    holdCount += 1;
    if (throwOnSecondHold && holdCount === 2) {
      throw new Error("recipient persistence failed");
    }
    return origHoldRecipients(agentId, recipients);
  };
  try {
    refuseArmCount = 1;
    throwOnSecondHold = true;
    await expect(
      rt.talk(agent(), r2.ref, "Rearm persistence failure", () => undefined)
    ).rejects.toThrow("did not arm the turn's MCP doors");
  } finally {
    f.deps.holdRecipients = origHoldRecipients;
  }
});

test("prompt suggestions: live setting toggle propagates to T3 server.updateSettings in both directions, and stop() during stopLeftTasks aborts immediately", async () => {
  const beforeSettings = readSettings(SETTINGS);
  try {
    writeSettings(SETTINGS, {
      ...beforeSettings,
      agentService: { promptSuggestions: true },
    });
    const f = fakeT3({ promptSuggestionWaitMs: 5000 });
    const rt = t3RuntimeOf(f.deps);
    const r1 = await rt.talk(agent(), null, "First", () => undefined);
    f.run(r1.ref, "id_2", "running");
    f.run(r1.ref, "id_2", "completed");
    await r1.ended;

    // Toggle off -> propagates false to T3 without restart.
    writeSettings(SETTINGS, {
      ...beforeSettings,
      agentService: {
        autoUpdateProviders: true,
        backgroundCompaction: false,
        promptSuggestions: false,
      },
    });
    const r2 = await rt.talk(agent(), r1.ref, "Second", () => undefined);
    f.run(r2.ref, "id_3", "running");
    f.run(r2.ref, "id_3", "completed");
    await r2.ended;
    expect(
      f.calls.filter(
        (c) => c.kind === "rpc" && c.value.tag === "server.updateSettings"
      )
    ).toEqual([
      {
        kind: "rpc",
        value: {
          payload: {
            patch: {
              autoUpdateProviders: true,
              backgroundCompactionEnabled: false,
              keepAwakeWhileAgentsWork: true,
              promptSuggestionsEnabled: false,
            },
          },
          tag: "server.updateSettings",
        },
      },
    ]);

    // Toggle back on -> propagates true to T3.
    writeSettings(SETTINGS, {
      ...beforeSettings,
      agentService: {
        autoUpdateProviders: false,
        backgroundCompaction: true,
        promptSuggestions: true,
      },
    });
    const r3 = await rt.talk(
      agent(),
      r2.ref,
      "Third",
      () => undefined,
      undefined,
      undefined,
      () => undefined
    );
    f.run(r3.ref, "id_4", "running");
    f.run(r3.ref, "id_4", "completed");
    await r3.ended;
    // Call stop() immediately (even before stopLeftTasks settles): must not wait 5s.
    const t0 = Date.now();
    await rt.stop(r3.ref);
    expect(Date.now() - t0).toBeLessThan(500);
    expect(
      f.calls.findLast(
        (c) => c.kind === "rpc" && c.value.tag === "server.updateSettings"
      )
    ).toEqual({
      kind: "rpc",
      value: {
        payload: {
          patch: {
            autoUpdateProviders: false,
            backgroundCompactionEnabled: true,
            keepAwakeWhileAgentsWork: true,
            promptSuggestionsEnabled: true,
          },
        },
        tag: "server.updateSettings",
      },
    });
  } finally {
    writeSettings(SETTINGS, beforeSettings);
  }
});

test("idle-settings-sync: disabling autoUpdateProviders while T3 is idle pushes server.updateSettings without starting another turn", async () => {
  const beforeSettings = readSettings(SETTINGS);
  try {
    writeSettings(SETTINGS, {
      ...beforeSettings,
      agentService: { autoUpdateProviders: true },
    });
    const f = fakeT3({ settingsSyncIntervalMs: 10 });
    f.deps.prepare = () =>
      Promise.resolve({
        autoUpdateProviders: true,
        mcpServers: {},
        toolHooks: [],
      });
    const rt = t3RuntimeOf(f.deps);
    const r = await rt.talk(agent(), null, "Hello", () => undefined);
    f.run(r.ref, "id_2", "running");
    f.run(r.ref, "id_2", "completed");
    await r.ended;
    // Now T3 is completely idle: disable autoUpdateProviders without starting any new turn.
    writeSettings(SETTINGS, {
      ...beforeSettings,
      agentService: { autoUpdateProviders: false },
    });
    await Bun.sleep(40);
    expect(
      f.calls.filter(
        (c) => c.kind === "rpc" && c.value.tag === "server.updateSettings"
      )
    ).toContainEqual({
      kind: "rpc",
      value: {
        payload: {
          patch: {
            autoUpdateProviders: false,
            backgroundCompactionEnabled: true,
            keepAwakeWhileAgentsWork: true,
            promptSuggestionsEnabled: true,
          },
        },
        tag: "server.updateSettings",
      },
    });
    f.exited.resolve(0);
  } finally {
    writeSettings(SETTINGS, beforeSettings);
  }
});
