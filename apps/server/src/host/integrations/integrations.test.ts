import { describe, expect, it, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { forgetCached } from "../../core/cached";
import { BUILTIN_ENGINES } from "../../core/engine";
import { FLASH_MODEL } from "../../core/model-selection";
import { SECRETS, writeSignInKey } from "../../core/secret";
import { readSettings, setSettings } from "../../core/settings";
import { readsOf } from "../../memory/runs/run";
import { registeredSourcesOf } from "../../memory/units/source-registry";
import { appHere, registerSource, SOURCES } from "../../memory/units/sources";
import * as llm from "../../models/llm";
import { askOnce, providerOf, readEngineCheck } from "../../models/llm";
import {
  registerPaymentsBackend,
  unregisterPaymentsBackend,
} from "../../payments/backend";
import { writeCopierCheckpoint } from "../../sources/archive/archive-checkpoints";
import { hasCopiedGmail } from "../../sources/mail/gmail-copy";
import { hasCopiedNotes } from "../../sources/notes/notes-copy";
import { hasCopiedPhone } from "../../sources/phone/phone-copy";
import type {
  Descriptor,
  Holding,
  HoldingNoun,
} from "../../sources/shared/contract";
import { NETWORKS } from "../../sources/shared/networks";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { PAYMENTS_FIXTURE } from "../../test-data/payments-fixture";
import { VOICE_SERVER_NOT_READY } from "../../voice-server/voice-server-call";
import type { IntegrationTerms } from "../../wire/integration";
import SETTINGS_LINKS from "../../wire/settings/settings-links.json" with { type: "json" };
import type { BridgeCheck } from "../bridges/bridge-check";
import { networkReachOf } from "../messaging/network-reach";
import { hostPlatformFor } from "../platform/host-platform";
import { macStepsOf, readMacStepStatuses } from "../setup/mac-steps";
import type { HoldingSource } from "./backfill-estimate";
import type { IntegrationFacts } from "./integration-health";
import { googleProblemOf, integrationHealthOf } from "./integration-health";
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
  pendantChoiceOf,
  networkIntegrationsOf,
  offHoldingsOf,
  pickedAloneOf,
  readAgentIntegrations,
  readEngineCheckFor,
  readNetworkIntegrationReads,
  requirementsOf,
  sourceIntegrationsOf,
  uncopiedSourcesOf,
} from "./integrations";
import type { NetworkSetup } from "./network-setup";

// The integration read's own rules, on made-up data: no network call, no read of this Mac.

/** Made-up reads: Telegram on, nothing read, nobody signed in to Google, nothing failing, no permission given. */
const reads = (over: Partial<IntegrationReads> = {}): IntegrationReads => ({
  accountsShortOfGrant: [],
  bridges: new Map(),
  failingStores: new Map(),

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
  const excluded = SOURCES.filter((d) => needsNothing.has(d.name));
  expect(excluded.map((d) => d.integration)).toEqual(
    excluded.map(() => undefined)
  );
  const included = SOURCES.filter((d) => !needsNothing.has(d.name));
  for (const d of included) {
    if (!d.integration) {
      throw new Error(`${d.name} has no integration`);
    }
    terms.push(d.integration);
  }
  const bridgedSources = included.filter((d) => d.bridge !== undefined);
  expect(bridgedSources.map((d) => d.integration)).toEqual(
    bridgedSources.map((d) => d.bridge?.integration)
  );
  // Every network is one source's bridge on a Mac.
  const macBridges = registeredSourcesOf(false)
    .filter((d) => d.bridge)
    .map((d) => d.bridge);
  for (const network of NETWORKS) {
    expect(macBridges).toContain(network);
  }
  for (const engine of BUILTIN_ENGINES) {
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
  const here = NETWORKS.filter((n) => appHere(sourceOf(n.name)));
  expect(rows.map((r) => r.id)).toEqual(here.map((n) => `network:${n.name}`));
  expect(rows.map((r) => r.privacy)).toEqual(
    here.map((n) => sourceOf(n.name).integration?.privacy ?? "")
  );
});

test("a missing Photos library is distinct from a missing permission", () => {
  const photos = sourceOf("photos");
  if (!appHere(photos)) {
    return;
  }
  const r = reads({
    fullDiskAccess: "done",
    missing: new Map([["photos", photos.missing?.()]]),
    on: new Set(["photos"]),
  });
  const health = (d: Descriptor) =>
    integrationHealthOf(integrationFactsOf(d, r));
  expect(health(photos).why).toContain("Pictures");
  r.fullDiskAccess = "missing";
  expect(health(photos).why).toContain("Full Disk Access");
});

test("a network's requirements: its app keys first, then signing in", () => {
  const telegram = sourceOf("telegram");
  expect(requirementsOf(telegram)).toEqual([
    { kind: "key", name: "telegram", opens: "https://my.telegram.org" },
    { kind: "sign_in", with: "network" },
  ]);
  expect(requirementsOf(sourceOf("whatsapp"))).toEqual([
    { kind: "sign_in", with: "network" },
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
        value: { pendant: null },
      },
      on: new Set(["voice"]),
    })
  );
  expect(integrationHealthOf(facts).tone).not.toBe("bad");
});

