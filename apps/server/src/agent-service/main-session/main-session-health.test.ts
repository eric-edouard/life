import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MIN } from "../../core/clock";
import { openChatChanges, reachPass } from "../../host/messaging/chat-sync";
import type { NetworkReach } from "../../host/messaging/network-reach";
import * as connections from "../../memory/units/not-connected";
import { refreshAgentChoices } from "../runtimes/t3/t3-catalog";
import { openAgentServiceStore } from "../store/agent-service-writes";
import {
  announceHostUpdateInThread,
  mainSessionHealthAt,
  refreshMainSessionHealth,
} from "./main-session-health";
import { messageOf, steeredOf } from "./main-session-prompt";

const at = 1_800_000_000_000;
const status = {
  at,
  current: "1.1.0",
  target: "1.2.0",
  phase: "desktop",
  platform: "windows",
  notes: "private",
};
const dir = mkdtempSync(join(tmpdir(), "life-health-"));
const file = join(dir, "status.json");
const path = join(dir, "changes.sqlite");
const choices = join(dir, "choices.json");
const observe = (now = at) =>
  refreshMainSessionHealth(now, dir, path, {
    sources: ["line", "telegram"],
  });
const publish = (patch: Record<string, unknown> = {}) => {
  writeFileSync(file, JSON.stringify({ ...status, ...patch }));
  observe();
  return mainSessionHealthAt(at)?.update;
};

afterEach(async () => {
  setSystemTime();
  refreshMainSessionHealth(at, dir, path, { sources: [], updateChecks: false });
  await refreshAgentChoices(
    { config: () => Promise.resolve({ providers: [] }) },
    choices
  );
});

test("only newer actionable releases disclose where to confirm, never approval or notes", () => {
  setSystemTime(at);
  expect(publish()).toEqual({
    current: "1.1.0",
    target: "1.2.0",
    platform: "windows",
    confirmOn: "computer",
  });
  expect(mainSessionHealthAt(at + MIN)).toBeUndefined();
  expect(
    publish({
      platform: "mac",
      phase: "available",
      offerId: crypto.randomUUID(),
    })
  ).toEqual({
    current: "1.1.0",
    target: "1.2.0",
    platform: "mac",
    confirmOn: "phone",
  });
  refreshMainSessionHealth(at, dir, path, { sources: [], updateChecks: false });
  expect(mainSessionHealthAt(at)).toBeUndefined();
  for (const patch of [
    { at: at + 1 },
    { at: at - MIN },
    { deferred: true },
    { target: "1.1.0" },
    { target: "1.0.99" },
    { target: "invalid" },
    { phase: "available" },
    { phase: "installing" },
    { phase: "failed" },
    { phase: "current" },
  ]) {
    expect(publish(patch)).toBeUndefined();
  }
});

