import { describe, expect, it, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { forgetCached } from "../../core/cached";
import { Engine } from "../../core/engine";
import { setSettings, settings } from "../../core/settings";
import { appHere, SOURCES } from "../../memory/units/sources";
import { providerOf } from "../../models/llm";
import type {
  Descriptor,
  Holding,
  HoldingNoun,
} from "../../sources/shared/contract";
import { NETWORKS, WAITING_FOR_WHATSAPP } from "../../sources/shared/networks";
import { isWhatsappFirstCopyInProgress } from "../../sources/whatsapp/whatsapp-copy";
import {
  isWhatsappStoreAbsent,
  linkedWhatsappSource,
  whatsappSource,
} from "../../sources/whatsapp/whatsapp-source";
import { expectWire } from "../../test-data/connector/wire-fixture";
import type { IntegrationTerms } from "../../wire/integration";
import { networkReachOf } from "../messaging/network-reach";
import type { HoldingSource } from "../night/backfill";
import * as macAccess from "../setup/mac-access";
import {
  googleMissingOf,
  integrationHealthOf,
  WHATSAPP_COPY_FAILED_WHY,
  WHATSAPP_STORE_ABSENT_WHY,
} from "./integration-health";
import type { IntegrationReads } from "./integrations";
import {
  aiFactsOf,
  backfillLineOf,
  holdsLineOf,
  howFarBackOf,
  integrationFactsOf,
  integrationOf,
  integrationsNow,
  isDoneOf,
  isHiddenInSetupOf,
  networkIntegrationsOf,
  offHoldingsOf,
  readNetworkIntegrationReads,
  requirementsOf,
  sourceIntegrationsOf,
  whatsappCopyLineOf,
} from "./integrations";

// The integration read's own rules, on made-up data: no network call, no read of this Mac.

/** Made-up reads: Telegram on, nothing read, nobody signed in to Google, nothing failing, no permission given. */
const reads = (over: Partial<IntegrationReads> = {}): IntegrationReads => ({
  accountsShortOfGrant: [],
  bridges: new Map(),
  failingStores: new Map(),
  firstCopyInProgress: new Map(),
  fullDiskAccess: "missing",
  google: [],
  isHomeserverMissing: undefined,
  life: { error: "lifelog not set up", ok: false as const },
  missing: new Map(),
  newest: new Map(),
  now: new Date("2026-11-28T09:00:00.000Z"),
  on: new Set(["telegram"]),
  storeAbsent: new Map(),
  t: Date.parse("2026-11-28T09:00:00.000Z"),
  turn: { ok: true, value: null },
  ...over,
});

const sourceOf = (name: string) => {
  const d = SOURCES.find((s) => s.name === name);
  if (!d) {
    throw new Error(`no source ${name}`);
  }
  return d;
};

test("every source but Told Life and Agents carries its terms, a bridged one's its network's, each with a privacy line", () => {
  const terms: IntegrationTerms[] = [];
  const needsNothing = new Set(["told-life", "agent"]);
  for (const d of SOURCES) {
    if (needsNothing.has(d.name)) {
      expect(d.integration).toBeUndefined();
      continue;
    }
    if (!d.integration) {
      throw new Error(`${d.name} has no integration`);
    }
    if (d.bridge) {
      expect(d.integration).toBe(d.bridge.integration);
    }
    terms.push(d.integration);
  }
  // Every network is one source's bridge.
  expect(SOURCES.filter((d) => d.bridge).map((d) => d.bridge)).toEqual(
    expect.arrayContaining([...NETWORKS])
  );
  for (const engine of Engine.options) {
    terms.push(providerOf(engine).integration);
  }
  for (const t of terms) {
    expect(t.privacy.length).toBeGreaterThan(0);
    expect(t.value.ask.length).toBeGreaterThan(0);
    expect(t.value.answer.length).toBeGreaterThan(0);
  }
});

test("each network is one messaging row, in NETWORKS order, with its network's terms", () => {
  const rows = networkIntegrationsOf(reads());
  const here = NETWORKS.filter((n) =>
    appHere(SOURCES.find((d) => d.name === n.name) as Descriptor)
  );
  expect(rows.map((r) => r.id)).toEqual(here.map((n) => `network:${n.name}`));
  expect(rows.map((r) => r.privacy)).toEqual(
    here.map((n) => n.integration.privacy)
  );
});

test("a missing Photos library and a first WhatsApp copy are distinct from a missing permission", () => {
  const photos = sourceOf("photos");
  const whatsapp = sourceOf("whatsapp");
  if (!appHere(photos) || whatsapp.store?.app === undefined) {
    return;
  }
  const r = reads({
    fullDiskAccess: "done",
    missing: new Map([
      ["photos", photos.missing?.()],
      ["whatsapp", whatsapp.missing?.()],
    ]),
    on: new Set(["photos", "whatsapp"]),
  });
  const health = (d: Descriptor) =>
    integrationHealthOf(integrationFactsOf(d, r));
  expect(health(photos).why).toContain("Pictures");
  expect(health(whatsapp)).toMatchObject({ state: "connecting", tone: "idle" });
  r.failingStores.set("whatsapp", {
    at: r.now.toISOString(),
    error: "Copy failed",
    kind: "run.error",
    step: "archive.whatsapp",
  });
  expect(health(whatsapp)).toMatchObject({
    state: "broken",
    why: WHATSAPP_COPY_FAILED_WHY,
  });
  expect(health(whatsapp).why).not.toContain("Copy failed");
  r.fullDiskAccess = "missing";
  for (const d of [photos, whatsapp]) {
    expect(health(d).why).toContain("Full Disk Access");
  }
});

test("a network's requirements: its app keys first, then signing in", () => {
  const telegram = sourceOf("telegram");
  expect(requirementsOf(telegram)).toEqual([
    { kind: "key", name: "telegram", opens: "https://my.telegram.org" },
    { kind: "sign_in", with: "network" },
  ]);
  // Reading WhatsApp needs only permission. Sending uses a separately linked bridge.
  expect(requirementsOf(sourceOf("whatsapp"))).toEqual([
    { check: "full_disk_access", kind: "permission" },
  ]);
  // A source with terms of its own keeps them.
  expect(requirementsOf(sourceOf("git"))).toEqual([]);
});

test("Telegram with no keys yet waits on him, with the key's words; signed in with its bridge down, broken with the bridge's", () => {
  const telegram = sourceOf("telegram");
  const bridge = (check: {
    needsKeys?: true;
    ok: boolean;
    signedIn?: boolean;
    text: string;
  }) =>
    reads({
      bridges: new Map([["telegram", check]]),
      newest: new Map([["telegram", { ok: true, value: { at: null } }]]),
    });
  const needingKeys = integrationFactsOf(
    telegram,
    bridge({
      needsKeys: true,
      ok: false,
      signedIn: false,
      text: "needs your app keys",
    })
  );
  expect(needingKeys.requirements).toEqual([
    {
      done: false,
      kind: "key",
      name: "telegram",
      opens: "https://my.telegram.org",
    },
    { done: false, kind: "sign_in", with: "network" },
  ]);
  expect(integrationHealthOf(needingKeys)).toMatchObject({
    state: "waiting_on_user",
    why: "Add your key from my.telegram.org.",
  });
  // Signed in, so nothing waits on him: what is down is the bridge, in the bridge check's words.
  const bridgeDown = integrationFactsOf(
    telegram,
    bridge({ ok: false, signedIn: true, text: "bridge not running" })
  );
  expect(integrationHealthOf(bridgeDown)).toMatchObject({
    state: "broken",
    why: "bridge not running",
  });
  const [key] = requirementsOf(telegram);
  expect(key && isDoneOf(key, "telegram", reads())).toBe(true);
});

describe("google setup", () => {
  it("explains send and write access before sign-in", async () => {
    const rows = await integrationsNow(new Date("2026-12-14T00:00:00.000Z"), {
      readEngineCheck: () =>
        Promise.resolve({
          credits: 0,
          host: "api.anthropic.com",
          installed: true,
          keys: [],
          online: true,
          signedIn: true,
        }),
      voiceStatus: () => Promise.resolve({ line: "Off" }),
    });
    const terms = rows.find((row) => row.id === "google")?.privacy;
    expect(terms).toContain("send Gmail");
    expect(terms).toContain("manage Calendar and Tasks");
    expect(terms).toContain("approve each send");
  });
});

test("Google's sign-in is done only once one of his accounts still works", () => {
  const signIn = { kind: "sign_in", with: "google" } as const;
  expect(isDoneOf(signIn, "google", reads())).toBe(false);
  expect(
    isDoneOf(
      signIn,
      "google",
      reads({
        google: [
          {
            address: "ana@example.test",
            scopes: [],
            valid: false,
          },
        ],
      })
    )
  ).toBe(false);
  expect(
    isDoneOf(
      signIn,
      "google",
      reads({
        google: [
          {
            address: "ana@example.test",
            scopes: [],
            valid: true,
          },
        ],
      })
    )
  ).toBe(true);
});

/** A made-up holding, as a source's own read gives it. */
const holding = (
  count: number,
  earliest: string,
  noun: HoldingNoun = "messages"
) => ({
  count,
  earliest,
  noun,
});

test("a source's holds line: its count in thousands, its noun, and the year its earliest came", () => {
  expect(holdsLineOf(holding(48_000, "2014-05-02T10:00:00.000Z"))).toBe(
    "48,000 messages since 2014"
  );
  // A count of one drops the noun's final s.
  expect(holdsLineOf(holding(1, "2024-01-02T00:00:00.000Z", "notes"))).toBe(
    "1 note since 2024"
  );
  expect(holdsLineOf(null)).toBeUndefined();
  expect(holdsLineOf(holding(0, "2020-01-01T00:00:00.000Z"))).toBeUndefined();
});

/** A backfill line's shape: its year and its hours. */
const READING = /^reading \d{4}, about \d+ hours? left$/;

test("a source's backfill line: the year it reads and its hours left, the estimate's before a week is done; nothing once done", () => {
  const from = "2026-11-01";
  const today = "2026-11-28";
  const line = (state: Parameters<typeof backfillLineOf>[0]["state"]) =>
    backfillLineOf({
      engine: "claude",
      from,
      holding: holding(12_000, "2019-03-04T00:00:00.000Z"),
      name: "whatsapp",
      on: true,
      paused: false,
      state,
      today,
    });
  // No week done yet: the estimate's hours, on the year the backfill is reading.
  expect(line({ weeks: {} })).toMatch(READING);
  // A week done: its mean per week, for the weeks left.
  expect(line({ weeks: { "2026-11-01": 7200 } })).toMatch(READING);
  // Every week done and the matters and summaries read: nothing.
  expect(
    line({
      phaseB: "done",
      weeks: { "2026-11-01": 60, "2026-11-08": 60, "2026-11-15": 60 },
    })
  ).toBeUndefined();
  // The backfill off, or nothing holding: no line.
  expect(
    backfillLineOf({
      engine: "claude",
      from: undefined,
      holding: holding(12_000, "2019-03-04T00:00:00.000Z"),
      name: "whatsapp",
      on: true,
      paused: false,
      state: { weeks: {} },
      today,
    })
  ).toBeUndefined();
  expect(
    backfillLineOf({
      engine: "claude",
      from,
      holding: null,
      name: "whatsapp",
      on: true,
      paused: false,
      state: { weeks: {} },
      today,
    })
  ).toBeUndefined();
});

describe("backfillLineOf skipped weeks", (): void => {
  const skippedAttempts = 3;
  const weekSeconds = 60;
  const messageCount = 12_000;

  it("backfill line clears once all remaining weeks finish and stuck weeks are skipped", (): void => {
    expect(
      backfillLineOf({
        engine: "claude",
        from: "2026-11-01",
        holding: holding(messageCount, "2019-03-04T00:00:00.000Z"),
        name: "whatsapp",
        on: true,
        paused: false,
        state: {
          failed: {
            "2026-11-15": {
              attempts: skippedAttempts,
              error: "stuck",
              skippedAt: "2026-11-28T06:00:00.000Z",
            },
          },
          phaseB: "done",
          weeks: { "2026-11-01": weekSeconds, "2026-11-08": weekSeconds },
        },
        today: "2026-11-28",
      })
    ).toBeUndefined();
  });
});

test("a paused import's line wins over the backfill's, and stands with the backfill off", () => {
  const paused = backfillLineOf({
    engine: "claude",
    from: "2026-11-01",
    holding: holding(12_000, "2019-03-04T00:00:00.000Z"),
    name: "whatsapp",
    on: true,
    paused: true,
    state: { weeks: {} },
    today: "2026-11-28",
  });
  expect(paused).toBe(
    "Import paused: Life is learning this format. It resumes by itself after an update"
  );
  expect(
    backfillLineOf({
      engine: "claude",
      from: undefined,
      holding: null,
      name: "whatsapp",
      on: false,
      paused: true,
      state: undefined,
      today: "2026-11-28",
    })
  ).toBe(paused);
});

test("how far back: three ranges, priced on what the ready sources hold, the earliest as Everything, and the pick", () => {
  const sources: HoldingSource[] = [
    { holding: holding(48_000, "2014-05-02T00:00:00.000Z"), name: "whatsapp" },
    {
      holding: holding(300, "2019-03-04T00:00:00.000Z", "photos"),
      name: "photos",
    },
    { holding: null, name: "git" },
  ];
  const howFarBack = howFarBackOf({
    engine: "claude",
    picked: "2025-11-28",
    sources,
    today: "2026-11-28",
  });
  expect(howFarBack.choices.map((c) => [c.label, c.from])).toEqual([
    ["The last 3 months", "2026-08-29"],
    ["The last year", "2025-11-28"],
    ["Everything", "2014-05-02"],
  ]);
  for (const choice of howFarBack.choices) {
    expect(choice.hours).toBeGreaterThan(0);
    expect(choice.tokens).toBeGreaterThan(0);
    // A subscription engine: no dollars.
    expect(choice.usd).toBeUndefined();
  }
  expect(howFarBack.picked).toBe("2025-11-28");
  // The server marks Life's recommended range (`pick: true`) on "The last year".
  expect(howFarBack.choices.map((c) => c.pick ?? false)).toEqual([
    false,
    true,
    false,
  ]);
  // Nothing picked: no picked field.
  expect(
    howFarBackOf({
      engine: "claude",
      picked: undefined,
      sources,
      today: "2026-11-28",
    }).picked
  ).toBeUndefined();
});

test("the Pendant before the phone's first heartbeat is not red: the voice server answers, it just has none yet", () => {
  const facts = integrationFactsOf(
    sourceOf("voice"),
    reads({
      life: {
        ok: true,
        value: { pendant: null } as unknown as Extract<
          IntegrationReads["life"],
          { ok: true }
        >["value"],
      },
      on: new Set(["voice"]),
    })
  );
  expect(integrationHealthOf(facts).tone).not.toBe("bad");
});

test("the AI on OpenRouter alone is working: allmodels' key is an optional fallback, listed but never waited on", () => {
  const facts = aiFactsOf(
    {
      credits: 5,
      host: "openrouter.ai",
      installed: true,
      keys: [
        {
          name: "OPENROUTER_API_KEY",
          opens: "https://openrouter.ai",
          set: true,
        },
        {
          name: "ALLMODELS_API_KEY",
          opens: "https://allmodels.io",
          optional: true,
          set: false,
        },
      ],
      online: true,
      signedIn: true,
    },
    providerOf("openrouter").integration
  );
  expect(facts.requirements).toContainEqual(
    expect.objectContaining({
      done: false,
      name: "ALLMODELS_API_KEY",
      optional: true,
    })
  );
  expect(integrationHealthOf(facts).state).toBe("working");
});

test("retired sources (git, github) are marked retired so new installs never see them in setup", () => {
  expect(sourceOf("git").retired).toBe(true);
  expect(sourceOf("github").retired).toBe(true);
  expect(sourceOf("imessage").retired).toBeUndefined();
});

const tick = () =>
  new Promise((r) => {
    setTimeout(r, 10);
  });

/** Ticks until `isDone` holds, each tick letting the cached reads scheduled off the request land. */
const settle = async (isDone: () => boolean) => {
  for (let i = 0; i < 200 && !isDone(); i += 1) {
    await tick();
  }
};

const integrationsWith = (
  readMemoryHoldings: () => Map<string, Holding> | null
) =>
  integrationsNow(new Date("2026-11-28T12:00:00Z"), {
    readEngineCheck: () =>
      Promise.resolve({
        credits: 0,
        host: "api.anthropic.com",
        installed: true,
        keys: [],
        online: true,
        signedIn: true,
      }),
    readMemoryHoldings,
    voiceStatus: () => Promise.resolve({ line: "Off" }),
  });

test("a source he read and then turned off stays listed with what Life holds, from memory, never its app", async () => {
  // An earlier test's integrationsNow may still have memory's read scheduled: let it land, then forget it.
  await tick();
  forgetCached("holding:memory");
  // Apple Health is off in the made-up settings and keeps no archive: its holdings are memory's.
  const memory = () =>
    new Map([
      [
        "apple-health",
        { count: 1200, earliest: "2019-03-02", noun: "items" as const },
      ],
    ]);
  try {
    let list = await integrationsWith(memory);
    const row = () => list.find((i) => i.id === "source:apple-health");
    for (let i = 0; i < 200 && row()?.holds === undefined; i += 1) {
      await tick();
      list = await integrationsWith(memory);
    }
    expect(row()).toMatchObject({
      holds: "1,200 items since 2019",
      source: "apple-health",
      state: "off",
    });
    // Never connected, nothing held: no line, so the phone leaves it out.
    expect(list.find((i) => i.id === "source:photos")?.holds).toBeUndefined();
  } finally {
    forgetCached("holding:memory");
  }
});

test("a failed memory read is tried again in 10 s, never an empty hour", async () => {
  await tick();
  forgetCached("holding:memory");
  let nowMs = 1_000_000;
  const perfSpy = spyOn(performance, "now").mockImplementation(() => nowMs);
  let attempts = 0;
  const memory = () => {
    attempts += 1;
    if (attempts === 1) {
      throw new Error("index busy");
    }
    return new Map([
      [
        "apple-health",
        { count: 3, earliest: "2020-01-01", noun: "items" as const },
      ],
    ]);
  };
  try {
    offHoldingsOf(new Set(), memory);
    await settle(() => attempts > 0);
    await tick();
    expect(offHoldingsOf(new Set(), memory).has("apple-health")).toBe(false);
    nowMs += 10_001;
    offHoldingsOf(new Set(), memory);
    await settle(() => attempts > 1);
    await tick();
    expect(offHoldingsOf(new Set(), memory).get("apple-health")?.count).toBe(3);
  } finally {
    perfSpy.mockRestore();
    forgetCached("holding:memory");
  }
});

test("a retired source shows while it still holds his data, never in setup; with nothing held it is gone", () => {
  const listed = sourceIntegrationsOf(reads({ on: new Set() }), (d) =>
    d.name === "git" ? { holds: "40 items since 2021" } : {}
  );
  expect(listed.find((i) => i.icon === "git")).toMatchObject({
    holds: "40 items since 2021",
    isHiddenInSetup: true,
    state: "off",
  });
  expect(listed.find((i) => i.icon === "github")).toBeUndefined();
});

test("setup leaves out Gmail, Apple Health and an export not imported; the server says so, never a client's list", () => {
  const hidden = (name: string, on: string[] = []) =>
    isHiddenInSetupOf(sourceOf(name), reads({ on: new Set(on) }));
  expect(hidden("gmail")).toBe(true);
  expect(hidden("apple-health")).toBe(true);
  expect(hidden("claude")).toBe(true);
  expect(hidden("claude", ["claude"])).toBe(false);
  expect(hidden("notes")).toBe(false);
});

test("fresh-source-omits-everything-range: howFarBackOf omits Everything when no source has an earliest date yet", () => {
  const howFarBack = howFarBackOf({
    engine: "openrouter",
    picked: undefined,
    sources: [{ holding: null, name: "gmail" }],
    today: "2026-12-06",
  });
  expect(howFarBack.choices.map((c) => c.label)).toEqual([
    "The last 3 months",
    "The last year",
  ]);
  expect(howFarBack.choices.some((c) => c.from === "2026-12-06")).toBe(false);
});

test("openrouter-zero-vs-unknown-credits: unset key or online null/zero credits are not done, while offline with key set stays done", () => {
  const openrouterKey = (set: boolean) => [
    {
      name: "OPENROUTER_API_KEY",
      opens: "https://openrouter.ai",
      set,
    },
  ];
  const check = (o: {
    credits: number | null;
    keySet: boolean;
    online: boolean;
  }) =>
    aiFactsOf(
      {
        credits: o.credits,
        host: "openrouter.ai",
        installed: true,
        keys: openrouterKey(o.keySet),
        online: o.online,
        signedIn: true,
      },
      providerOf("openrouter").integration
    ).requirements.find((r) => r.kind === "credits")?.done;

  expect(check({ credits: null, keySet: false, online: true })).toBe(false);
  expect(check({ credits: 0, keySet: true, online: true })).toBe(false);
  expect(check({ credits: null, keySet: true, online: true })).toBe(false);
  expect(check({ credits: null, keySet: true, online: false })).toBe(true);
  expect(check({ credits: 10, keySet: true, online: true })).toBe(true);
});

test("whatsapp-never-linked-not-broken: a readByItsApp network with an unlinked bridge is not reported broken (#1949)", async () => {
  const { readBridgeCheck } = await import("../messaging/bridge-check");
  const { matrixService } = await import("../../sources/matrix/matrix-service");
  const wa = NETWORKS.find((n) => n.name === "whatsapp");
  if (!wa) {
    throw new Error("missing whatsapp network");
  }
  const addedSpy = spyOn(matrixService, "isBridgeAdded").mockReturnValue(true);
  const linkedSpy = spyOn(matrixService, "isBridgeLinked").mockReturnValue(
    false
  );
  const loginsSpy = spyOn(matrixService, "readLogins").mockResolvedValue([]);
  try {
    addedSpy.mockReturnValue(false);
    expect(await readBridgeCheck(wa)).toBeUndefined();
    addedSpy.mockReturnValue(true);
    const optional = await readBridgeCheck(wa);
    expect(optional).toMatchObject({
      ok: true,
      signedIn: false,
      canReconnectFromPhone: true,
    });
    if (!optional) {
      throw new Error("missing optional sending check");
    }
    const firstLink = networkIntegrationsOf(
      reads({
        bridges: new Map([["whatsapp", optional]]),
        fullDiskAccess: "done",
        newest: new Map([["whatsapp", { ok: true, value: { at: null } }]]),
        on: new Set(["whatsapp"]),
      })
    ).find((i) => i.id === "network:whatsapp");
    expect(firstLink).toMatchObject({
      bridgeLinked: false,
      canReconnectFromPhone: true,
      state: "connecting",
    });
    expect(firstLink?.needsSignIn).toBeUndefined();
    // Once a login exists, a sign-out offers phone recovery.
    loginsSpy.mockResolvedValue([
      { state: { message: "logged out", state_event: "LOGGED_OUT" } },
    ]);
    expect(await readBridgeCheck(wa)).toMatchObject({
      canReconnectFromPhone: true,
      isAdded: true,
      needsSignIn: true,
      ok: false,
    });
    const waIntegration = networkIntegrationsOf(
      reads({
        bridges: new Map([
          [
            "whatsapp",
            {
              canReconnectFromPhone: true,
              isAdded: true,
              needsSignIn: true,
              ok: false,
              signedIn: false,
              text: "whatsapp bridge LOGGED_OUT: logged out",
            },
          ],
        ]),
      })
    ).find((i) => i.id === "network:whatsapp");
    expect(waIntegration?.canReconnectFromPhone).toBe(true);
    expect(waIntegration?.needsSignIn).toBe(true);

    const line = NETWORKS.find((n) => n.name === "line");
    if (!line) {
      throw new Error("missing line network");
    }
    loginsSpy.mockRejectedValue(new Error("offline"));
    const offline = await readBridgeCheck(line);
    expect(offline?.signedIn).toBeUndefined();
    expect(offline?.canReconnectFromPhone).toBeUndefined();
  } finally {
    addedSpy.mockRestore();
    linkedSpy.mockRestore();
    loginsSpy.mockRestore();
  }
});

test("mac-status-integrations-decodes: `/status/integrations` rows as Life.app decodes them (its LifeAppWireTests read this fixture)", () => {
  const terms = providerOf("openrouter").integration;
  const ai = integrationOf({
    facts: aiFactsOf(
      {
        credits: 5,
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
    ),
    group: "ai",
    howFarBack: howFarBackOf({
      engine: "openrouter",
      picked: "2025-11-28",
      sources: [
        {
          holding: holding(48_000, "2014-05-02T00:00:00.000Z"),
          name: "whatsapp",
        },
      ],
      today: "2026-11-28",
    }),
    icon: "openrouter",
    id: "ai",
    name: "OpenRouter",
    terms,
  });
  const source = (name: string) =>
    sourceIntegrationsOf(reads()).filter((i) => i.icon === name);
  const telegram = networkIntegrationsOf(
    reads({
      bridges: new Map([
        [
          "telegram",
          {
            needsKeys: true,
            needsSignIn: true,
            ok: false,
            signedIn: false,
            text: "needs your app keys",
          },
        ],
      ]),
      isHomeserverMissing: true,
    }),
    () => ({
      backfill: "reading 2019, about 3 hours left",
      holds: "48,000 messages since 2014",
    })
  ).filter((i) => i.id === "network:telegram");
  expectWire("read_integrations", [
    ai,
    ...source("notes"),
    ...source("gmail"),
    ...telegram,
    // Every group of the union, so the app's strict `Integration.Group` decodes each one.
    ...source("voice"),
    ...source("apple-health"),
  ]);
});

describe("a first messaging sign-in", () => {
  it("is marked on each messaging integration while the homeserver isn't installed, so the Mac says it downloads it", () => {
    const missingOf = (isHomeserverMissing: true | undefined): unknown[] =>
      networkIntegrationsOf(reads({ isHomeserverMissing }))
        .filter((i) => i.id === "network:telegram")
        .map((i) => i.isHomeserverMissing);
    expect([missingOf(true), missingOf(undefined)]).toStrictEqual([
      [true],
      [undefined],
    ]);
  });
});

describe("google-revoked-second-account", () => {
  it("google-revoked-second-account: surfaces a revoked second Google account even while another stays valid", () => {
    const accounts = [
      { address: "ana@example.test", valid: true },
      { address: "work@example.test", valid: false },
    ];
    expect([
      googleMissingOf(accounts, []),
      googleMissingOf(accounts, ["ana@example.test"]),
      googleMissingOf([{ address: "ana@example.test", valid: true }], []),
    ]).toStrictEqual([
      "Sign in with Google again for work@example.test.",
      "Sign in with Google again for work@example.test, ana@example.test and tick every box.",
      undefined,
    ]);
  });
});

test("each messaging network reads the source of its own name: Your data hides it by that name", () => {
  for (const n of NETWORKS) {
    const bridged = SOURCES.filter((d) => d.bridge === n);
    expect(bridged.map((d) => d.name)).toEqual([n.name]);
  }
});

describe("WhatsApp Desktop recovery and progress", () => {
  it("gates the Mac storeAbsent probe on enabled and Full Disk Access, with no Mac probes on the Windows linked source", () => {
    expect(linkedWhatsappSource.storeAbsent).toBeUndefined();
    expect(linkedWhatsappSource.isFirstCopyInProgress).toBeUndefined();
    expect(whatsappSource.storeAbsent).toBeDefined();
    expect(whatsappSource.isFirstCopyInProgress).toBeDefined();

    const dir = mkdtempSync(join(tmpdir(), "wa-store-probe-"));
    try {
      expect(
        isWhatsappStoreAbsent(dir, { enabled: false, fullDiskAccess: true })
      ).toBe(false);
      expect(
        isWhatsappStoreAbsent(dir, { enabled: true, fullDiskAccess: false })
      ).toBe(false);
      expect(
        isWhatsappStoreAbsent(dir, { enabled: true, fullDiskAccess: true })
      ).toBe(true);
      writeFileSync(join(dir, "ChatStorage.sqlite"), "");
      expect(
        isWhatsappStoreAbsent(dir, { enabled: true, fullDiskAccess: true })
      ).toBe(false);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it("readNetworkIntegrationReads never probes WhatsApp storeAbsent or checkpoint when disabled or missing Full Disk Access", async () => {
    const wa = sourceOf("whatsapp");
    if (!appHere(wa) || wa.storeAbsent === undefined) {
      return;
    }
    const prevSources = settings().sources;
    const absentSpy = spyOn(wa, "storeAbsent").mockReturnValue(true);
    const copySpy = spyOn(wa, "isFirstCopyInProgress").mockReturnValue(true);
    const fdaSpy = spyOn(macAccess, "readFullDiskAccess");
    try {
      // Disabled: no probe even with FDA done.
      setSettings({ sources: prevSources.filter((s) => s !== "whatsapp") });
      fdaSpy.mockReturnValue("done");
      forgetCached("integration mac");
      const disabled = await readNetworkIntegrationReads(
        new Date("2026-12-21T10:00:00.000Z")
      );
      expect(absentSpy).not.toHaveBeenCalled();
      expect(copySpy).not.toHaveBeenCalled();
      expect(disabled.storeAbsent.get("whatsapp")).toBe(false);
      expect(disabled.firstCopyInProgress.get("whatsapp")).toBe(false);

      // Enabled, missing FDA: no probe.
      setSettings({
        sources: [...new Set([...prevSources, "whatsapp" as const])],
      });
      fdaSpy.mockReturnValue("missing");
      forgetCached("integration mac");
      const noFda = await readNetworkIntegrationReads(
        new Date("2026-12-21T10:00:00.000Z")
      );
      expect(absentSpy).not.toHaveBeenCalled();
      expect(copySpy).not.toHaveBeenCalled();
      expect(noFda.storeAbsent.get("whatsapp")).toBe(false);

      // Enabled + FDA done: probes run.
      fdaSpy.mockReturnValue("done");
      forgetCached("integration mac");
      const ready = await readNetworkIntegrationReads(
        new Date("2026-12-21T10:00:00.000Z")
      );
      expect(absentSpy).toHaveBeenCalledTimes(1);
      expect(copySpy).toHaveBeenCalledTimes(1);
      expect(ready.storeAbsent.get("whatsapp")).toBe(true);
      expect(ready.firstCopyInProgress.get("whatsapp")).toBe(true);
    } finally {
      setSettings({ sources: prevSources });
      absentSpy.mockRestore();
      copySpy.mockRestore();
      fdaSpy.mockRestore();
      forgetCached("integration mac");
    }
  });

  it("reads first-copy state from fresh without completedAt and formats saved archived records without guessing a total", () => {
    const dir = mkdtempSync(join(tmpdir(), "wa-first-copy-"));
    const checkpoint = join(dir, "archive-whatsapp.json");
    try {
      expect(isWhatsappFirstCopyInProgress(dir, checkpoint)).toBe(false);
      writeFileSync(checkpoint, JSON.stringify({ fresh: 2000 }));
      expect(isWhatsappFirstCopyInProgress(dir, checkpoint)).toBe(true);
      writeFileSync(
        checkpoint,
        JSON.stringify({ completedAt: 1_700_000_000_000, fresh: 4000 })
      );
      expect(isWhatsappFirstCopyInProgress(dir, checkpoint)).toBe(false);
      writeFileSync(
        checkpoint,
        JSON.stringify({
          completedAt: 1_700_000_000_000,
          fresh: 4000,
          lap: { afterPk: 100, endPk: 4000 },
        })
      );
      expect(isWhatsappFirstCopyInProgress(dir, checkpoint)).toBe(false);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }

    expect(
      whatsappCopyLineOf(holding(4000, "2019-03-04T00:00:00.000Z"), {
        awaitingArchive: false,
        firstCopyInProgress: true,
      })
    ).toBe("Copying WhatsApp chats (4,000 archived records saved)");
    expect(
      whatsappCopyLineOf(holding(1, "2026-01-01T00:00:00.000Z"), {
        awaitingArchive: false,
        firstCopyInProgress: true,
      })
    ).toBe("Copying WhatsApp chats (1 archived record saved)");
    expect(
      whatsappCopyLineOf(null, {
        awaitingArchive: false,
        firstCopyInProgress: true,
      })
    ).toBe("Copying WhatsApp chats…");
    expect(
      whatsappCopyLineOf(null, {
        awaitingArchive: true,
        firstCopyInProgress: false,
      })
    ).toBe("Waiting for first copy of WhatsApp chats…");
    expect(
      whatsappCopyLineOf(holding(4000, "2019-03-04T00:00:00.000Z"), {
        awaitingArchive: false,
        firstCopyInProgress: false,
      })
    ).toBeUndefined();
  });

  it("keeps a failed WhatsApp archive read private and waits for Desktop even when sending needs sign-in", () => {
    const r = reads({
      fullDiskAccess: "done",
      newest: new Map([
        ["whatsapp", { ok: false, error: "SQLITE_BUSY /private/chat.sqlite" }],
      ]),
      on: new Set(["whatsapp"]),
    });
    const facts = () => integrationFactsOf(whatsappSource, r);
    expect(integrationHealthOf(facts())).toMatchObject({
      state: "broken",
      why: WHATSAPP_COPY_FAILED_WHY,
    });
    expect(networkReachOf(facts())).toStrictEqual({
      state: "down",
      why: WHATSAPP_COPY_FAILED_WHY,
    });
    expect(
      integrationHealthOf(integrationFactsOf(linkedWhatsappSource, r)).why
    ).not.toBe(WHATSAPP_COPY_FAILED_WHY);
    r.missing.set("whatsapp", WAITING_FOR_WHATSAPP);
    r.bridges.set("whatsapp", {
      canReconnectFromPhone: true,
      isAdded: true,
      needsSignIn: true,
      ok: false,
      signedIn: false,
      text: "logged out",
    });
    expect(integrationHealthOf(facts())).toMatchObject({
      state: "connecting",
      why: WAITING_FOR_WHATSAPP,
    });
    expect(networkReachOf(facts())).toStrictEqual({ state: "connecting" });
    r.failingStores.set("whatsapp", {
      at: r.now.toISOString(),
      error: "SQLITE_BUSY",
      kind: "run.error",
      step: "archive.whatsapp",
    });
    expect(networkReachOf(facts())).toStrictEqual({
      state: "down",
      why: WHATSAPP_COPY_FAILED_WHY,
    });
  });

  it("projects absent Desktop file, first-copy progress, failed copy, read-only and healthy states into network:whatsapp", () => {
    const waRow = (
      over: Partial<IntegrationReads>,
      linesFor?: (d: Descriptor) => { backfill?: string; holds?: string }
    ) =>
      networkIntegrationsOf(
        reads({
          fullDiskAccess: "done",
          newest: new Map([
            [
              "whatsapp",
              { ok: true, value: { at: "2026-11-28T08:55:00.000Z" } },
            ],
          ]),
          on: new Set(["whatsapp"]),
          ...over,
        }),
        linesFor
      ).find((i) => i.id === "network:whatsapp");

    // Absent Desktop file with existing history -> broken, storeAbsent: true, Desktop recovery why, no copying line.
    const absent = waRow({
      storeAbsent: new Map([["whatsapp", true]]),
    });
    expect(absent).toMatchObject({
      state: "broken",
      storeAbsent: true,
      why: WHATSAPP_STORE_ABSENT_WHY,
    });
    expect(absent?.backfill).toBeUndefined();

    // First copy in progress -> connecting with copying backfill line.
    const copying = waRow(
      { firstCopyInProgress: new Map([["whatsapp", true]]) },
      () => ({
        backfill: whatsappCopyLineOf(
          holding(4000, "2019-03-04T00:00:00.000Z"),
          { awaitingArchive: false, firstCopyInProgress: true }
        ),
        holds: "4,000 messages since 2019",
      })
    );
    expect(copying).toMatchObject({
      backfill: "Copying WhatsApp chats (4,000 archived records saved)",
      holds: "4,000 messages since 2019",
      state: "connecting",
    });
    expect(copying?.why).toBeUndefined();

    // Waiting before archive file exists -> connecting with waiting backfill and why.
    const waiting = waRow({
      bridges: new Map([
        [
          "whatsapp",
          {
            canReconnectFromPhone: true,
            isAdded: true,
            needsSignIn: true,
            ok: false,
            signedIn: false,
            text: "logged out",
          },
        ],
      ]),
      missing: new Map([["whatsapp", WAITING_FOR_WHATSAPP]]),
    });
    expect(waiting?.needsSignIn).toBeUndefined();
    expect(waiting).toMatchObject({
      backfill: "Waiting for first copy of WhatsApp chats…",
      state: "connecting",
      why: WAITING_FOR_WHATSAPP,
    });

    // Healthy -> working with holdings and no why or backfill.
    const healthy = waRow({}, () => ({ holds: "48,000 messages since 2014" }));
    expect(healthy).toMatchObject({
      holds: "48,000 messages since 2014",
      state: "working",
    });
    expect(healthy?.why).toBeUndefined();
    expect(healthy?.backfill).toBeUndefined();
  });
});
