import { expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { forgetCached } from "../../core/cached";
import * as logs from "../../core/log";
import { LIFE_STATE_DIR } from "../../core/paths";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import { INDEX, OUT } from "../../memory/store/memory-paths";
import { registeredSourcesOf } from "../../memory/units/source-registry";
import { SOURCES, withArchive } from "../../memory/units/sources";
import { providerOf } from "../../models/llm";
import { archiveDb } from "../../sources/archive/archived";
import type { OverviewAction } from "../../wire/overview";
import { Overview } from "../../wire/overview";
import { bridgeChecksNow } from "../bridges/bridge-check";
import { integrationHealthOf } from "../integrations/integration-health";
import type {
  Integration,
  IntegrationReads,
} from "../integrations/integrations";
import {
  aiFactsOf,
  missingOf,
  networkIntegrationsOf,
} from "../integrations/integrations";
import { hostPlatformFor } from "../platform/host-platform";
import {
  publishLinkFailure,
  readWhatsappLink,
} from "../platform/whatsapp-link-health";
import type { OverviewReads } from "./read-overview";
import {
  connectionsOf,
  coveredMsOf,
  createOverview,
  OVERVIEW_READS,
  remoteOf,
  watcherOf,
} from "./read-overview";

// The whole answer over made-up reads: whatever a read does, the answer comes, and only its own fact goes.

const ADDRESS = () => ({ address: null, expires: null });
const HOUR = 3_600_000;
const ago = (hours: number) =>
  new Date(Date.now() - hours * HOUR).toISOString();

/** A quiet, well Life: nothing connected, everything readable. */
const well: OverviewReads = {
  accounts: () => undefined,
  backup: () => ({ isOn: true, okAt: ago(5), snapshot: "ab" }),
  bridges: () => Promise.resolve({ checking: [], down: [], linked: [] }),
  changes: () =>
    Promise.resolve([
      { changedAt: ago(1), id: "matter_1", title: "Plan the lake weekend" },
    ]),
  credits: () => Promise.resolve(undefined),
  engines: () => Promise.resolve(["claude"]),
  google: () => Promise.resolve({ accounts: [], short: [] }),
  holdings: () => Promise.resolve({ held: new Map(), uncounted: [] }),
  imports: () => new Map(),
  integrations: () =>
    Promise.resolve([
      {
        group: "ai",
        icon: "ai",
        id: "ai",
        name: "Claude",
        privacy: "",
        requirements: [],
        state: "working",
        value: { answer: "", ask: "" },
      },
    ]),
  jobs: () =>
    Promise.resolve({
      isVoiceRead: true,
      nights: { failedAt: null, nextAt: ago(-9), okAt: ago(7) },
      phones: [],
      watcher: "ok",
    }),
  origin: () => ({ at: undefined }),
  paired: () => ({ apps: [], hasPhone: false }),
  people: () => Promise.resolve(12),
  power: () =>
    Promise.resolve({
      battery: 80,
      idleSeconds: 1,
      isGranted: true,
      isHeld: true,
      isHeldByLife: true,
      isHot: false,
      isOnBattery: false,
    }),
  screenAccess: () => Promise.resolve(true),
  screenWindows: () => undefined,
  unreadLanguage: () => undefined,
  spending: () => undefined,
  today: () =>
    Promise.resolve({
      bySource: new Map(),
      screen: undefined,
      speech: undefined,
      unreadable: [],
    }),
  waiting: () => Promise.resolve(1),
  work: () => Promise.resolve({ ended: [], state: "on", today: 0, working: 0 }),
};
/** As the windows ask: again until there is an answer. */
const answered = async (
  ask: () => Promise<unknown>,
  tries = 10
): Promise<Overview> => {
  const answer = await ask();
  return answer === null && tries > 1
    ? await answered(ask, tries - 1)
    : Overview.parse(answer);
};
const read = async (own: Partial<OverviewReads> = {}, isWindows = false) =>
  await answered(
    createOverview(
      ADDRESS,
      { ...well, ...own },
      { host: hostPlatformFor(isWindows), waitMs: 40 }
    )
  );
const healthOf = (o: Overview, id: string) =>
  [...o.sources, ...o.life].find((n) => n.id === id)?.health;

test("a well Life is All good", async () => {
  const o = await read();
  expect([o.headline, o.needsHim]).toEqual(["All good", null]);
  expect(o.life.map((n) => n.id)).toEqual([
    "memory",
    "agents",
    "phone-app",
    "ai",
    "backup",
  ]);
});

test("a slow read of what is connected is waited for, never shown as not checked", async () => {
  const slow = async () => {
    await Bun.sleep(300);
    return await well.integrations();
  };
  const make = createOverview(
    ADDRESS,
    { ...well, integrations: slow },
    { host: hostPlatformFor(false), waitMs: 200 }
  );
  expect(healthOf(Overview.parse(await make()), "ai")).toBe("ok");
});

test("a look at the sources still running is no answer yet, at the start or later, then the true one", async () => {
  let looked = Promise.withResolvers<void>();
  const now = spyOn(performance, "now");
  const ask = createOverview(
    ADDRESS,
    {
      ...well,
      integrations: async () => {
        await looked.promise;
        return await well.integrations();
      },
    },
    { host: hostPlatformFor(false), waitMs: 100 }
  );
  try {
    const real = Bun.nanoseconds.bind(Bun);
    const lookAfter = async (minutes: number) => {
      now.mockImplementation(() => real() / 1e6 + minutes * 60_000);
      looked = Promise.withResolvers<void>();
      expect(await ask()).toBeNull();
      looked.resolve();
      await Bun.sleep(5);
    };
    await lookAfter(0);
    expect(healthOf(await answered(ask), "ai")).toBe("ok");
    // This one ends with nobody asking: the window was closed.
    await lookAfter(10);
    await lookAfter(20);
    expect(healthOf(await answered(ask), "ai")).toBe("ok");
  } finally {
    now.mockRestore();
  }
});

test.each(Object.keys(OVERVIEW_READS))(
  "%s failing or hanging costs its own fact, never the answer nor another's health",
  async (key) => {
    const logged = spyOn(logs, "log").mockReturnValue();
    try {
      for (const broken of [
        () => {
          throw new Error("/Users/sam/x: sam@example.com");
        },
        () => Promise.withResolvers<never>().promise,
      ]) {
        const began = performance.now();
        const o = await read({ [key]: broken });
        expect(performance.now() - began).toBeLessThan(3000);
        expect(JSON.stringify(o)).not.toMatch(/sam@|\/Users/);
        // What can't be read is never said to be broken.
        expect(
          [...o.sources, ...o.life].filter((n) => n.health === "broken")
        ).toEqual([]);
      }
    } finally {
      logged.mockRestore();
    }
  }
);

test("stores that can't be read are unknown, and the headline never says All good", async () => {
  const logged = spyOn(logs, "log").mockReturnValue();
  const fail = () => {
    throw new Error("locked");
  };
  try {
    const o = await read({
      backup: fail,
      integrations: fail,
      jobs: fail,
      work: fail,
    });
    expect(
      ["memory", "agents", "ai", "backup", "line"].map((id) => healthOf(o, id))
    ).toEqual(Array.from({ length: 5 }, () => "unknown"));
    expect(o.headline).toBe("No problem found");
  } finally {
    logged.mockRestore();
  }
});

test("OpenRouter's balance that can't be read is not checked, never ready nor used up", async () => {
  const { integration: terms } = providerOf("openrouter");
  const facts = aiFactsOf(
    {
      credits: null,
      host: "openrouter.ai",
      installed: true,
      keys: [
        {
          name: "OPENROUTER_API_KEY",
          opens: "https://openrouter.ai",
          set: true,
        },
      ],
      online: true,
      signedIn: true,
    },
    terms
  );
  const o = await read({
    integrations: async () =>
      (await well.integrations())?.map((i) => ({
        ...i,
        requirements: [...facts.requirements],
        state: integrationHealthOf(facts).state,
      })),
  });
  expect(o.life.find((n) => n.id === "ai")).toMatchObject({
    health: "unknown",
    line: "Not checked",
  });
});

test("a key OpenRouter refuses reaches the overview as refused, never as an outage", async () => {
  const o = await read({
    integrations: async () =>
      (await well.integrations())?.map((i) => ({
        ...i,
        requirements: [
          {
            done: false,
            kind: "key" as const,
            name: "OPENROUTER_API_KEY",
            opens: "https://openrouter.ai",
          },
        ],
        state: "broken" as const,
        why: "OpenRouter refused the key",
      })),
  });
  expect(o.life.find((n) => n.id === "ai")).toMatchObject({
    health: "broken",
    line: "Key refused",
  });
});

test("two broken nodes: counted, both red, the first one named", async () => {
  const o = await read({
    backup: () => ({ error: "no space left", isOn: true, okAt: ago(30) }),
    work: () => Promise.resolve({ state: "stopped" }),
  });
  expect([
    o.headline,
    o.needsHim,
    healthOf(o, "agents"),
    healthOf(o, "backup"),
  ]).toEqual(["2 things need you", "agents", "broken", "broken"]);
});

test("one health check the voice server missed is not a stop while Life still reads from it", async () => {
  const row = (id: string, state: "broken" | "working") => ({
    group: "voice" as const,
    icon: "voice",
    id,
    name: "Voice",
    privacy: "",
    requirements:
      id === "pendant"
        ? [{ done: true, kind: "device" as const, what: "pendant" as const }]
        : [],
    source: "voice",
    state,
    value: { answer: "", ask: "" },
  });
  const nights = { failedAt: null, nextAt: ago(-9), okAt: ago(7) };
  const seen = async (isVoiceRead: boolean) => {
    const o = await read({
      integrations: () =>
        Promise.resolve([row("pendant", "working"), row("voice", "broken")]),
      jobs: () =>
        Promise.resolve({ isVoiceRead, nights, phones: [], watcher: "ok" }),
    });
    return [healthOf(o, "voice"), o.needsHim];
  };
  expect([await seen(true), await seen(false)]).toEqual([
    ["unknown", null],
    ["broken", "voice"],
  ]);
});

test("with the pendant off, a watcher that doesn't run has stopped", () => {
  expect([
    watcherOf("off", true),
    watcherOf("off", false),
    watcherOf("ok", true),
    watcherOf("not-polling", true),
    watcherOf("unknown", false),
  ]).toEqual(["off", "stopped", "ok", "stopped", "unknown"]);
});

test("a state file cut short is unknown, never a new Life's", async () => {
  const logged = spyOn(logs, "log").mockReturnValue();
  const files = [
    join(LIFE_STATE_DIR, "backup.json"),
    join(OUT, "nightly.json"),
  ];
  const { backup, jobs } = OVERVIEW_READS;
  const isRead = () => {
    try {
      backup();
      return true;
    } catch {
      return false;
    }
  };
  try {
    for (const file of files) {
      rmSync(file, { force: true });
    }
    expect([isRead(), (await jobs()).nights?.okAt]).toEqual([true, null]);
    for (const file of files) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, '{"okAt":"2026-');
    }
    expect([isRead(), (await jobs()).nights]).toEqual([false, undefined]);
  } finally {
    for (const file of files) {
      rmSync(file, { force: true });
    }
    logged.mockRestore();
  }
});

