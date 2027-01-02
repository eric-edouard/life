import { expect, expectTypeOf, test } from "bun:test";

import { Settings } from "../../core/settings";
import type { Requirement } from "../../wire/integration";
import { FIXED_MAC_STEPS } from "../../wire/settings/mac-step-catalog";
import SETTINGS_LINKS from "../../wire/settings/settings-links.json" with { type: "json" };
import { hostPlatformFor } from "../platform/host-platform";
import { macStepsOf, readMacStepStatuses } from "../setup/mac-steps";
import type { IntegrationFacts, IntegrationHealth } from "./integration-health";
import type { Integration } from "./integrations";
import { integrationOf } from "./integrations";

const ready = { on: true, requirements: [] };
const at = new Date(0).toISOString();
const working = {
  ai: { ...ready, kind: "ai", online: true, host: "example.test" },
  google: { ...ready, kind: "google" },
  payments: {
    ...ready,
    kind: "payments",
    now: 0,
    sync: { ok: true, okAt: at, error: null },
  },
  pendant: {
    ...ready,
    kind: "pendant",
    heardAt: at,
    now: 0,
    phoneSilent: false,
    readable: true,
    recording: true,
    silentAfter: 100,
  },
  source: {
    ...ready,
    kind: "source",
    now: 0,
    read: { ok: true, at },
    silentAfter: 100,
  },
  voice: { ...ready, kind: "voice", answering: true, line: "" },
} satisfies Record<IntegrationFacts["kind"], IntegrationFacts>;

const { ai, google, payments, pendant, source, voice } = working;
type Remedy = NonNullable<IntegrationHealth["remedy"]>;
type Target = Pick<Integration, "fixAt" | "openStep">;

const key = {
  kind: "key",
  name: "test",
  opens: "https://example.test",
} satisfies Requirement;
const missing = [
  [{ kind: "credits", with: "openrouter" }, ai, "ai"],
  [{ kind: "device", what: "pendant" }, pendant],
  [{ kind: "device", what: "phone" }, source],
  [{ kind: "install", what: "claude_code" }, ai, "ai"],
  [{ kind: "install", what: "codex" }, ai, "ai"],
  [key, ai, "ai"],
  [key, source, "network"],
  [{ ...key, optional: true }, source],
  [
    { kind: "permission", check: "full_disk_access" },
    source,
    "permission:full_disk_access",
  ],
  [{ kind: "sign_in", with: "claude" }, ai, "ai"],
  [{ kind: "sign_in", with: "codex" }, ai, "ai"],
  [{ kind: "sign_in", with: "google" }, google, "google"],
  [{ kind: "sign_in", with: "network" }, source, "network"],
] satisfies [Requirement, IntegrationFacts, Remedy?][];

// A new provider, program or permission needs a case even when its kind already exists.
expectTypeOf<Requirement>().toExtend<(typeof missing)[number][0]>();

const settingsLinks = SETTINGS_LINKS.pages.map(
  (page) => `life://open?screen=settings/${page}`
);

for (const windows of [false, true]) {
  const host = hostPlatformFor(windows);
  test(`setup recovery on ${host.computerWord} offers only the proven, supported step`, async () => {
    const steps = [
      ...FIXED_MAC_STEPS,
      ...macStepsOf().filter((s) => s.page === "messaging"),
    ].filter((s) => host.setupPage(s.page ?? ""));
    const targets = {
      ai: { openStep: "ai" },
      google: { fixAt: "life://open?screen=settings/privacy/google-accounts" },
      network: { openStep: "network:telegram" },
      "permission:full_disk_access": windows
        ? {}
        : { openStep: "permission:full_disk_access" },
      transcription: { openStep: "transcription" },
    } satisfies Record<Remedy, Target>;

    const check = (facts: IntegrationFacts, remedy?: Remedy) => {
      const input: Parameters<typeof integrationOf>[0] = {
        facts,
        group:
          facts.kind === "ai" || facts.kind === "voice"
            ? facts.kind
            : "sources",
        id: facts.kind,
        name: facts.kind,
        icon: facts.kind,
        terms: {
          privacy: "",
          requirements: [],
          value: { ask: "", answer: "" },
        },
        // A build without bundled keys can require installation with no named NetworkSetup.
        ...(remedy === "network" && {
          group: "messaging" as const,
          id: "network:telegram",
          needsSignIn: true as const,
        }),
      };
      const row = integrationOf(input, host.setupPage);
      const target: Target = remedy ? targets[remedy] : {};
      expect([row.fixAt, row.openStep], JSON.stringify(facts)).toEqual([
        target.fixAt,
        target.openStep,
      ]);
      const hidden = integrationOf(
        { ...input, isHiddenInSetup: true },
        host.setupPage
      );
      expect(hidden.openStep ?? hidden.fixAt).toBeUndefined();
      const unsupported = integrationOf(input, () => false);
      expect(unsupported.openStep).toBeUndefined();
      expect(unsupported.fixAt).toBe(target.fixAt);
      expect(
        row.openStep === undefined || steps.some((s) => s.id === row.openStep)
      ).toBe(true);
      expect(remedy === undefined || (row.why?.trim().length ?? 0) > 0).toBe(
        true
      );
      expect(row.fixAt === undefined || settingsLinks.includes(row.fixAt)).toBe(
        true
      );
      return row;
    };

    const networkRows: Integration[] = [];
    for (const [requirement, facts, remedy] of missing) {
      const unmet = { ...requirement, done: false };
      const blocked = { ...facts, requirements: [unmet] };
      const row = check(blocked, remedy);
      check({ ...blocked, on: false });
      check({ ...facts, requirements: [{ ...unmet, done: true }] });
      if (
        requirement.kind === "permission" ||
        requirement.kind === "credits" ||
        requirement.kind === "install" ||
        (requirement.kind === "sign_in" && requirement.with !== "network")
      ) {
        check({ ...facts, requirements: [{ ...unmet, isUnread: true }] });
      }
      if (remedy === "network") networkRows.push(row);
    }
    const statuses = await readMacStepStatuses(
      steps.filter((s) => s.id === targets.network.openStep),
      0,
      Settings.parse({}),
      () => Promise.resolve(networkRows),
      () => false
    );
    expect([...statuses.keys()]).toEqual([targets.network.openStep]);
    check({ ...voice, speechNeedsSetup: "Speech off" }, "transcription");
    for (const facts of Object.values(working)) check(facts);
    check({ ...payments, sync: { ok: false, error: "Sign in again" } });
    check({ ...pendant, phoneSilent: true });
    check({ ...source, read: { ok: false, error: "Sign in again" } });
  });
}