test("OpenRouter works with its own key even when a separate optional key is missing", () => {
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
          name: "OPTIONAL_API_KEY",
          opens: "https://example.invalid",
          optional: true,
          set: false,
        },
      ],
      online: true,
      signedIn: true,
    },
    providerOf("openrouter").integration
  );
  expect(
    facts.requirements.some(
      (r) =>
        r.kind === "key" &&
        !r.done &&
        r.name === "OPTIONAL_API_KEY" &&
        r.optional === true
    )
  ).toBe(true);
  expect(integrationHealthOf(facts).state).toBe("working");
});

test("portraits on Claude beside another engine: the AI's row says what goes there and what Claude still needs, and keeps its own state", async () => {
  const before = readSettings();
  let isClaudeReady = false;
  const aiRow = async () => {
    const rows = await integrationsNow(new Date("2026-12-14T00:00:00.000Z"), {
      readEngineCheck: (engine) =>
        Promise.resolve({
          credits: 5,
          host: "example.com",
          installed: engine !== "claude" || isClaudeReady,
          keys: [],
          online: true,
          signedIn: engine !== "claude" || isClaudeReady,
        }),
      voiceStatus: () => Promise.resolve({ line: "Off" }),
    });
    return rows.find((row) => row.group === "ai");
  };
  try {
    setSettings({ engine: "openrouter", portraitEngine: null });
    const alone = await aiRow();
    expect(alone?.privacy).not.toContain("portraits");

    setSettings({ portraitEngine: "claude" });
    const both = await aiRow();
    expect(both?.state).toBe(alone?.state);
    expect(both?.privacy).toContain("portraits");
    expect(both?.privacy).toContain(providerOf("claude").label);
    const added = both?.requirements.slice(alone?.requirements.length) ?? [];
    expect(added.length).toBeGreaterThan(0);
    expect(added.every((r) => !r.done)).toBe(true);

    isClaudeReady = true;
    expect((await aiRow())?.requirements).toEqual(alone?.requirements ?? []);
  } finally {
    setSettings({
      engine: before.engine ?? null,
      portraitEngine: before.portraitEngine ?? null,
    });
  }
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

test("Google not answering gives Gmail no sign-in advice, an empty account list does", () => {
  const gmail = (googleUnread?: true) =>
    integrationHealthOf(
      integrationFactsOf(
        sourceOf("gmail"),
        reads({ googleUnread, on: new Set(["gmail"]) })
      )
    );
  expect(gmail(true)).toMatchObject({
    isUnread: true,
    state: "connecting",
    word: "not checked",
  });
  expect(gmail()).toMatchObject({
    state: "waiting_on_user",
    why: "Sign in with Google.",
  });
});

test("an unread login or installation check never asks for another sign-in or install", () => {
  for (const engine of ["claude", "codex"] as const) {
    const terms = providerOf(engine).integration;
    for (const installed of [true, false]) {
      const check = {
        credits: null,
        host: "example.test",
        installed,
        keys: [],
        online: true,
        signedIn: false,
      };
      const failed = integrationOf({
        facts: aiFactsOf({ ...check, isUnread: true }, terms),
        group: "ai",
        icon: engine,
        id: "ai",
        name: engine,
        terms,
      });
      expect(failed).toMatchObject({ isUnread: true, state: "connecting" });
      expect(failed.why).toContain(
        engine === "claude" ? "Claude sign-in" : "ChatGPT sign-in"
      );
      const confirmed = integrationHealthOf(aiFactsOf(check, terms));
      expect(confirmed.state).toBe("waiting_on_user");
      expect(confirmed.why).toContain(installed ? "Sign in" : "Install");
    }
  }
});

test("openrouter-zero-vs-unknown-credits: unset key or online null/zero credits are not done, while offline with key set stays done", () => {
  const openrouterKey = (set: boolean) => [
    {
      name: "OPENROUTER_API_KEY",
      opens: "https://openrouter.ai",
      set,
    },
  ];
  const creditsOf = (o: {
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
    ).requirements.find((r) => r.kind === "credits");
  const check = (o: Parameters<typeof creditsOf>[0]) => creditsOf(o)?.done;
  const isUnread = (o: Parameters<typeof creditsOf>[0]) =>
    creditsOf(o)?.isUnread === true;

  expect(check({ credits: null, keySet: false, online: true })).toBe(false);
  expect(check({ credits: 0, keySet: true, online: true })).toBe(false);
  expect(check({ credits: null, keySet: true, online: true })).toBe(false);
  expect(check({ credits: null, keySet: true, online: false })).toBe(true);
  expect(check({ credits: 10, keySet: true, online: true })).toBe(true);
  // Only a balance that couldn't be read says so: never one with no key, nor one that is empty.
  expect(isUnread({ credits: null, keySet: true, online: true })).toBe(true);
  expect(isUnread({ credits: null, keySet: false, online: true })).toBe(false);
  expect(isUnread({ credits: 0, keySet: true, online: true })).toBe(false);
});

test("ai-key-refused: a 401 says the key is refused; a 403, a 5xx or a timeout says nothing of it", async () => {
  const terms = providerOf("openrouter").integration;
  const was = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "sk-or-made-up";
  const fetched = spyOn(globalThis, "fetch");
  const readWith = async (status: number | "timeout") => {
    fetched.mockImplementation(
      Object.assign(
        () =>
          status === "timeout"
            ? Promise.reject(new DOMException("made up", "TimeoutError"))
            : Promise.resolve(new Response("{}", { status })),
        { preconnect: fetch.preconnect }
      )
    );
    const check = await readEngineCheck("openrouter");
    const facts = aiFactsOf({ ...check, online: true }, terms);
    const isUnread = facts.requirements.some((r) => r.isUnread === true);
    return { isUnread, state: integrationHealthOf(facts).state };
  };
  try {
    expect(await readWith(401)).toEqual({ isUnread: false, state: "broken" });
    // A 403 is a key that works and may not read the balance: an organisation's.
    for (const status of [403, 500, 503, "timeout"] as const) {
      expect(await readWith(status)).toEqual({
        isUnread: true,
        state: "connecting",
      });
    }
  } finally {
    fetched.mockRestore();
    if (was === undefined) {
      delete process.env.OPENROUTER_API_KEY;
    } else {
      process.env.OPENROUTER_API_KEY = was;
    }
  }
});

test("ai-key-signed-in-again: a newer saved key is the one checked and called with, over the key Life started with", async () => {
  const terms = providerOf("openrouter").integration;
  const was = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "sk-or-stale";
  const calledWith: (string | null)[] = [];
  const fetched = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      (url: string | URL | Request, init?: RequestInit) => {
        const key = new Headers(init?.headers).get("authorization");
        if (typeof url === "string" && url.endsWith("/chat/completions")) {
          calledWith.push(key);
        }
        return Promise.resolve(
          key === "Bearer sk-or-stale"
            ? new Response("{}", { status: 401 })
            : Response.json({ data: { total_credits: 10, total_usage: 1 } })
        );
      },
      { preconnect: fetch.preconnect }
    )
  );
  const stateNow = async () =>
    integrationHealthOf(aiFactsOf(await readEngineCheck("openrouter"), terms))
      .state;
  const call = () =>
    askOnce({
      dir: mkdtempSync(join(tmpdir(), "life-key-")),
      input: {},
      llm: { engine: "openrouter", model: `${FLASH_MODEL}@deepinfra/fp8` },
      prompt: "eval-judge.v4",
      reads: readsOf([{ source: "memory", unit: "x" }]),
      run: "r",
    }).catch(() => undefined);
  try {
    expect(await stateNow()).toBe("broken");
    await call();
    writeSignInKey("OPENROUTER_API_KEY", "sk-or-new");
    expect(await stateNow()).toBe("working");
    await call();
    expect(calledWith[0]).toBe("Bearer sk-or-stale");
    expect(calledWith.at(-1)).toBe("Bearer sk-or-new");
    // Saved alone, with none in the environment, it is set too.
    delete process.env.OPENROUTER_API_KEY;
    expect(await stateNow()).toBe("working");
  } finally {
    fetched.mockRestore();
    rmSync(SECRETS.signInKeys, { force: true });
    if (was === undefined) {
      delete process.env.OPENROUTER_API_KEY;
    } else {
      process.env.OPENROUTER_API_KEY = was;
    }
  }
});

test("WhatsApp needs a link for both reading and sending, with phone recovery after installation", async () => {
  const { readBridgeCheck } = await import("../bridges/bridge-check");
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
    expect(await readBridgeCheck(wa)).toMatchObject({
      text: "Link WhatsApp in Messaging on your computer.",
      needsSignIn: true,
      signedIn: false,
    });
    addedSpy.mockReturnValue(true);
    const unlinked = await readBridgeCheck(wa);
    expect(unlinked).toMatchObject({
      ok: false,
      signedIn: false,
      canReconnectFromPhone: true,
    });
    const firstLink = networkIntegrationsOf(
      reads({
        bridges: new Map([["whatsapp", unlinked]]),
        fullDiskAccess: "done",
        newest: new Map([["whatsapp", { ok: true, value: { at: null } }]]),
        on: new Set(["whatsapp"]),
      })
    ).find((i) => i.id === "network:whatsapp");
    expect(firstLink).toMatchObject({
      bridgeLinked: false,
      canReconnectFromPhone: true,
      state: "waiting_on_user",
      needsSignIn: true,
    });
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
        on: new Set(["whatsapp"]),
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

    loginsSpy.mockResolvedValue([{ state: { state_event: "CONNECTED" } }]);
    expect(await readBridgeCheck(wa)).toMatchObject({
      isAdded: true,
      ok: true,
      signedIn: true,
      text: "bridge running",
    });

    const line = NETWORKS.find((n) => n.name === "line");
    if (!line) {
      throw new Error("missing line network");
    }
    loginsSpy.mockRejectedValue(new Error("offline"));
    const offline = await readBridgeCheck(line);
    expect(offline.signedIn).toBeUndefined();
    expect(offline.canReconnectFromPhone).toBeUndefined();
  } finally {
    addedSpy.mockRestore();
    linkedSpy.mockRestore();
    loginsSpy.mockRestore();
  }
});

