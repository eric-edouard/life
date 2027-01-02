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
import { Overview } from "../../wire/overview";
import { FIXED_MAC_STEPS } from "../../wire/settings/mac-step-catalog";
import { readOrCreateHostId } from "../backups/move-lease";
import { bridgeChecksNow } from "../bridges/bridge-check";
import { remoteOf } from "../connector/web-address-state";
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
import type { AIAccountsOverview } from "../settings/ai-accounts-overview";
import { helperNodesOf } from "./life-nodes";
import { collectOnControlOf } from "./overview-controls";
import { overviewActions } from "./overview/overview-actions";
import type { OverviewReads } from "./read-overview";
import {
  connectionsOf,
  paymentsHelperOf,
  satelliteOverviewOf,
  unreadyAgentsOf,
  coveredMsOf,
  createOverview,
  OVERVIEW_READS,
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
  backup: () => ({
    isOn: true,
    okAt: ago(5),
    snapshot: "ab",
    verifiedAt: ago(5),
    verifiedHostId: readOrCreateHostId(),
    verifiedSnapshot: "abffff",
  }),
  bridges: () => Promise.resolve({ checking: [], down: [] }),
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
      lastCaptureAt: ago(1),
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
  todoChecks: () => Promise.resolve([]),
  browser: () => "idle",
  tools: () => "ok",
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
        ...integrationHealthOf(facts),
      })),
  });
  expect(o.life.find((n) => n.id === "ai")).toMatchObject({
    health: "unknown",
    line: "Not checked",
  });
});