test("one archive that can't be counted is named; an empty count is asked again after ten seconds", async () => {
  const logged = spyOn(logs, "log").mockReturnValue();
  const source = SOURCES.find(
    (s) => s.store !== undefined && s.integration !== undefined
  );
  if (!source) {
    throw new Error("no archived source");
  }
  const file = archiveDb(source.name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, "");
  const counted = spyOn(source, "holding").mockImplementation(() => {
    throw new Error("locked");
  });
  const from = performance.now();
  const time = spyOn(performance, "now");
  try {
    const failed = await OVERVIEW_READS.holdings();
    expect([failed.uncounted, failed.held.has(source.name)]).toEqual([
      [source.name],
      false,
    ]);
    // What the integrations keep of a count that failed: empty.
    counted.mockReturnValue(null);
    expect((await OVERVIEW_READS.holdings()).uncounted).toEqual([source.name]);
    counted.mockReturnValue({ count: 3, earliest: null, noun: "messages" });
    time.mockReturnValue(from + 60_000);
    const again = await OVERVIEW_READS.holdings();
    expect([again.uncounted, again.held.get(source.name)?.count]).toEqual([
      [],
      3,
    ]);
  } finally {
    time.mockRestore();
    counted.mockRestore();
    logged.mockRestore();
    rmSync(file, { force: true });
  }
});