// Life.app's fixture: a Mac's rows, Apple's Notes among them. Never skipped: it writes the app's wire fixture.
test("mac-status-integrations-decodes: `/status/integrations` rows as Life.app decodes them (its LifeAppWireTests read this fixture)", () => {
  const terms = providerOf("openrouter").integration;
  expect(terms.privacy.length).toBeGreaterThan(0);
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

test("iMessage's own states: Messages never set up, Full Disk Access missing, nothing read yet, read", () => {
  const at = (over: Partial<IntegrationReads>) =>
    sourceIntegrationsOf(
      reads({ fullDiskAccess: "done", on: new Set(["imessage"]), ...over })
    ).filter((i) => i.id === "source:imessage");
  const newest = (value: string | null): IntegrationReads["newest"] =>
    new Map([["imessage", { ok: true as const, value: { at: value } }]]);
  const absent = "Open Messages on your computer and sign in.";
  const states = [
    ...at({
      missing: new Map([["imessage", absent]]),
      storeAbsent: new Map([["imessage", true]]),
    }),
    ...at({
      fullDiskAccess: "missing",
      missing: new Map([["imessage", "Full Disk Access for Life"]]),
    }),
    ...at({ newest: newest(null) }),
    ...at({ newest: newest("2026-11-28T08:30:00.000Z") }),
  ];
  expect(states.map((i) => [i.state, i.storeAbsent])).toEqual([
    ["waiting_on_user", true],
    ["waiting_on_user", undefined],
    ["connecting", undefined],
    ["working", undefined],
  ]);
  const [unread] = at({ fullDiskAccess: undefined });
  expect(unread).toMatchObject({
    isUnread: true,
    requirements: [{ done: false, isUnread: true, kind: "permission" }],
    state: "connecting",
  });
  expect(unread?.openStep).toBeUndefined();
  expect(unread?.why).toBeUndefined();
  expectWire("read_integrations_imessage", states);
});

test("setup-counts-first-copy: a source just turned on is still to be counted, never priced as empty", () => {
  const since = new Map<string, number>();
  const uncopied = (
    over: Partial<IntegrationReads>,
    name = "notes",
    isCopied = false
  ) =>
    uncopiedSourcesOf(
      [sourceOf(name)],
      reads({ fullDiskAccess: "done", ...over }),
      since,
      () => isCopied
    );
  const { t } = reads({});
  expect(uncopied({})).toEqual(["notes"]);
  // Copied, not allowed or its copy failing: nothing more is coming, so no price waits for it.
  expect(uncopied({}, "notes", true)).toEqual([]);
  expect(uncopied({ fullDiskAccess: "missing" })).toEqual([]);
  expect(
    uncopied({
      failingStores: new Map([
        [
          "notes",
          {
            at: "2026-11-28T08:00:00.000Z",
            error: "disk",
            kind: "run.error",
            step: "notes",
          },
        ],
      ]),
    })
  ).toEqual([]);
  // A messaging app waits on its own sign-in.
  expect(uncopied({}, "telegram")).toEqual([]);
  // A copy that never ends holds the ranges back three minutes from when it could start, then no more.
  expect(uncopied({ t })).toEqual(["notes"]);
  expect(uncopied({ t: t + 2 * 60_000 })).toEqual(["notes"]);
  expect(uncopied({ t: t + 3 * 60_000 })).toEqual([]);
  expect(uncopied({ t: t + 60 * 60_000 })).toEqual([]);
  // Turned off, then on again: a new wait.
  uncopiedSourcesOf([], reads({}), since);
  expect(uncopied({ t: t + 61 * 60_000 })).toEqual(["notes"]);
});

test("setup-counts-first-copy-records: each copier's own record says when its first copy is done", () => {
  const dir = mkdtempSync(join(tmpdir(), "first-copy-"));
  expect(hasCopiedNotes(join(dir, "none"), dir)).toBe(true);
  writeFileSync(join(dir, "NoteStore.sqlite"), "");
  expect(hasCopiedNotes(dir, dir)).toBe(false);
  // A first slice is archived, more is to come: no stamp yet.
  writeCopierCheckpoint("notes", dir, { fresh: 0 });
  expect(hasCopiedNotes(dir, dir)).toBe(false);
  writeCopierCheckpoint("notes", dir, { fresh: 0, stamp: "a" });
  expect(hasCopiedNotes(dir, dir)).toBe(true);
  expect(hasCopiedPhone(dir)).toBe(false);
  writeCopierCheckpoint("phone", dir, { fresh: 100 });
  expect(hasCopiedPhone(dir)).toBe(false);
  writeCopierCheckpoint("phone", dir, { fresh: 140, stamp: "b" });
  expect(hasCopiedPhone(dir)).toBe(true);
  const gmail = join(dir, "gmail.json");
  expect(hasCopiedGmail(gmail)).toBe(false);
  writeFileSync(
    gmail,
    JSON.stringify({ "ana@example.test": { firstPassDone: false } })
  );
  expect(hasCopiedGmail(gmail)).toBe(false);
  writeFileSync(
    gmail,
    JSON.stringify({ "ana@example.test": { firstPassDone: true } })
  );
  expect(hasCopiedGmail(gmail)).toBe(true);
});

test("setup-keeps-the-pick-while-counting: a day picked stays picked while a new source is counted", () => {
  expect(pickedAloneOf("2026-01-01")).toEqual({
    choices: [],
    picked: "2026-01-01",
  });
  expect(pickedAloneOf(undefined)).toBeUndefined();
});

test("network-setup-served: each messaging row says what its setup asks next, and only where it can be linked", () => {
  const setupOf = (
    rows: ReturnType<typeof networkIntegrationsOf>,
    id: string
  ) => rows.find((i) => i.id === id)?.setup;
  const rows = networkIntegrationsOf(reads({ on: new Set() }));
  expect(setupOf(rows, "network:whatsapp")).toBe("offered");
  const canAdd = (from: ReturnType<typeof networkIntegrationsOf>) =>
    from.filter((i) => i.canAddFromPhone).map((i) => i.id);
  expect(canAdd(rows).includes("network:whatsapp")).toBe(true);
  expect(canAdd(rows)).not.toContain("network:telegram");
  expect(setupOf(rows, "network:telegram")).toBeUndefined();
  const windows = networkIntegrationsOf(
    reads({ on: new Set() }),
    undefined,
    registeredSourcesOf(true)
  );
  expect(canAdd(windows)).toEqual(canAdd(rows));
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
      googleProblemOf(accounts, []).missing,
      googleProblemOf(accounts, ["ana@example.test"]).missing,
      googleProblemOf([{ address: "ana@example.test", valid: true }], [])
        .missing,
    ]).toStrictEqual([
      "Sign in with Google again for work@example.test.",
      "Sign in with Google again for work@example.test, ana@example.test and tick every box.",
      undefined,
    ]);
  });
});