test("a failed AI login check is neither ready nor asking for setup", async () => {
  const facts = aiFactsOf(
    {
      credits: null,
      host: "example.test",
      installed: true,
      isUnread: true,
      keys: [],
      online: true,
      signedIn: false,
    },
    providerOf("claude").integration
  );
  const o = await read({
    integrations: async () =>
      (await well.integrations())?.map((i) => ({
        ...i,
        requirements: [...facts.requirements],
        ...integrationHealthOf(facts),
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
    remoteOf(own.address, { ...own, expires: "unreadable" }, now),
  ]).toEqual(["none", "none", "on", "stopped", undefined, undefined]);
});

/** What a Windows PC shows, from its own descriptors through the builders Life runs: only its saved counts are made up. */
async function windowsOverview({
  archive = { ok: true, value: { at: null } },
  held = [],
  on = ["whatsapp"],
}: {
  archive?: Parameters<IntegrationReads["newest"]["set"]>[1];
  held?: string[];
  on?: string[];
}) {
  const sources = registeredSourcesOf(true).map(withArchive);
  const now = new Date();
  const checks = await bridgeChecksNow({
    enabled: sources.filter((s) => on.includes(s.name)),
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
}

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
    ["screen-words", "off", "Off.", false],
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
      aiDeferred: true,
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
        gmailPrivacy: overview.sources.find((source) => source.id === "gmail")
          ?.privacy,
        now: Object.fromEntries(
          nodes.flatMap((n) => n.controls.map((c) => [c.id, c.now]))
        ),
      };
    };
    const first = await nowOf();
    expect(first.gmailPrivacy).toContain("until you choose one.");
    expect(first).toMatchObject({
      backup: "ok",
      now: { backup: "on", login: "on", "source:gmail": "shown" },
    });
    expect(first.now).toHaveProperty(["app:Claude"]);

    setSettings({
      aiDeferred: null,
      backup: { off: true, repository: "/Volumes/Made up" },
      host: { screenOnPhone: true },
      memory: { hiddenSources: ["gmail"] },
      openAtLogin: false,
    });
    apps = [];
    canSee = false;
    const after = await nowOf();
    expect(after.gmailPrivacy).toContain(
      "To understand it, Life sends what it reads to"
    );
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
});

test("an installed tool failure never claims the agents stopped or gives an all-clear", async () => {
  for (const tools of ["project", "desktop", "skills"] as const) {
    const o = await read({ tools: () => tools });
    expect(o.headline).toBe("Some agent tools don’t work");
    expect(o.life.find((n) => n.id === "agents")?.line).toBe("Tools broken");
    expect(o.needsHim).toBe("agents");
    expect(healthOf(o, "agents")).toBe("broken");
  }
  const off = await read(
    { tools: () => "project", work: () => ({ state: "off" }) },
    true
  );
  expect(healthOf(off, "agents")).toBe("broken");
  const stopped = await read({
    tools: () => "project",
    work: () => ({ state: "stopped" }),
  });
  expect(stopped.headline).toBe("Agents stopped");
  const unchecked = await read({ tools: () => undefined });
  expect(healthOf(unchecked, "agents")).toBe("unknown");
  expect(unchecked.headline).not.toBe("All good");
  expect(unchecked.life.find((n) => n.id === "agents")?.line).toBe(
    "Tools unchecked"
  );
});

test("forgetBridgeChecks immediately invalidates overview bridge and integration caches so Signed out never goes stale", async () => {
  const { forgetBridgeChecks } = await import("../bridges/bridge-check");
  let signedIn = false;
  const ask = createOverview(
    ADDRESS,
    {
      ...well,
      bridges: () => ({ checking: [], down: signedIn ? [] : ["instagram"] }),
      integrations: async () => [
        ...((await well.integrations()) ?? []),
        {
          bridgeLinked: signedIn,
          group: "messaging",
          icon: "instagram",
          id: "network:instagram",
          name: "Instagram",
          network: "instagram",
          privacy: "",
          requirements: [
            {
              done: signedIn,
              kind: "sign_in" as const,
              with: "network" as const,
            },
          ],
          source: "instagram",
          state: signedIn ? "working" : "waiting_on_user",
          value: { answer: "", ask: "" },
        },
      ],
      holdings: () => ({
        held: new Map([
          [
            "instagram",
            { count: 12, earliest: "2026-01-01", noun: "messages" as const },
          ],
        ]),
        uncounted: [],
      }),
    },
    { host: hostPlatformFor(false), waitMs: 40 }
  );

  const before = await answered(ask);
  const igBefore = before.sources.find((n) => n.id === "instagram");
  expect(igBefore?.line).toBe("Signed out");
  expect(igBefore?.health).toBe("broken");

  // Sign-in completes and invalidates bridge checks: the very next read (within the 5 s cache window) must see "working".
  signedIn = true;
  forgetBridgeChecks();

  const after = await answered(ask);
  const igAfter = after.sources.find((n) => n.id === "instagram");
  expect(igAfter?.health).toBe("ok");
  expect(igAfter?.line).not.toBe("Signed out");
});

test("unreadyAgentsOf names each unready account for its own role and distinguishes a missing CLI from one only not ready", () => {
  const baseAccounts = (): AIAccountsOverview => ({
    agents: {
      configured: "Chosen by you",
      effective: "Claude Code",
      instanceId: "claudeAgent",
    },
    askLife: {
      configured: "Chosen by you",
      effective: "Codex",
      instanceId: "codex",
      source: "custom",
    },
    at: "2026-12-22T12:30:00.000Z",
    memory: { engine: "claude", provider: "Claude" },
  });

  // Both ready -> none.
  expect(unreadyAgentsOf(baseAccounts(), () => true)).toEqual([]);

  // Only askLife unready (installed CLI) -> attributes Codex for ask_life, never Claude Code.
  const askLifeOnly = baseAccounts();
  askLifeOnly.askLife.isUnready = true;
  expect(unreadyAgentsOf(askLifeOnly, () => true)).toEqual([
    {
      kind: "not_ready",
      provider: "Codex",
      scope: "ask_life",
    },
  ]);

  // Only askLife unready with missing CLI binary -> missing_cli for Codex.
  expect(unreadyAgentsOf(askLifeOnly, (id) => id !== "codex")).toEqual([
    {
      kind: "missing_cli",
      provider: "Codex",
      scope: "ask_life",
    },
  ]);

  // Only agents unready with missing CLI binary -> missing_cli for Claude Code.
  const agentsOnly = baseAccounts();
  agentsOnly.agents.isUnready = true;
  expect(unreadyAgentsOf(agentsOnly, (id) => id !== "claudeAgent")).toEqual([
    {
      kind: "missing_cli",
      provider: "Claude Code",
      scope: "agents",
    },
  ]);

  // Both unready on two accounts -> each its own cause, never one provider for both.
  const both = baseAccounts();
  both.agents.isUnready = true;
  both.askLife.isUnready = true;
  expect(unreadyAgentsOf(both, (id) => id !== "codex")).toEqual([
    { kind: "missing_cli", provider: "Codex", scope: "ask_life" },
    { kind: "not_ready", provider: "Claude Code", scope: "agents" },
  ]);
  // Both on the same account -> said once.
  both.askLife.instanceId = "claudeAgent";
  expect(unreadyAgentsOf(both, () => true)).toEqual([
    { kind: "not_ready", provider: "Claude Code", scope: "both" },
  ]);
});

test("paymentsHelperOf keeps provider and bank errors", () => {
  const paymentsBase: Integration = {
    group: "sources",
    icon: "payments",
    id: "payments",
    name: "Payments",
    privacy: "",
    requirements: [],
    state: "broken",
    value: { answer: "", ask: "" },
  };

  expect(
    paymentsHelperOf({ ...paymentsBase, why: "Provider unavailable" })
  ).toEqual({ state: "broken", why: "Provider unavailable" });
  const consentExpired = paymentsHelperOf({
    ...paymentsBase,
    why: "Last bank sync 13 hours ago; the bank read fails: consent expired",
  });
  expect(consentExpired).toEqual({
    state: "broken",
    why: "Last bank sync 13 hours ago; the bank read fails: consent expired",
  });
  const [consentNode] = helperNodesOf({ payments: consentExpired });
  expect(consentNode?.line).toBe("Stopped");
  expect(consentNode?.line).not.toBe("No money");
  expect(consentNode?.status).toContain("consent expired");
  expect(consentNode?.status).not.toContain("money helper");
});

test("PR 2B: satelliteOverviewOf derives awake, sleeping, offline, paused, and unpaired states; collectOnControlOf disables local Photos on Windows", () => {
  const now = new Date("2026-12-26T20:10:00.000Z");
  const saved = {
    ...readSettings(),
    photos: { source: "satellite" as const },
    screen: { remembersWords: true, source: "satellite" as const },
  };
  expect(
    satelliteOverviewOf({
      now,
      pairedSatellite: undefined,
      saved,
      statusByClient: {},
    })
  ).toBeNull();

  const awake = satelliteOverviewOf({
    now,
    pairedSatellite: { client: "sat-1", name: "Life Satellite" },
    saved,
    statusByClient: {
      "sat-1": {
        clientId: "sat-1",
        collectors: { photos: true, screenWords: true },
        lastSeenAt: "2026-12-26T20:08:00.000Z",
        lastSyncedAt: "2026-12-26T20:08:00.000Z",
        missingPermissions: [],
        name: "MacBook Pro",
        paused: false,
        state: "awake",
      },
    },
  });
  expect(awake?.health).toBe("ok");
  expect(awake?.name).toBe("MacBook Pro");
  expect(awake?.line).toBe("Up to date");
  expect(awake?.status).toBe("Everything is up to date.");
  expect(awake?.collects).toEqual(["Photos", "Remember the screen"]);

  const sending = satelliteOverviewOf({
    now,
    pairedSatellite: { client: "sat-1", name: "Life Satellite" },
    saved,
    statusByClient: {
      "sat-1": {
        clientId: "sat-1",
        collectors: { photos: true, screenWords: true },
        lastSeenAt: "2026-12-26T20:09:00.000Z",
        lastSyncedAt: null,
        missingPermissions: [],
        name: "MacBook Pro",
        paused: false,
        photosSynced: 1240,
        photosTotal: 4820,
        state: "awake",
      },
    },
  });
  expect(sending?.line).toBe("Sending photos");
  expect(sending?.status).toBe("Sending your photos.");

  const needsPerm = satelliteOverviewOf({
    now,
    pairedSatellite: { client: "sat-1", name: "Life Satellite" },
    saved,
    statusByClient: {
      "sat-1": {
        clientId: "sat-1",
        collectors: { photos: true, screenWords: true },
        lastSeenAt: "2026-12-26T20:09:00.000Z",
        lastSyncedAt: null,
        missingPermissions: ["full_disk_access"],
        name: "MacBook Pro",
        paused: false,
        state: "awake",
      },
    },
  });
  expect(needsPerm?.health).toBe("broken");
  expect(needsPerm?.line).toBe("Needs permission");
  expect(needsPerm?.status).toBe("Open Life on MacBook Pro and click Allow.");

  const sleeping = satelliteOverviewOf({
    now,
    pairedSatellite: { client: "sat-1", name: "Life Satellite" },
    saved,
    statusByClient: {
      "sat-1": {
        clientId: "sat-1",
        collectors: { photos: true, screenWords: true },
        lastSeenAt: "2026-12-26T20:00:00.000Z",
        lastSyncedAt: null,
        missingPermissions: [],
        name: "MacBook Pro",
        paused: false,
        state: "sleeping",
      },
    },
  });
  expect(sleeping?.health).toBe("away");
  expect(sleeping?.isSleeping).toBe(true);
  expect(sleeping?.line).toContain("Asleep");

  const offline = satelliteOverviewOf({
    now,
    pairedSatellite: { client: "sat-1", name: "Life Satellite" },
    saved,
    statusByClient: {
      "sat-1": {
        clientId: "sat-1",
        collectors: { photos: true, screenWords: true },
        lastSeenAt: "2026-12-26T19:00:00.000Z",
        lastSyncedAt: null,
        missingPermissions: [],
        name: "MacBook Pro",
        paused: false,
        state: "awake",
      },
    },
  });
  expect(offline?.health).toBe("away");
  expect(offline?.isSleeping).toBe(true);
  expect(offline?.state).toBe("offline");
  expect(offline?.line).toContain("Last seen");

  const paused = satelliteOverviewOf({
    now,
    pairedSatellite: { client: "sat-1", name: "Life Satellite" },
    saved,
    statusByClient: {
      "sat-1": {
        clientId: "sat-1",
        collectors: { photos: true, screenWords: true },
        lastSeenAt: "2026-12-26T20:09:00.000Z",
        lastSyncedAt: null,
        missingPermissions: [],
        name: "MacBook Pro",
        paused: true,
        state: "awake",
      },
    },
  });
  expect(paused?.health).toBe("off");
  expect(paused?.line).toBe("Paused");
  expect(paused?.paused).toBe(true);

  // Requested pause stays visible as paused=true even before first heartbeat or while offline/asleep.
  const pausedBeforeHeartbeat = satelliteOverviewOf({
    desiredPaused: true,
    now,
    pairedSatellite: { client: "sat-1", name: "Life Satellite" },
    saved,
    statusByClient: {},
  });
  expect(pausedBeforeHeartbeat?.paused).toBe(true);
  expect(pausedBeforeHeartbeat?.state).toBe("never_seen");

  const pausedWhileOffline = satelliteOverviewOf({
    desiredPaused: true,
    now,
    pairedSatellite: { client: "sat-1", name: "Life Satellite" },
    saved,
    statusByClient: {
      "sat-1": {
        clientId: "sat-1",
        collectors: { photos: true, screenWords: true },
        lastSeenAt: "2026-12-26T19:00:00.000Z",
        lastSyncedAt: null,
        missingPermissions: [],
        name: "MacBook Pro",
        paused: false,
        state: "awake",
      },
    },
  });
  expect(pausedWhileOffline?.paused).toBe(true);
  expect(pausedWhileOffline?.state).toBe("offline");

  // Windows disables local Photos while keeping satellite Photos selectable; Mac offers both.
  const winPhotos = collectOnControlOf(
    { host: hostPlatformFor(true), settings: saved },
    "photos",
    "MacBook Pro"
  );
  expect(winPhotos.choices.map((c) => c.id)).toEqual(["satellite"]);
  expect(winPhotos.detail).toContain("only be read on a Mac");

  const macPhotos = collectOnControlOf(
    { host: hostPlatformFor(false), settings: saved },
    "photos",
    "MacBook Pro"
  );
  expect(macPhotos.choices.map((c) => c.id)).toEqual(["local", "satellite"]);
});

test("Remember the screen node reports missing Windows OCR language as broken and failed access probes as unknown", async () => {
  const prev = readSettings().screen;
  try {
    setSettings({ screen: { remembersWords: true } });
    const missingOcr = await read({ unreadLanguage: () => "French" }, true);
    const ocrNode = missingOcr.sources.find((n) => n.id === "screen-words");
    expect(ocrNode).toMatchObject({
      health: "broken",
      line: "No text reading",
      status: "Needs text reading for French.",
    });

    const unchecked = await read(
      {
        screenAccess: () => Promise.resolve(undefined),
        unreadLanguage: () => undefined,
      },
      true
    );
    const uncheckedNode = unchecked.sources.find(
      (n) => n.id === "screen-words"
    );
    expect(uncheckedNode).toMatchObject({
      health: "unknown",
      line: "Not checked",
    });
  } finally {
    setSettings({ screen: prev ?? null });
  }
});

test("phone overview keeps optional web address setup reachable beside pairing, respects skip and custom origins, and routes stopped remote access to address on Mac and Windows", async () => {
  const prevSkipped = readSettings().setupSkipped;
  const paired = {
    apps: [{ client: "c1", name: "Claude", usedAt: new Date() }],
    hasPhone: true,
  };
  const phoneOf = (overview: Overview) =>
    overview.life.find((node) => node.id === "phone-app");
  try {
    setSettings({ setupSkipped: null });
    for (const isWindows of [false, true]) {
      const host = hostPlatformFor(isWindows);
      expect(host.setupPage("address")).toBe(true);
      const press = overviewActions({
        onMutate: undefined,
        platform: host,
        run: () => Promise.resolve({ code: 0 }),
      });
      expect(
        await press(
          { kind: "page", page: "address" },
          new AbortController().signal
        )
      ).toEqual({ page: "address" });

      const noRemote = await read(
        {
          origin: () => ({ at: "http://127.0.0.1:46200" }),
          paired: () => paired,
        },
        isWindows
      );
      expect(noRemote.needsHim).toBeNull();
      const noRemotePhone = phoneOf(noRemote);
      expect(noRemotePhone).toMatchObject({
        action: { does: { kind: "page", page: "pair" } },
        health: "ok",
      });
      expect(noRemotePhone?.controls.map((c) => c.id)).toEqual([
        "web-address",
        "app:Claude",
      ]);
      expect(noRemotePhone?.controls[0]?.choices[0]?.does).toEqual({
        kind: "page",
        page: "address",
      });

      const ownNetwork = await read(
        {
          origin: () => ({ at: "https://own-tunnel.example" }),
          paired: () => paired,
        },
        isWindows
      );
      const ownNetworkPhone = phoneOf(ownNetwork);
      expect(ownNetworkPhone?.health).toBe("ok");
      expect(ownNetworkPhone?.facts).toContainEqual({
        label: "Remote access",
        value: "Unknown",
      });
      expect(ownNetworkPhone?.controls.map((c) => c.id)).toEqual([
        "app:Claude",
      ]);

      const stopped = await answered(
        createOverview(
          () => ({ address: "https://made-up.example", expires: ago(24) }),
          {
            ...well,
            origin: () => ({ at: "https://made-up.example" }),
            paired: () => paired,
          },
          { host, waitMs: 40 }
        )
      );
      expect(stopped.needsHim).toBe("phone-app");
      expect(phoneOf(stopped)).toMatchObject({
        action: {
          does: { kind: "page", page: "address" },
          words: "Open web address",
        },
        health: "broken",
        line: "Stopped",
      });
    }

    // Declined/skipped optional web address setup stays quiet while pairing remains available.
    setSettings({ setupSkipped: ["reach"] });
    const skipped = await read({
      origin: () => ({ at: "http://127.0.0.1:46200" }),
      paired: () => paired,
    });
    expect(phoneOf(skipped)?.controls.map((c) => c.id)).toEqual(["app:Claude"]);
    expect(phoneOf(skipped)?.action).toEqual({
      does: { kind: "page", page: "pair" },
      words: "Connect a phone",
    });

    // Mac-app Settings overview maps "address" to the "reach" Mac step, which opens the "address" page.
    expect(FIXED_MAC_STEPS.find((step) => step.id === "reach")?.page).toBe(
      "address"
    );
  } finally {
    setSettings({ setupSkipped: prevSkipped ?? null });
  }
});