test("background evidence reaches ordinary asks, voice and steers as data only, then disappears", async () => {
  setSystemTime(at);
  // Everything connected: only what a check found is said.
  using _connected = spyOn(connections, "notConnected").mockReturnValue([]);
  const db = openAgentServiceStore(join(dir, "service.sqlite"));
  const chat = openChatChanges(path);
  const ask = { words: "Please update Life" };
  const clean = messageOf(db, ask).text;
  expect(clean).not.toContain("life_health");
  // Unconnected sources alone belong in mainSessionDigest, never injecting main-session-health.v3 into messageOf/steeredOf.
  {
    using _missing = spyOn(connections, "notConnected").mockReturnValue([
      {
        connectAt: "life://open?screen=settings/appointmentsCalendar",
        what: "calendar",
      },
    ]);
    expect(messageOf(db, ask).text).not.toContain("life_health");
    expect(steeredOf(db, ask, 1).text).not.toContain("life_health");
  }
  let calls = 0;
  const account = {
    instanceId: "private",
    driver: "claudeAgent",
    displayName: "private",
    message: "private",
    auth: { status: "unauthenticated" },
    status: "error",
    installed: true,
    setup: { canAuthenticate: true },
    enabled: true,
    models: [],
  };
  const client = {
    config: () => {
      calls++;
      return Promise.resolve({
        providers: [
          account,
          { ...account, driver: "codex", enabled: false },
          { ...account, driver: "private", installed: false },
          { ...account, driver: "private", auth: { status: "unknown" } },
        ],
      });
    },
  };
  let now = at;
  const reaches = new Map<string, NetworkReach>([
    ["line", { state: "down", reads: true, why: "private" }],
    ["telegram", { state: "connecting" }],
    ["whatsapp", { state: "signed_out" }],
  ]);
  const check = () =>
    reachPass(chat, {
      now: () => now,
      stamp: join(dir, "stamp"),
      reaches: () => Promise.resolve(reaches),
    });
  try {
    await refreshAgentChoices(client, choices);
    await check();
    publish();
    rmSync(file);
    const health = mainSessionHealthAt(at);
    expect(health?.signIn).toEqual(["Claude Code"]);
    expect(health?.networks).toEqual([
      { source: "line", state: "down", reads: true },
    ]);
    for (const { text } of [
      messageOf(db, ask),
      messageOf(db, { ...ask, spoken: { at: "10:42", trigger: "wake" } }),
      steeredOf(db, ask, 1),
    ]) {
      expect(text).toContain(ask.words);
      expect(text).toContain('<life-data from="life_health"');
      expect(text).toContain(JSON.stringify(health));
      expect(text).not.toContain("private");
    }
    expect(calls).toBe(1);
    setSystemTime(at + MIN);
    const withoutNow = (text: string) => text.replace(/^Now .*$/mu, "");
    expect(withoutNow(messageOf(db, ask).text)).toBe(withoutNow(clean));
    now = at + MIN;
    observe(now);
    expect(mainSessionHealthAt(now)).toBeUndefined();
    await check();
    writeFileSync(file, "{");
    observe(now);
    expect(mainSessionHealthAt(now)?.networks).toEqual(health?.networks);
    reaches.set("line", { state: "ready" });
    await check();
    observe(now);
    expect(mainSessionHealthAt(now)).toBeUndefined();
    await refreshAgentChoices(client, choices);
    await expect(
      refreshAgentChoices({ config: () => Promise.resolve(null) }, choices)
    ).rejects.toThrow();
    expect(mainSessionHealthAt(now)).toBeUndefined();
  } finally {
    chat.close();
    db.close();
  }
});

test("announceHostUpdateInThread posts once per newer version with a direct Updates link", () => {
  setSystemTime(at);
  const local = mkdtempSync(join(tmpdir(), "life-health-thread-"));
  const db = openAgentServiceStore(join(local, "service.sqlite"));
  try {
    expect(announceHostUpdateInThread(db, at)).toBe(false);

    publish({
      platform: "mac",
      phase: "available",
      offerId: crypto.randomUUID(),
    });
    expect(announceHostUpdateInThread(db, at)).toBe(true);
    expect(announceHostUpdateInThread(db, at)).toBe(false);

    publish({
      platform: "windows",
      phase: "desktop",
      target: "1.3.0",
    });
    expect(announceHostUpdateInThread(db, at)).toBe(true);

    const rows = db
      .query<{ ask_key: string; answer: string; words: string | null }, []>(
        "select ask_key, answer, words from thread_entry order by id"
      )
      .all();
    expect(rows).toEqual([
      {
        ask_key: "host_update:1.2.0",
        answer:
          "Life 1.2.0 is ready for your computer. [See what's new](life://open?screen=settings/computer/updates)",
        words: null,
      },
      {
        ask_key: "host_update:1.3.0",
        answer:
          "Life 1.3.0 is ready for your computer. [See what's new](life://open?screen=settings/computer/updates)",
        words: null,
      },
    ]);
  } finally {
    db.close();
    rmSync(local, { recursive: true, force: true });
  }
});