test("each messaging network reads the source of its own name: Your data hides it by that name", () => {
  for (const windows of [false, true]) {
    const sources = registeredSourcesOf(windows);
    for (const n of NETWORKS) {
      const reading = sources.filter((d) => d.bridge === n);
      expect(reading.map((d) => d.name)).toEqual([n.name]);
    }
  }
});

test("an empty linked WhatsApp archive is ready without disk access, failures stay private and disabled links stay quiet", () => {
  const d = sourceOf("whatsapp");
  const r = reads({
    bridges: new Map([
      ["whatsapp", { ok: true, signedIn: true, text: "bridge running" }],
    ]),
    newest: new Map([["whatsapp", { ok: true, value: { at: null } }]]),
    on: new Set(["whatsapp"]),
  });
  const reach = () => networkReachOf(integrationFactsOf(d, r));
  expect(reach()).toEqual({ state: "ready" });
  const archived = reads({
    ...r,
    bridges: new Map(),
    newest: new Map([
      ["whatsapp", { ok: true, value: { at: r.now.toISOString() } }],
    ]),
  });
  expect(networkReachOf(integrationFactsOf(d, archived)).state).not.toBe(
    "ready"
  );
  r.newest.set("whatsapp", {
    ok: false,
    error: "SQLITE_BUSY /private/chat.sqlite",
  });
  expect(reach()).toEqual({
    state: "down",
    why: "Life couldn’t read your WhatsApp archive. Life will try again.",
  });
  r.newest.set("whatsapp", { ok: true, value: { at: null } });
  r.failingStores.set("whatsapp", {
    at: r.now.toISOString(),
    error: "SQLITE_BUSY /private/chat.sqlite",
    kind: "run.error",
    step: "archive.whatsapp",
  });
  expect(reach()).toEqual({
    state: "down",
    why: "Life couldn’t read your WhatsApp archive. Life will try again.",
  });
  r.failingStores.clear();
  expect(reach()).toEqual({ state: "ready" });
  r.bridges.set("whatsapp", {
    ok: false,
    signedIn: false,
    canReconnectFromPhone: true,
    needsSignIn: true,
    text: "logged out",
  });
  r.on.clear();
  const row = networkIntegrationsOf(r).find((i) => i.id === "network:whatsapp");
  expect(row?.state).toBe("off");
  expect(row?.needsSignIn).toBeUndefined();
  expect(row?.canReconnectFromPhone).toBeUndefined();
});

