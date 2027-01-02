import { expect, test } from "bun:test";

import { OverviewNode } from "../../wire/overview";
import type { AIAccountsOverview } from "../settings/ai-accounts-overview";
import type { AIRead, MemoryRead } from "./life-nodes";
import {
  agentsNodeOf,
  aiNodeOf,
  backupNodeOf,
  helperNodesOf,
  memoryNodeOf,
  phoneNodeOf,
} from "./life-nodes";

// What Life does, from made-up reads: each state, and what an unreadable one says.

const now = new Date("2026-12-22T12:30:00.000Z");
const ago = (hours: number) =>
  new Date(now.getTime() - hours * 3_600_000).toISOString();
const looks = (n: OverviewNode) => {
  const { action, health, line } = OverviewNode.parse(n);
  expect(line.length).toBeLessThanOrEqual(15);
  return [health, line, action?.does.kind ?? null];
};

const nights = { failedAt: null, nextAt: ago(-16), okAt: ago(8) };
const memory = (own: Partial<MemoryRead> = {}) =>
  memoryNodeOf({ nights, now, people: 0, watcher: "ok", ...own });

test("memory: up to date, stopped, a failed or missing review, new, and unreadable", () => {
  expect(looks(memory())).toEqual(["ok", "Up to date", "activity"]);
  expect(memory({ watcher: "stopped" }).action?.does).toEqual({
    kind: "retry",
    part: "watch",
  });
  expect(
    [
      memory({ nights: { ...nights, failedAt: ago(7) } }),
      memory({ nights: { ...nights, okAt: ago(72) } }),
      memory({ nights: { ...nights, okAt: null } }),
      memory({ nights: undefined }),
      memory({ watcher: undefined }),
    ].map((n) => {
      const [health, line] = looks(n);
      return [health, line?.replace(/^(Today) at .*/, "$1")];
    })
  ).toEqual([
    ["broken", "Today"],
    ["broken", "3 days ago"],
    ["ok", "Getting started"],
    ["unknown", "Not checked"],
    ["unknown", "Not checked"],
  ]);
  // Counted as none is a fact; not counted is not.
  expect(memory().facts[0]).toEqual({ label: "People", value: "0" });
  expect(memory({ people: undefined }).facts[0]).toEqual({
    label: "People",
    value: "Unknown",
  });
});

test("agents: at work, done, ready, off, stopped and unreadable", () => {
  const work = (today: number, working: number) =>
    agentsNodeOf({
      now,
      waiting: 0,
      work: { ended: [], state: "on", today, working },
    });
  expect(
    [
      work(3, 2),
      work(3, 0),
      work(0, 0),
      agentsNodeOf({ now, work: { state: "off" } }),
      agentsNodeOf({ now, work: { state: "stopped" } }),
      agentsNodeOf({ now }),
    ].map(looks)
  ).toEqual([
    ["ok", "2 working now", "activity"],
    ["ok", "3 done today", "activity"],
    ["ok", "Ready", null],
    ["off", "Off", "page"],
    ["broken", "Stopped", "retry"],
    ["unknown", "Not checked", "activity"],
  ]);
  expect(work(1, 0).facts).toEqual([
    { label: "Waiting for your answer", value: "Nothing" },
  ]);
  expect(agentsNodeOf({ now }).facts).toEqual([
    { label: "Waiting for your answer", value: "Unknown" },
  ]);
});

test("agents he paused stay paused, and agents never set up keep their setup step", () => {
  const unreadyAgents = [
    { kind: "not_ready", provider: "Codex", scope: "both" },
  ] as const;
  const paused = agentsNodeOf({
    now,
    unreadyAgents,
    work: { isPaused: true, state: "off" },
  });
  expect(looks(paused)).toEqual(["off", "Off", null]);
  expect(paused.status).toContain("You turned agents off");
  const unset = agentsNodeOf({
    now,
    unreadyAgents,
    work: { isPaused: false, state: "off" },
  });
  expect(unset.action?.does).toEqual({ kind: "page", page: "ai" });
});

test("neither Recent list shows a number or an address written in a title", () => {
  const title = "Call +33600000000 or sam@example.com";
  const plain = "Call a number or an address";
  const at = ago(1);
  expect(
    memory({ changes: [{ changedAt: at, id: "matter_1", title }] }).recent[0]
      ?.words
  ).toBe(plain);
  expect(
    agentsNodeOf({
      now,
      work: {
        ended: [{ at, id: "turn_1", isFailure: false, title }],
        state: "on",
        today: 1,
        working: 0,
      },
    }).recent[0]?.words
  ).toBe(plain);
});