test("a memory index that can't be read leaves its own sources uncounted; one never built holds nothing", async () => {
  const logged = spyOn(logs, "log").mockReturnValue();
  const inMemory = SOURCES.find(
    (s) =>
      s.store === undefined && s.integration !== undefined && s.kind !== "voice"
  )?.name;
  if (inMemory === undefined) {
    throw new Error("no source kept in memory alone");
  }
  // Another test file run before this one may have built the made-up index.
  rmSync(INDEX, { force: true });
  forgetCached("holding:memory");
  try {
    expect((await OVERVIEW_READS.holdings()).uncounted).not.toContain(inMemory);
    mkdirSync(dirname(INDEX), { recursive: true });
    writeFileSync(INDEX, "not a database");
    forgetCached("holding:memory");
    expect((await OVERVIEW_READS.holdings()).uncounted).toContain(inMemory);
  } finally {
    logged.mockRestore();
    rmSync(INDEX, { force: true });
    forgetCached("holding:memory");
  }
});

test("on Windows every word is a PC's", async () => {
  expect(JSON.stringify(await read({}, true))).not.toMatch(/\bMac\b/);
});

test("time spoken or on a screen is counted once where spans overlap, each conversation or device its own", () => {
  const span = (of: string, from: number, to: number) => ({
    at: new Date(from).toISOString(),
    of,
    until: new Date(to).toISOString(),
  });
  expect(
    coveredMsOf([
      span("a", 0, 10),
      span("a", 5, 20),
      span("a", 30, 40),
      span("b", 0, 10),
    ])
  ).toBe(40);
});