test("descriptor appearance passes through sourceIntegrationsOf and integrationOf, and is omitted when absent", () => {
  const base = sourceOf("notes");
  const accent = ["#", "3a", "7b", "f0"].join("");
  const pair = {
    dark: ["#", "4a", "8b", "ff"].join(""),
    light: ["#", "1a", "5b", "d0"].join(""),
  };
  const withAppearance: Descriptor = {
    ...base,
    appearance: { accent, symbol: "doc.text" },
  };
  const withPair: Descriptor = {
    ...base,
    appearance: { accent: pair, symbol: "sparkles" },
  };
  const withoutAppearance: Descriptor = {
    ...base,
    appearance: undefined,
  };
  const [styled, paired, plain] = sourceIntegrationsOf(reads(), undefined, [
    withAppearance,
    withPair,
    withoutAppearance,
  ]);
  expect(styled?.appearance).toEqual({ accent, symbol: "doc.text" });
  expect(paired?.appearance).toEqual({ accent: pair, symbol: "sparkles" });
  expect(plain?.appearance).toBeUndefined();
  expect(plain && "appearance" in plain).toBe(false);
});

test("runtime-registered plugin source is served over sourceIntegrationsOf with appearance and terms", () => {
  const accent = ["#", "2a", "7b", "f0"].join("");
  registerSource({
    appearance: { accent, symbol: "note.text" },
    integration: {
      privacy: "Reads local Acme Notes only. Nothing leaves this computer.",
      requirements: [],
      value: {
        answer: "Your launch checklist.",
        ask: "What did I jot down in Acme Notes?",
      },
    },
    kind: "own_writing",
    label: "Acme Notes",
    name: "acme-notes",
    onMap: false,
    read: () => [],
    silentAfter: Number.POSITIVE_INFINITY,
  });

  const wire = sourceIntegrationsOf(
    reads({ on: new Set(["acme-notes"]) })
  ).find((i) => i.id === "source:acme-notes");
  expect(wire).toBeDefined();
  expect(wire?.name).toBe("Acme Notes");
  expect(wire?.icon).toBe("acme-notes");
  expect(wire?.source).toBe("acme-notes");
  expect(wire?.privacy).toBe(
    "Reads local Acme Notes only. Nothing leaves this computer."
  );
  expect(wire?.value).toEqual({
    answer: "Your launch checklist.",
    ask: "What did I jot down in Acme Notes?",
  });
  expect(wire?.appearance).toEqual({ accent, symbol: "note.text" });
});