test("AI: waiting on credit alone, with the balance unread, is unknown, never not set up", () => {
  const waiting = { isOffline: false, isWaiting: true };
  const at = (isWaitingOnCredit: boolean, creditUsd?: number) =>
    looks(
      ai({ creditUsd, integration: { ...waiting, isWaitingOnCredit } })
    ).slice(0, 2);
  expect([at(true), at(true, 5), at(false), at(true, 0)]).toEqual([
    ["unknown", "Not checked"],
    // The balance is kept for a minute: an old one beside a credit check that just failed.
    ["unknown", "Not checked"],
    ["broken", "Finish setup"],
    ["broken", "Used up"],
  ]);
  // Its row says the same as its node: an old balance is never shown beside "Not checked".
  expect(
    ai({
      creditUsd: 5,
      integration: { ...waiting, isWaitingOnCredit: true },
    }).accounts[0]
  ).toMatchObject({ left: "Unknown", level: null });
});

test("the phone: connected only once it reported, and outside access only when proven", () => {
  const paired = { isPaired: true, now };
  const on = phoneNodeOf({ ...paired, heardAt: ago(1), remote: "on" });
  const unknownRemote = phoneNodeOf({ ...paired, heardAt: null });
  const stopped = phoneNodeOf({
    ...paired,
    heardAt: ago(1),
    isRemoteSkipped: true,
    remote: "stopped",
  });
  const noRemote = phoneNodeOf({ ...paired, heardAt: ago(1), remote: "none" });
  const skippedRemote = phoneNodeOf({
    ...paired,
    heardAt: ago(1),
    isRemoteSkipped: true,
    remote: "none",
  });
  const unpaired = phoneNodeOf({ isPaired: false, now, remote: "none" });
  const unread = phoneNodeOf({ now, remote: "none" });
  expect(
    [on, unknownRemote, stopped, noRemote, skippedRemote, unpaired, unread].map(
      looks
    )
  ).toEqual([
    ["ok", "Connected", "page"],
    ["ok", "Paired", "page"],
    ["broken", "Stopped", "page"],
    ["ok", "Connected", "page"],
    ["ok", "Connected", "page"],
    ["off", "Not paired", "page"],
    ["unknown", "Not checked", null],
  ]);
  expect(stopped.action).toEqual({
    does: { kind: "page", page: "address" },
    words: "Open web address",
  });
  expect(stopped.controls).toEqual([]);
  expect(noRemote.action).toEqual({
    does: { kind: "page", page: "pair" },
    words: "Connect a phone",
  });
  expect(noRemote.facts).toContainEqual({
    label: "Remote access",
    value: "Not set up",
  });
  expect(noRemote.controls).toEqual([
    {
      choices: [
        {
          confirm: null,
          does: { kind: "page", page: "address" },
          id: "open",
          label: "Set up",
        },
      ],
      detail: "Reach Life from outside your network.",
      fix: null,
      id: "web-address",
      label: "Web address",
      look: "button",
      now: null,
    },
  ]);
  for (const node of [on, unknownRemote, skippedRemote, unpaired, unread]) {
    expect(node.controls).toEqual([]);
  }
  expect(on.action).toEqual({
    does: { kind: "page", page: "pair" },
    words: "Connect a phone",
  });
  expect(unpaired.action).toEqual({
    does: { kind: "page", page: "pair" },
    words: "Pair your phone",
  });
  expect(phoneNodeOf(paired).facts).toEqual([
    { label: "Last heard from", value: "Unknown" },
    { label: "Remote access", value: "Unknown" },
  ]);
});

const plans = (usedPercent?: number): AIAccountsOverview => ({
  accounts: [
    {
      instanceId: "claude",
      label: "Claude",
      checkedAt: now.toISOString(),
      driver: "claudeAgent",
      windows: [
        { id: "a", kind: "session", label: "", usedPercent: 10 },
        ...(usedPercent === undefined
          ? []
          : [{ id: "b", kind: "weekly" as const, label: "", usedPercent }]),
      ],
    },
  ],
  agents: { configured: "Claude", effective: "Claude", instanceId: "claude" },
  askLife: {
    configured: "Claude",
    effective: "Claude",
    instanceId: "claude",
    source: "inherited_agents",
  },
  at: now.toISOString(),
  memory: { engine: "openrouter", provider: "OpenRouter" },
});
const ai = (own: Partial<AIRead> = {}) =>
  aiNodeOf({
    accounts: plans(40),
    creditUsd: 12.5,
    engine: { label: "OpenRouter", privacy: "" },
    integration: { isOffline: false, isWaiting: false },
    isNew: false,
    now,
    spending: {
      agentsUsd: 0,
      isFloor: true,
      isSpeechFloor: false,
      memoryUsd: 3.2,
      paidTodayUsd: 0.1,
      paidUsd: 3.2,
      speechUsd: 1.1,
      webSearchUsd: 0,
    },
    zone: "UTC",
    ...own,
  });