test("outside access is on only at Life's own address with a live certificate", () => {
  const now = new Date();
  const own = { address: "https://made-up.example", expires: ago(-24) };
  expect([
    remoteOf(undefined, own, now),
    remoteOf("http://127.0.0.1:1", own, now),
    remoteOf("https://made-up.example", own, now),
    remoteOf("https://made-up.example", { ...own, expires: ago(24) }, now),
    remoteOf("https://another.example", own, now),
  ]).toEqual(["none", "none", "on", "stopped", undefined]);
});

/** What a Windows PC shows, from its own descriptors through the builders Life runs: only its files and saved counts are made up. */
async function windowsOverview({
  archive = { ok: true, value: { at: null } },
  choice,
  failure,
  held = [],
  on = ["whatsapp"],
}: {
  archive?: Parameters<IntegrationReads["newest"]["set"]>[1];
  choice?: string;
  failure?: "down" | "down_stopped";
  held?: string[];
  on?: string[];
}) {
  const dir = mkdtempSync(join(tmpdir(), "windows-overview-"));
  const files = {
    choice: join(dir, "live.json"),
    health: join(dir, "health.json"),
  };
  const sources = registeredSourcesOf(true).map(withArchive);
  const now = new Date();
  try {
    if (choice !== undefined) {
      writeFileSync(files.choice, JSON.stringify(choice));
    }
    publishLinkFailure(failure, files.health, now.getTime());
    const checks = await bridgeChecksNow({
      enabled: sources.filter((s) => on.includes(s.name)),
      readLink: () => readWhatsappLink({ ...files, now: now.getTime() }),
    });
    const holdings = new Map(
      held.map((name) => [
        name,
        {
          count: 1200,
          earliest: "2019-03-04T00:00:00.000Z",
          noun: "messages" as const,
        },
      ])
    );
    const rows = networkIntegrationsOf(
      {
        accountsShortOfGrant: [],
        bridges: checks,
        failingStores: new Map(),
        fullDiskAccess: "missing",
        google: [],
        isHomeserverMissing: true,
        life: { error: "not set up", ok: false },
        missing: new Map(sources.map((d) => [d.name, missingOf(d)])),
        newest: new Map([["whatsapp", archive]]),
        now,
        on: new Set(on),
        storeAbsent: new Map(),
        t: now.getTime(),
        turn: { ok: true, value: null },
      },
      (d) => (held.includes(d.name) ? { holds: "1,200 messages" } : {}),
      sources
    );
    const overview = await createOverview(
      ADDRESS,
      {
        ...well,
        bridges: () => connectionsOf(checks, sources),
        holdings: () => Promise.resolve({ held: holdings, uncounted: [] }),
        integrations: () => Promise.resolve(rows),
      },
      { host: hostPlatformFor(true), sources, waitMs: 40 }
    )();
    return { nodes: Overview.parse(overview).sources, rows };
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}
const CONNECT: OverviewAction = {
  account: null,
  kind: "sign_in",
  with: "whatsapp",
};

test.each<
  [
    string,
    Parameters<typeof windowsOverview>[0],
    [string, string, string | undefined, OverviewAction | undefined],
  ]
>([
  ["never linked", { on: [] }, ["off", "Not connected", "Connect", CONNECT]],
  [
    "only an older chat imported",
    { held: ["whatsapp"] },
    ["off", "Off. What it saved is still here.", "Connect", CONNECT],
  ],
  [
    "paused by him",
    { choice: "paused", held: ["whatsapp"] },
    ["off", "Off. What it saved is still here.", "Connect", CONNECT],
  ],
  [
    "linked, no message yet",
    { choice: "sync" },
    ["ok", "Working", "Import older chats", { kind: "older_chats" }],
  ],
  [
    "the link down",
    { choice: "sync", failure: "down", held: ["whatsapp"] },
    [
      "broken",
      "WhatsApp stopped answering. Your saved messages are safe.",
      "Try again",
      { kind: "retry", part: "whatsapp" },
    ],
  ],
  [
    "the link given up",
    { choice: "sync", failure: "down_stopped", held: ["whatsapp"] },
    [
      "broken",
      "WhatsApp stopped answering. Your saved messages are safe.",
      "Try again",
      { kind: "retry", part: "whatsapp" },
    ],
  ],
  [
    "the archive unreadable, its link down with it",
    {
      archive: { error: "SQLITE_BUSY", ok: false },
      choice: "sync",
      failure: "down",
      held: ["whatsapp"],
    },
    [
      "broken",
      "Life can’t read WhatsApp right now. What it saved is safe.",
      "Try again",
      { kind: "retry", part: "archive" },
    ],
  ],
  [
    "unlinked from the phone",
    { choice: "lost", held: ["whatsapp"] },
    [
      "broken",
      "WhatsApp signed Life out. New messages come in once you sign in again.",
      "Sign in again",
      CONNECT,
    ],
  ],
])("WhatsApp on Windows, %s", async (_name, made, expected) => {
  // No archive is made here: its own descriptor calls that missing, a linked device doesn't (`missingOf`).
  expect(
    registeredSourcesOf(true)
      .map(withArchive)
      .find((s) => s.name === "whatsapp")
      ?.missing?.()
  ).toBe("WhatsApp not archived yet");
  const { nodes, rows } = await windowsOverview(made);
  expect(
    nodes
      .filter((n) => n.id === "whatsapp")
      .map((n) => [n.health, n.status, n.action?.words, n.action?.does])
  ).toEqual([expected]);
  // While the old link reads it, no bridge's download is announced: only once he connects it anew.
  expect(
    rows
      .filter((r) => r.id === "network:whatsapp")
      .map((r) => [r.isHomeserverMissing, r.requirements])
  ).toEqual([
    [
      expected[0] === "off" ? true : undefined,
      [expect.objectContaining({ kind: "sign_in" })],
    ],
  ]);
});

test("on Windows a network a bridge reads is there as on a Mac, on or off, with its button", async () => {
  const { nodes } = await windowsOverview({
    held: ["line", "telegram"],
    on: ["line", "instagram"],
  });
  expect(
    nodes.map((n) => [n.id, n.health, n.status, n.action !== null])
  ).toEqual([
    ["whatsapp", "off", "Not connected", true],
    ["instagram", "off", "Sign in to Instagram to finish.", true],
    [
      "line",
      "broken",
      "LINE signed Life out. New messages come in once you sign in again.",
      true,
    ],
    ["messenger", "off", "Not connected", true],
    ["linkedin", "off", "Not connected", true],
    ["telegram", "off", "Off. What it saved is still here.", true],
  ]);
});

test("on Windows, integrations that can't be read list each messaging network unchecked", async () => {
  const overview = await answered(
    createOverview(
      ADDRESS,
      { ...well, integrations: () => undefined },
      {
        host: hostPlatformFor(true),
        sources: registeredSourcesOf(true),
        waitMs: 40,
      }
    )
  );
  const chats = overview.sources.filter((n) => n.group === 0);
  for (const id of ["whatsapp", "line"]) {
    expect(chats.map((n) => [n.id, n.health])).toContainEqual([id, "unknown"]);
  }
});

test("overview-press-then-read: a window already open shows what was just saved, never the facts it kept", async () => {
  const before = readSettings();
  try {
    writeSettings(SETTINGS, {
      ...before,
      backup: { repository: "/Volumes/Made up" },
      openAtLogin: true,
      sources: ["gmail"],
    });
    let canSee = true;
    const gmail: Integration = {
      group: "sources",
      icon: "gmail",
      id: "source:gmail",
      name: "Gmail",
      privacy: "",
      requirements: [],
      source: "gmail",
      state: "working",
      value: { answer: "", ask: "" },
    };
    let apps = [{ client: "c1", name: "Claude", usedAt: new Date() }];
    const ask = createOverview(
      ADDRESS,
      {
        ...well,
        integrations: async () => [
          ...((await well.integrations()) ?? []),
          gmail,
        ],
        paired: () => ({ apps, hasPhone: false }),
        screenAccess: () => canSee,
      },
      { host: hostPlatformFor(false), waitMs: 40 }
    );
    const nowOf = async () => {
      const overview = await answered(ask);
      const nodes = [overview.computer, ...overview.sources, ...overview.life];
      return {
        backup: healthOf(overview, "backup"),
        fix: overview.computer.controls.find((c) => c.id === "screen-on-phone")
          ?.fix?.words,
        now: Object.fromEntries(
          nodes.flatMap((n) => n.controls.map((c) => [c.id, c.now]))
        ),
      };
    };
    const first = await nowOf();
    expect(first).toMatchObject({
      backup: "ok",
      now: { backup: "on", login: "on", "source:gmail": "shown" },
    });
    expect(first.now).toHaveProperty(["app:Claude"]);

    setSettings({
      backup: { off: true, repository: "/Volumes/Made up" },
      host: { screenOnPhone: true },
      memory: { hiddenSources: ["gmail"] },
      openAtLogin: false,
    });
    apps = [];
    canSee = false;
    const after = await nowOf();
    expect(after).toMatchObject({
      backup: "off",
      fix: "Allow",
      now: { backup: "off", login: "off", "source:gmail": "hidden" },
    });
    expect(after.now).not.toHaveProperty(["app:Claude"]);
  } finally {
    writeSettings(SETTINGS, before);
  }
});

test.skipIf(process.platform === "win32")(
  "google-offline: an account Google couldn’t be asked about is unchecked, never signed out",
  async () => {
    const bin = mkdtempSync(join(tmpdir(), "gog-offline-"));
    const unreachable = JSON.stringify({
      accounts: [
        {
          email: "ana@example.test",
          error: "dial tcp: lookup oauth2.googleapis.com: no such host",
          valid: false,
        },
      ],
    });
    writeFileSync(join(bin, "gog"), `#!/bin/sh\necho '${unreachable}'\n`, {
      mode: 0o755,
    });
    const before = {
      password: process.env.GOG_KEYRING_PASSWORD,
      path: process.env.PATH,
    };
    process.env.GOG_KEYRING_PASSWORD = "made-up";
    process.env.PATH = `${bin}:${before.path}`;
    forgetCached("gog accounts");
    try {
      expect(await OVERVIEW_READS.google()).toEqual({
        accounts: [
          { address: "ana@example.test", isUnchecked: true, valid: false },
        ],
        short: [],
      });
    } finally {
      process.env.PATH = before.path;
      if (before.password === undefined) {
        delete process.env.GOG_KEYRING_PASSWORD;
      } else {
        process.env.GOG_KEYRING_PASSWORD = before.password;
      }
      forgetCached("gog accounts");
      rmSync(bin, { force: true, recursive: true });
    }
  }
);

test("connectionsOf: bridges still starting up after a restart read as checking, not down", () => {
  const checks = new Map([
    [
      "whatsapp",
      {
        isAdded: true as const,
        ok: false,
        signedIn: true,
        text: "whatsapp bridge not answering: connect ECONNREFUSED",
      },
    ],
    [
      "telegram",
      {
        canReconnectFromPhone: true as const,
        isAdded: true as const,
        needsSignIn: true as const,
        ok: false,
        signedIn: false,
        text: "not signed in",
      },
    ],
  ]);
  const warming = connectionsOf(checks, SOURCES, true);
  expect(warming.checking).toContain("whatsapp");
  expect(warming.down).not.toContain("whatsapp");
  expect(warming.down).toContain("telegram");

  const settled = connectionsOf(checks, SOURCES, false);
  expect(settled.checking).not.toContain("whatsapp");
  expect(settled.down).toContain("whatsapp");
  expect(settled.down).toContain("telegram");

  // Windows WhatsApp sets `linked` alongside `bridge.hasOwnArchive`: warmup must still report `checking`, not broken archive.
  const winSources = SOURCES.map((s) =>
    s.name === "whatsapp"
      ? {
          ...s,
          linked: {
            adopt: () => false,
            append: () => false,
            askedLogin: () => undefined,
            isReplaced: () => false,
          },
        }
      : s
  );
  const winWarming = connectionsOf(checks, winSources, true);
  expect(winWarming.checking).toContain("whatsapp");
  expect(winWarming.down).not.toContain("whatsapp");
});