test("payments explain conflicting plugins and read fresh sync health when one remains", async () => {
  const row = async () =>
    (await integrationsWith(() => new Map())).find((i) => i.id === "payments");
  const bank = { ...PAYMENTS_FIXTURE, between: () => Promise.resolve([]) };
  try {
    expect(await row()).toBeUndefined();
    let enabled = true;
    registerPaymentsBackend("first", bank, "First", () => enabled);
    expect(await row()).toMatchObject({ name: "First", state: "connecting" });
    enabled = false;
    expect(await row()).toBeUndefined();
    enabled = true;
    registerPaymentsBackend(
      "second",
      {
        ...bank,
        readSync: () =>
          Promise.resolve({ okAt: "2026-11-28T11:00:00Z", error: null }),
      },
      "Second"
    );
    expect(await row()).toMatchObject({
      state: "broken",
      why: "More than one payments plugin is on. Keep just one on to read payments.",
    });
    unregisterPaymentsBackend("first");
    expect(await row()).toMatchObject({ name: "Second", state: "working" });
  } finally {
    unregisterPaymentsBackend("first");
    unregisterPaymentsBackend("second");
  }
});

test("pendantChoiceOf: a held pendant beats an earlier phone.noPendant choice", () => {
  expect(pendantChoiceOf({ hasPendant: true, noPendant: true })).toBe("held");
  expect(pendantChoiceOf({ hasPendant: true, noPendant: false })).toBe("held");
  expect(pendantChoiceOf({ hasPendant: true, noPendant: undefined })).toBe(
    "held"
  );
  expect(pendantChoiceOf({ hasPendant: false, noPendant: true })).toBe("none");
  expect(pendantChoiceOf({ hasPendant: undefined, noPendant: true })).toBe(
    "none"
  );
  expect(pendantChoiceOf({ hasPendant: false, noPendant: false })).toBe(
    "undecided"
  );
  expect(pendantChoiceOf({ hasPendant: undefined, noPendant: undefined })).toBe(
    "undecided"
  );
});

