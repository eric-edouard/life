import { afterEach, expect, setSystemTime, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MIN } from "../../core/clock";
import { openChatChanges, reachPass } from "../../host/messaging/chat-sync";
import type { NetworkReach } from "../../host/messaging/network-reach";
import { publishLinkFailure } from "../../host/platform/whatsapp-link-health";
import { whatsappLive } from "../../host/platform/whatsapp-live";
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
  refreshMainSessionHealth(
    now,
    dir,
    path,
    {
      sources: ["line", "telegram"],
    },
    null
  );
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
  const db = openAgentServiceStore(join(dir, "service.sqlite"));
  const chat = openChatChanges(path);
  const ask = { words: "Please update Life" };
  const clean = messageOf(db, ask).text;
  expect(clean).not.toContain("life_health");
  let calls = 0;
  const account = {
    instanceId: "private",
    driver: "claudeAgent",
    displayName: "private",
    message: "private",
    auth: { status: "unauthenticated" },
    status: "error",
    installed: true,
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
    expect(messageOf(db, ask).text).toBe(clean);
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

test("a failed link of WhatsApp's is told once, even where its reach is published too", async () => {
  const local = mkdtempSync(join(dir, "link-once-"));
  const signal = join(local, "health.json");
  const changes = join(local, "changes.sqlite");
  const chat = openChatChanges(changes);
  try {
    await reachPass(chat, {
      now: () => at,
      reaches: () =>
        Promise.resolve(
          new Map<string, NetworkReach>([["whatsapp", { state: "down" }]])
        ),
      stamp: join(local, "stamp"),
    });
    publishLinkFailure("down", signal, at);
    refreshMainSessionHealth(
      at,
      local,
      changes,
      { sources: ["whatsapp"], updateChecks: false },
      signal
    );
    expect(mainSessionHealthAt(at)?.networks).toEqual([
      {
        recovery: "Life retries automatically",
        source: "whatsapp",
        state: "down",
      },
    ]);
  } finally {
    chat.close();
  }
});

test("Windows reports only active linked sync failures without chat-sync, account details or QR", async () => {
  const local = mkdtempSync(join(tmpdir(), "life-windows-link-"));
  const signal = join(local, "health.json");
  const noStore = join(local, "missing.sqlite");
  let enabled = true;
  const link = whatsappLive(
    () => Promise.resolve(),
    join(local, "mode.json"),
    () => enabled
  );
  let id = 0;
  const peer = {
    send(request: { id: number }) {
      id = request.id;
    },
  };
  const read = (
    now = at,
    sources: "whatsapp"[] = ["whatsapp"],
    windows: string | null = signal
  ) => {
    refreshMainSessionHealth(
      now,
      local,
      noStore,
      { sources, updateChecks: false },
      windows
    );
    return mainSessionHealthAt(now)?.networks;
  };
  const poll = () => {
    publishLinkFailure(link.failure(), signal, at);
    return read();
  };
  const event = (type: string) =>
    link.receive({ id, type, code: "private", reason: "private" }, peer);
  try {
    expect(poll()).toBeUndefined();
    event("ready");
    expect(poll()).toBeUndefined();
    await link.command("link");
    event("qr");
    expect(poll()).toBeUndefined();
    expect(existsSync(signal)).toBe(false);
    event("error");
    expect(poll()).toBeUndefined();
    await link.command("link");
    event("connected");
    event("error");
    expect(poll()).toEqual([
      {
        source: "whatsapp",
        state: "down",
        recovery: "Life retries automatically",
      },
    ]);
    expect(JSON.parse(readFileSync(signal, "utf-8"))).toEqual({
      at,
      state: "down",
    });
    expect(read(at, [])).toBeUndefined();
    expect(read(at, ["whatsapp"], null)).toBeUndefined();
    expect(read(at - 1)).toBeUndefined();
    expect(read(at + MIN)).toBeUndefined();
    event("connected");
    expect(poll()).toBeUndefined();
    link.detached(peer);
    expect(poll()?.[0]?.state).toBe("down");
    await link.command("pause");
    expect(poll()).toBeUndefined();
    event("ready");
    await link.command("sync");
    event("connected");
    event("unlinked");
    expect(poll()).toEqual([
      {
        source: "whatsapp",
        state: "signed_out",
        recovery:
          "Windows tray > Set up Life > Review setup (if shown) > Messaging > WhatsApp",
      },
    ]);
    await link.command("link");
    expect(poll()).toBeUndefined();
    event("connected");
    await link.command("unlink");
    event("unlinked");
    expect(poll()).toBeUndefined();
    await link.command("link");
    event("connected");
    event("unlinked");
    enabled = false;
    expect(poll()).toBeUndefined();
    enabled = true;
    expect(poll()).toBeUndefined();
    writeFileSync(
      signal,
      JSON.stringify({ state: "signed_out", at, qr: "private" })
    );
    expect(read()).toBeUndefined();
    writeFileSync(signal, "{");
    expect(read()).toBeUndefined();
    expect(() => publishLinkFailure("down", local, at)).not.toThrow();
    expect(existsSync(noStore)).toBe(false);
  } finally {
    rmSync(local, { recursive: true, force: true });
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
          "Life 1.2.0 is ready for your Mac. [Open Updates](life://open?screen=settings/computer/updates) to install it.",
        words: null,
      },
      {
        ask_key: "host_update:1.3.0",
        answer:
          "Life 1.3.0 is ready for your PC. [Open Updates](life://open?screen=settings/computer/updates) to see how to install it.",
        words: null,
      },
    ]);
  } finally {
    db.close();
    rmSync(local, { recursive: true, force: true });
  }
});