test("AI: Set up later is known even before integrations load", () => {
  for (const integration of [
    undefined,
    { isOffline: false, isWaiting: false },
  ]) {
    const node = ai({ integration, isDeferred: true });
    expect(node.accounts.map((account) => account.use)).toEqual(["Agent AI"]);
    expect(node).toMatchObject({
      action: { does: { kind: "page", page: "ai" } },
      health: "broken",
      line: "Not set up",
      status: "Choose an AI account to start memory.",
    });
  }
});

test("AI: the tightest window left, prepaid credit without a bar, and a full never invented", () => {
  expect(ai().accounts.map((a) => [a.use, a.left, a.level])).toEqual([
    ["Memory AI", "$12.50 left", null],
    ["Agent AI", "60% left", 0.6],
  ]);
  expect(ai({ creditUsd: undefined }).accounts[0]).toMatchObject({
    left: "Unknown",
    level: null,
  });
  expect(ai({ accounts: undefined }).accounts).toEqual([]);
});

test("AI: out of credit, out of plan, not set up or not answering is broken, unreadable is unknown", () => {
  const ok = { isOffline: false, isWaiting: false };
  expect(
    [
      ai({ creditUsd: 0 }),
      ai({ accounts: plans(100) }),
      ai({ integration: { ...ok, isWaiting: true } }),
      ai({ integration: { ...ok, isOffline: true } }),
      ai({
        integration: {
          ...ok,
          isOffline: true,
          keyRefusedWhy: "Sign in again.",
        },
      }),
      ai({ integration: undefined }),
    ].map((n) => looks(n).slice(0, 2))
  ).toEqual([
    ["broken", "Used up"],
    ["broken", "Used up"],
    ["broken", "Finish setup"],
    ["broken", "No answer"],
    ["broken", "Key refused"],
    ["unknown", "Not checked"],
  ]);
});

test("money: at least while some is not known, an estimate named as one, and unread never $0", () => {
  expect(ai().facts).toEqual([
    { label: "Memory", value: "At least $3.20" },
    { label: "Speech, estimated", value: "$1.10" },
  ]);
  expect(ai({ spending: undefined }).facts).toEqual([
    { label: "Paid this month", value: "Unknown" },
  ]);
});

test("backup: checked is this snapshot's alone; late, failed, off, first and unreadable", () => {
  const own = {
    bytes: 2_100_000_000,
    isOn: true,
    okAt: ago(9),
    snapshot: "ab12",
  };
  const node = (more: object = {}) =>
    backupNodeOf({ backup: { ...own, ...more }, now });
  expect(node({ verifiedSnapshot: "ab12ff" }).status).toBe(
    "Backed up and checked"
  );
  expect(node({ verifiedSnapshot: "cd34ff" }).status).toBe(
    "Backed up. Not checked yet."
  );
  expect(node().facts.at(-1)).toEqual({ label: "Size", value: "2.1 GB" });
  expect(
    [
      node(),
      node({ okAt: ago(100) }),
      node({ error: "no space left on device" }),
      node({ verifyError: "x" }),
      node({ isOn: false }),
      node({ okAt: undefined }),
      backupNodeOf({ now }),
    ].map((n) => OverviewNode.parse(n).health)
  ).toEqual(["ok", "broken", "broken", "broken", "off", "ok", "unknown"]);
  expect(node({ error: "restic check --read-data: x" }).status).toBe(
    "The last backup was made, but checking it failed."
  );
  // The disk's own words stay in the log.
  expect(node({ error: "open /Volumes/Sam/x: broke" }).status).not.toContain(
    "/"
  );
});

test("memory: nightly memory ok + email delivery failed reports both separately, and nightly failure shows previous success + last capture", () => {
  const mailFail = memory({
    nights: {
      ...nights,
      isReportUnsent: true,
    },
  });
  expect(looks(mailFail)).toEqual(["broken", "Mail failed", "activity"]);
  expect(mailFail.status).toContain("Memory is up to date");
  expect(mailFail.status).toContain("email");
  expect(mailFail.facts).toContainEqual({
    label: "Report email",
    value: "Failed",
  });
  expect(mailFail.facts.find((f) => f.label === "Full review")?.value).not.toBe(
    "Not finished yet"
  );

  const failedWithCapture = memory({
    lastCaptureAt: ago(1),
    nights: { ...nights, failedAt: ago(6) },
  });
  expect(failedWithCapture.health).toBe("broken");
  expect(
    failedWithCapture.facts.find((f) => f.label === "Full review")?.value
  ).not.toBe("Not finished yet");
  expect(
    failedWithCapture.facts.find((f) => f.label === "Last capture")?.value
  ).toBeDefined();
});