test("integrationFactsOf: a pendant that is away does not read as recording even if its last sighting was recording", () => {
  const voice = SOURCES.find((s) => s.kind === "voice");
  if (!voice) {
    throw new Error("missing voice source");
  }
  const baseReads = (connection: string) =>
    reads({
      fullDiskAccess: "done",
      life: {
        ok: true,
        value: {
          pendant: {
            batteryPercent: 80,
            connection,
            knownAt: "2026-12-28T11:00:00.000Z",
            recording: "recording",
            recordingKnownAt: "2026-12-28T10:00:00.000Z",
          },
          phoneHeartbeats: [],
        },
      },
      now: new Date("2026-12-28T12:00:00.000Z"),
      on: new Set([voice.name]),
      t: Date.parse("2026-12-28T12:00:00.000Z"),
      turn: { ok: true, value: "2026-12-28T11:00:00.000Z" },
    });

  const away = integrationFactsOf(voice, baseReads("disconnected"));
  expect(away).toMatchObject({
    kind: "pendant",
    paired: true,
    recording: false,
  });

  const live = integrationFactsOf(voice, baseReads("ready"));
  expect(live).toMatchObject({
    kind: "pendant",
    paired: true,
    recording: true,
  });
});

test("network setup always leads to a real page or step, and failures never ask for sign-in", async () => {
  const failed = { isAdded: true, ok: false, text: "Not responding" } as const;
  const linked = { ...failed, ok: true, signedIn: true };
  const disconnected = {
    ...failed,
    needsSignIn: true,
    signedIn: false,
  } as const;
  const signIn = { ...disconnected, canReconnectFromPhone: true } as const;
  const list = "life://open?screen=settings/phone/messaging-networks";
  const cases: Record<
    NetworkSetup,
    {
      check?: BridgeCheck;
      on: boolean;
      holds?: string;
      target?: string;
    }
  > = {
    connected: { check: linked, on: true },
    finish: { check: signIn, on: true, target: list },
    needs_keys: {
      check: { ...disconnected, needsKeys: true },
      on: true,
      target: "network:telegram",
    },
    off: { check: signIn, on: false, holds: "2 chats" },
    offered: { on: false, target: list },
    sign_in_again: { check: signIn, on: true, holds: "2 chats", target: list },
    unknown: { check: failed, on: true },
  };
  expect(SETTINGS_LINKS.pages).toContain("phone/messaging-networks");
  for (const [setup, { check, on, holds, target }] of Object.entries(cases)) {
    const name = setup === "needs_keys" ? "telegram" : "whatsapp";
    const id = `network:${name}`;
    const rows = networkIntegrationsOf(
      reads({
        bridges: check ? new Map([[name, check]]) : new Map(),
        on: new Set(on ? [name] : []),
      }),
      () => ({ holds })
    );
    const row = rows.find((r) => r.id === id);
    const steps = macStepsOf().filter((s) => s.id === id);
    const statuses = await readMacStepStatuses(
      steps,
      0,
      readSettings(),
      () => Promise.resolve(rows),
      () => true
    );
    expect([row?.setup, row?.fixAt ?? row?.openStep]).toEqual([setup, target]);
    expect(row?.openStep === undefined || statuses.has(row.openStep)).toBe(
      true
    );
  }
});

