import { expect, test } from "bun:test";

import type { OverviewNode } from "../../wire/overview";
import type { HeadlineRead } from "./overview-headline";
import { headlineOf } from "./overview-headline";
import { overviewNodeOf } from "./overview-words";

const node = (
  id: string,
  health: OverviewNode["health"] = "ok",
  own: Partial<OverviewNode> = {}
) =>
  overviewNodeOf({
    group: 0,
    health,
    icon: id,
    id,
    line: "",
    name: id,
    status: `${id} status.`,
    ...own,
  });
const LIFE = ["memory", "agents", "phone-app", "ai", "backup"];
const SOURCES = ["line", "gmail", "voice"];
const say = (
  states: Record<string, OverviewNode["health"]> = {},
  own: Partial<HeadlineRead> = {}
) =>
  headlineOf({
    isNew: false,
    isWatcherStopped: false,
    life: LIFE.map((id) => node(id, states[id])),
    sources: SOURCES.map((id) => node(id, states[id])),
    today: { emails: 2, messages: 41, speech: "2 h 14 min" },
    ...own,
  });

test("nothing wrong: what came in today, and only what could be counted", () => {
  expect(say()).toEqual({
    detail: "Today: 41 messages, 2 emails and 2 h 14 min of speech.",
    headline: "All good",
    needsHim: null,
  });
  expect(say({}, { today: { emails: 1, messages: 0 } }).detail).toBe(
    "Today: 1 email."
  );
  expect(say({}, { today: {} }).detail).toBe("Everything works.");
  // One count missing: nothing new is not known.
  const none = { emails: 0, messages: 0, speech: "" };
  expect(say({}, { today: none }).detail).toBe(
    "Everything works. Nothing new yet today."
  );
  for (const key of Object.keys(none)) {
    const today = Object.fromEntries(
      Object.entries(none).filter(([k]) => k !== key)
    );
    expect(say({}, { today }).detail).toBe("Everything works.");
  }
});

test("one broken is named; several are counted, the first in the plan's order", () => {
  expect(say({ gmail: "broken" })).toEqual({
    detail: "Everything else works. gmail status.",
    headline: "gmail stopped",
    needsHim: "gmail",
  });
  const order = [
    "ai",
    "line",
    "gmail",
    "voice",
    "memory",
    "agents",
    "phone-app",
    "backup",
  ];
  for (const [at, first] of order.entries()) {
    const broken = Object.fromEntries(
      order.slice(at).map((id) => [id, "broken" as const])
    );
    expect(say(broken).needsHim).toBe(first);
  }
  expect(say({ backup: "broken", gmail: "broken" })).toMatchObject({
    detail: "Start with gmail.",
    headline: "2 things need you",
  });
  // Life's own watcher stopped: nothing new is noticed at all.
  expect(
    say({ ai: "broken", memory: "broken" }, { isWatcherStopped: true }).needsHim
  ).toBe("memory");
});

test("what couldn't be checked is never All good", () => {
  expect(say({ gmail: "unknown" })).toEqual({
    detail: "Life couldn’t check gmail just now.",
    headline: "No problem found",
    needsHim: null,
  });
  expect(say({ gmail: "unknown", line: "broken" }).detail).toBe(
    "Life couldn’t check gmail just now. line status."
  );
});

test("a new Life says how to connect more; an unpaired phone is nothing broken", () => {
  expect(say({ line: "off", "phone-app": "off" }, { isNew: true })).toEqual({
    detail: "Connect more on the left, any time. 1 to choose from.",
    headline: "Life is ready",
    needsHim: null,
  });
});

test("half started comes before everything, a broken source included", () => {
  const computer = node("computer", "broken", {
    line: "Your phone can't use it yet.",
    status: "Life didn't fully start",
  });
  const alsoBroken: Record<string, OverviewNode["health"]>[] = [
    {},
    { gmail: "broken" },
  ];
  for (const states of alsoBroken) {
    expect(say(states, { computer })).toEqual({
      detail: computer.line,
      headline: computer.status,
      needsHim: "computer",
    });
  }
});

test("never claims All good when an enabled helper, agent CLI, Chrome connection, nightly delivery or host backup check is broken/unchecked, while ignoring opted-out sources", () => {
  // Opted-out sources / optional phone & backup off still allow All good.
  expect(say({ line: "off", "phone-app": "off", backup: "off" }).headline).toBe(
    "All good"
  );

  // Missing helper node in life (e.g. to-do list or money).
  const missingTodoHelper = headlineOf({
    isNew: false,
    isWatcherStopped: false,
    life: [
      ...LIFE.map((id) => node(id, "ok")),
      node("todo-list", "broken", {
        line: "Stopped",
        name: "To-do list",
        status: "Your to-do list helper isn’t working.",
      }),
    ],
    sources: SOURCES.map((id) => node(id, "ok")),
    today: { emails: 0, messages: 0, speech: "" },
  });
  expect(missingTodoHelper.headline).not.toBe("All good");
  expect(missingTodoHelper.needsHim).toBe("todo-list");

  // Missing agent CLI executable.
  const missingCli = headlineOf({
    isNew: false,
    isWatcherStopped: false,
    life: LIFE.map((id) =>
      id === "agents"
        ? node("agents", "broken", {
            line: "CLI missing",
            name: "Agents",
            status: "Claude Code isn’t installed for Ask Life and Agents.",
          })
        : node(id, "ok")
    ),
    sources: SOURCES.map((id) => node(id, "ok")),
    today: {},
  });
  expect(missingCli.headline).toBe("Agent CLI not installed");
  expect(missingCli.needsHim).toBe("agents");

  // Broken isolated browser.
  const noBrowser = headlineOf({
    isNew: false,
    isWatcherStopped: false,
    life: LIFE.map((id) =>
      id === "agents"
        ? node("agents", "broken", {
            line: "Browser broken",
            name: "Agents",
            status: "Life’s isolated browser failed verification.",
          })
        : node(id, "ok")
    ),
    sources: SOURCES.map((id) => node(id, "ok")),
    today: {},
  });
  expect(noBrowser.headline).toBe("Life’s browser failed verification");

  // Nightly memory ok + report email failed.
  const mailFailed = headlineOf({
    isNew: false,
    isWatcherStopped: false,
    life: LIFE.map((id) =>
      id === "memory"
        ? node("memory", "broken", {
            line: "Mail failed",
            name: "Memory",
            status:
              "Memory is up to date, but the nightly report email couldn’t be sent.",
          })
        : node(id, "ok")
    ),
    sources: SOURCES.map((id) => node(id, "ok")),
    today: {},
  });
  expect(mailFailed.headline).toBe("Nightly report email failed");
  expect(mailFailed.needsHim).toBe("memory");
});