test("agents: missing CLI executable, unsigned-in provider, and disconnected Chrome surface concrete non-permission causes", () => {
  const onWork = { ended: [], state: "on" as const, today: 0, working: 0 };
  const missingCli = agentsNodeOf({
    now,
    tools: "ok",
    unreadyAgents: [
      { kind: "missing_cli", provider: "Claude Code", scope: "both" },
    ],
    work: onWork,
  });
  expect(looks(missingCli)).toEqual(["broken", "CLI missing", "page"]);
  expect(missingCli.status).toContain("Claude Code");

  const notReady = agentsNodeOf({
    now,
    tools: "ok",
    unreadyAgents: [
      { kind: "not_ready", provider: "Codex", scope: "ask_life" },
    ],
    work: onWork,
  });
  expect(looks(notReady)).toEqual(["broken", "Not ready", "page"]);
  expect(notReady.status).toContain("Codex");
  expect(notReady.status).toContain("Ask Life");
  expect(notReady.status).not.toMatch(/sign/i);
  // The agents' accounts, so memory left for later never stands in the way.
  for (const node of [missingCli, notReady]) {
    expect(node.action?.does).toEqual({ kind: "page", page: "agents" });
  }

  const each = agentsNodeOf({
    now,
    tools: "ok",
    unreadyAgents: [
      { kind: "missing_cli", provider: "Codex", scope: "ask_life" },
      { kind: "not_ready", provider: "Claude Code", scope: "agents" },
    ],
    work: onWork,
  });
  expect(each.line).toBe("Not ready");
  expect(each.status).toBe(
    "Codex isn’t installed for Ask Life. Life couldn’t confirm that Claude Code is ready for Agents."
  );

  const idleBrowser = agentsNodeOf({
    browserReadiness: "idle",
    now,
    tools: "ok",
    work: onWork,
  });
  expect(looks(idleBrowser)[0]).toBe("ok");

  const notInstalled = agentsNodeOf({
    browserReadiness: "not_installed",
    now,
    tools: "ok",
    work: onWork,
  });
  expect(looks(notInstalled)[0]).toBe("ok");

  const brokenBrowser = agentsNodeOf({
    browserReadiness: "unavailable",
    now,
    tools: "ok",
    work: onWork,
  });
  expect(looks(brokenBrowser)).toEqual(["broken", "Browser broken", null]);
  expect(brokenBrowser.status).toContain("browser");

  const unchecked = agentsNodeOf({
    browserReadiness: "unknown",
    now,
    tools: "ok",
    work: onWork,
  });
  expect(looks(unchecked)).toEqual(["unknown", "Not checked", null]);
});

test("backup: per-host verified timestamp never implies a pre-move backup from another host was verified here", () => {
  const verifiedOnOldHost = backupNodeOf({
    backup: {
      isOn: true,
      okAt: ago(6),
      snapshot: "ab12",
      verifiedAt: ago(6),
      verifiedHostId: "host-old-mac",
      verifiedSnapshot: "ab12ffff",
    },
    hostId: "host-new-mac",
    now,
  });
  expect(looks(verifiedOnOldHost)).toEqual(["unknown", "Not verified", "page"]);
  expect(verifiedOnOldHost.facts).toContainEqual({
    label: "Verified here",
    value: "Not yet",
  });

  const verifiedOnThisHost = backupNodeOf({
    backup: {
      isOn: true,
      okAt: ago(6),
      snapshot: "ab12",
      verifiedAt: ago(5),
      verifiedHostId: "host-new-mac",
      verifiedSnapshot: "ab12ffff",
    },
    hostId: "host-new-mac",
    now,
  });
  expect(verifiedOnThisHost.health).toBe("ok");
  expect(verifiedOnThisHost.status).toBe("Backed up and checked");
  expect(
    verifiedOnThisHost.facts.find((f) => f.label === "Verified here")?.value
  ).not.toBe("Not yet");

  // Pre-move backup with okAt set but neither verifiedAt nor verifiedHostId must not report ok on this host.
  const unverifiedPreMove = backupNodeOf({
    backup: {
      isOn: true,
      okAt: ago(6),
      snapshot: "ab12",
    },
    hostId: "host-new-mac",
    now,
  });
  expect(looks(unverifiedPreMove)).toEqual(["unknown", "Not verified", "page"]);
  expect(unverifiedPreMove.facts).toContainEqual({
    label: "Verified here",
    value: "Not yet",
  });
});

test("helpers: missing helper names the helper without blaming permissions, and ignores off/ok helpers", () => {
  expect(
    helperNodesOf({
      payments: { state: "off" },
      todoList: { state: "ok" },
    })
  ).toEqual([]);

  const broken = helperNodesOf({
    payments: { helper: "money", state: "broken" },
    todoList: { state: "broken" },
  });
  expect(broken.map(looks)).toEqual([
    ["broken", "Stopped", null],
    ["broken", "No money", null],
  ]);
  expect(broken[0]?.status).toContain("to-do list helper");
  expect(broken[1]?.status).toContain("money");
});