test("setup advice follows the proven cause on Mac and Windows, never the error text", () => {
  const source = {
    kind: "source",
    now: 0,
    on: true,
    read: { ok: true, at: null },
    silentAfter: 100,
    requirements: [
      { kind: "permission", check: "full_disk_access", done: false },
    ],
  } as const;
  const google = {
    kind: "google",
    on: true,
    requirements: [{ kind: "sign_in", with: "google", done: true }],
  } as const;
  const voice = {
    kind: "voice",
    on: true,
    answering: true,
    line: "off",
    speechNeedsSetup: "off",
    requirements: [],
  } as const;
  const ai = {
    kind: "ai",
    on: true,
    online: true,
    host: "example.test",
    requirements: [],
  } as const;
  const accounts = [
    { address: "first@example.test", valid: true },
    { address: "second@example.test", valid: false },
  ];
  for (const windows of [false, true]) {
    const target = (facts: IntegrationFacts) => {
      const row = integrationOf(
        {
          facts,
          group: "sources",
          id: facts.kind,
          name: facts.kind,
          icon: facts.kind,
          terms: {
            privacy: "",
            requirements: [],
            value: { ask: "", answer: "" },
          },
        },
        hostPlatformFor(windows).setupPage
      );
      return row.openStep ?? row.fixAt;
    };
    const googleLink = "life://open?screen=settings/privacy/google-accounts";
    expect(SETTINGS_LINKS.pages).toContain("privacy/google-accounts");
    expect(target({ ...google, ...googleProblemOf(accounts, []) })).toBe(
      googleLink
    );
    expect(
      target({ ...google, ...googleProblemOf([], ["first@example.test"]) })
    ).toBe(googleLink);
    expect(target({ ...google, ...googleProblemOf([], null) })).toBeUndefined();
    expect(
      target({
        ...google,
        requirements: [
          { kind: "sign_in", with: "google", done: false, isUnread: true },
        ],
      })
    ).toBeUndefined();
    expect(target(source)).toBe(
      windows ? undefined : "permission:full_disk_access"
    );
    expect(
      target({ ...source, storeAbsent: true, missing: "Access" })
    ).toBeUndefined();
    expect(
      target({ ...source, imported: true, missing: "Access", requirements: [] })
    ).toBeUndefined();
    expect(
      target({ ...source, storeFailing: "Sign in", requirements: [] })
    ).toBeUndefined();
    expect(target(voice)).toBe("transcription");
    expect(target({ ...voice, answering: false })).toBeUndefined();
    expect(target({ ...ai, online: false })).toBeUndefined();
    expect(target({ ...ai, isKeyRefused: true })).toBe("ai");
    expect(
      target({
        ...ai,
        requirements: [{ kind: "credits", with: "openrouter", done: false }],
      })
    ).toBe("ai");
    expect(
      target({
        ...ai,
        requirements: [
          { kind: "credits", with: "openrouter", done: false, isUnread: true },
        ],
      })
    ).toBeUndefined();
    expect(
      target({
        ...ai,
        requirements: [
          {
            kind: "key",
            name: "optional",
            opens: "https://example.test",
            done: false,
            optional: true,
          },
        ],
      })
    ).toBeUndefined();
  }
});

test("a partly restored network gives the same phone route in its reason and its link", () => {
  const offered = networkIntegrationsOf(
    reads({
      bridges: new Map([
        [
          "whatsapp",
          {
            ok: false,
            signedIn: false,
            needsSignIn: true,
            text: "",
          },
        ],
      ]),
      on: new Set(["whatsapp"]),
    })
  ).find((i) => i.id === "network:whatsapp");
  expect(offered?.why).toContain("On your phone");
  expect(offered).toMatchObject({
    setup: "offered",
    fixAt: "life://open?screen=settings/phone/messaging-networks",
  });
});

test("the agent rechecks the AI after sign-in even while setup holds the old result", async () => {
  const before = readSettings();
  const prior = {
    credits: null,
    host: "example.test",
    installed: true,
    keys: [],
    online: true,
    signedIn: false,
  };
  const check = spyOn(llm, "readEngineCheck").mockResolvedValue(prior);
  const key = "engine check:claude:false";
  try {
    setSettings({ engine: "claude", portraitEngine: null, aiDeferred: null });
    forgetCached(key);
    expect((await readEngineCheckFor("claude")).signedIn).toBe(false);
    const blocked = await readAgentIntegrations();
    expect(blocked.find((i) => i.id === "ai")?.openStep).toBe("ai");
    check.mockResolvedValue({ ...prior, signedIn: true });
    const repaired = await readAgentIntegrations();
    expect(repaired.find((i) => i.id === "ai")?.openStep).toBeUndefined();
    expect((await readEngineCheckFor("claude")).signedIn).toBe(false);
    setSettings({ aiDeferred: true });
    const deferred = await readAgentIntegrations();
    expect(deferred.find((i) => i.id === "ai")).toMatchObject({
      state: "off",
      openStep: "ai",
    });
  } finally {
    check.mockRestore();
    forgetCached(key);
    setSettings({
      engine: before.engine ?? null,
      portraitEngine: before.portraitEngine ?? null,
      aiDeferred: before.aiDeferred ?? null,
    });
  }
});

test("Health carries a missing token from the source read to the voice retry", async () => {
  const token = process.env.VOICE_TOKEN;
  delete process.env.VOICE_TOKEN;
  forgetCached("integration mac");
  try {
    const { missing } = await readNetworkIntegrationReads(
      new Date(),
      () => Promise.resolve(new Map<string, BridgeCheck>())
    );
    const health = sourceIntegrationsOf(
      reads({ missing, on: new Set(["apple-health"]) })
    ).find((row) => row.id === "source:apple-health");
    expect(health).toMatchObject({
      brokenRetry: "voice",
      state: "broken",
      why: VOICE_SERVER_NOT_READY,
    });
    expect(health?.openStep).toBeUndefined();
    expect(health?.fixAt).toBeUndefined();
  } finally {
    forgetCached("integration mac");
    if (token !== undefined) {
      process.env.VOICE_TOKEN = token;
    }
  }
});
