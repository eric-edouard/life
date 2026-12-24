import { z } from "zod";

import {
  type AccountPlanUsage,
  accountNameOf,
  modelLabelerOf,
  type UsageWindow,
} from "../../../agent-service-reads/agent-choices";
import { clock, MIN, realTime } from "../../../core/clock";
import {
  providerDiagnosticOf,
  reportToDeveloper,
} from "../../../core/developer-reporting";
import { log } from "../../../core/log";
import { errorOf } from "../../../core/log-line";
import { ModelSelection, SelectionOption } from "../../../core/model-selection";
import { LIFE_STATE_DIR } from "../../../core/paths";
import { notDone } from "../../../core/refused";
import type { T3Catalog } from "./t3-catalog";
import { planUsagesOf, readT3Catalog, requireT3Selection } from "./t3-catalog";
import { T3CallFailed } from "./t3-client";
import {
  observeUpdates,
  recordUpdate,
  setupDrivers,
  signInAttempts,
} from "./t3-setup-reporting";
import { readT3Usage } from "./t3-usage";

// The owner's provider setup on the embedded T3, from Life's setup pages (Mac and Windows) through the helper's
// `life agent-service providers` (the owner's direction of 19 Dec 2026: T3 owns provider setup, sign-in, installs,
// updates and the catalog; "Life should not have much idea of what a provider is"). Each ask is one of T3's own provider
// calls, as T3's app makes them (`apps/web/src/components/settings/` at the pin): its instances listed in T3's words,
// turned on or off (`server.updateSettings` with a `providerInstanceMutation`), signed in (`provider.auth.*`, the
// callback caught by T3 itself on loopback), signed out, updated (`server.updateProvider`), another account of its
// provider added (`provider.addAccount`, Life's T3 patch 0007) or an added one removed (the `remove` mutation, as T3's
// app deletes a non-default instance), a saved reset used (`provider.consumeResetCredit`) or T3 allowed to read its
// usage (`usageAccess` on its instance). No driver is named here:
// what an instance can do is what T3 says of it.

/** What the setup pages ask: one T3 provider call. A credentials sign-in's `values` (a key he types) come on stdin. */
export const ProviderSetupAsk = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("list") }),
  z.strictObject({
    instanceId: z.string().min(1),
    op: z.enum([
      "add-account",
      "enable",
      "disable",
      "install",
      "remove-account",
      "sign-in",
      "sign-in-state",
      "sign-out",
      "update",
    ]),
  }),
  z.strictObject({
    // The page he landed on (a redirect URL or a code), when T3's sign-in asks him to paste it back.
    callback: z.string().min(1).optional(),
    flowId: z.string().min(1),
    instanceId: z.string().min(1),
    interactionId: z.string().min(1).optional(),
    op: z.literal("finish-sign-in"),
    values: z.record(z.string(), z.string()).optional(),
  }),
  z.strictObject({
    flowId: z.string().min(1),
    instanceId: z.string().min(1),
    op: z.literal("cancel-sign-in"),
  }),
  z.strictObject({
    confirmed: z.literal(true),
    instanceId: z.string().min(1),
    model: z.string().trim().min(1),
    op: z.literal("set-backup"),
    options: z.array(SelectionOption).optional(),
  }),
  z.strictObject({ op: z.literal("clear-backup") }),
  z.strictObject({
    confirmed: z.literal(true),
    // The saved reset he saw, so another one is never spent in its place.
    creditId: z.string().min(1).optional(),
    instanceId: z.string().min(1),
    op: z.literal("use-saved-reset"),
    /** How many he saw saved: another number means one was used, or added, since. */
    savedCount: z.number().int().positive(),
  }),
  z.strictObject({
    confirmed: z.literal(true),
    instanceId: z.string().min(1),
    op: z.literal("allow-usage-access"),
  }),
]);
export type ProviderSetupAsk = z.infer<typeof ProviderSetupAsk>;

/** The asks that act on one account's plan, each answered by `runAccountAct`. */
export type AccountActAsk = Extract<
  ProviderSetupAsk,
  { op: "allow-usage-access" | "use-saved-reset" }
>;
export const isAccountAct = (ask: ProviderSetupAsk): ask is AccountActAsk =>
  ask.op === "use-saved-reset" || ask.op === "allow-usage-access";

/** What a provider setup ask needs of the T3 client: one call of T3's RPC, or a stream's first value. */
export interface ProviderSetupClient {
  firstOf: (tag: string, payload: unknown) => Promise<unknown>;
  rpc: (tag: string, payload: unknown) => Promise<unknown>;
}

const Provider = z
  .object({
    auth: z
      .object({
        canLogout: z.boolean().optional(),
        email: z.string().optional(),
        label: z.string().optional(),
        status: z.string(),
      })
      .loose(),
    displayName: z.string().optional(),
    driver: z.string(),
    enabled: z.boolean(),
    installed: z.boolean().optional(),
    instanceId: z.string(),
    message: z.string().optional(),
    setup: z
      .object({
        /** Life's T3 patch 0007: `provider.addAccount` makes another instance of this one's driver. */
        canAddAccount: z.boolean().optional(),
        canAuthenticate: z.boolean(),
        canInstall: z.boolean(),
      })
      .loose()
      .optional(),
    compatibilityAdvisory: z
      .object({
        latestVersionStatus: z.string().optional(),
        status: z.string().optional(),
      })
      .loose()
      .nullish(),
    status: z.string(),
    unavailableReason: z.string().optional(),
    updateState: z
      .object({ startedAt: z.string().nullish(), status: z.string() })
      .loose()
      .optional(),
    versionAdvisory: z
      .object({
        canUpdate: z.boolean().optional(),
        latestVersion: z.string().nullable(),
        status: z.string(),
      })
      .loose()
      .optional(),
  })
  .loose();

const Config = z
  .object({
    providers: z.array(Provider),
    settings: z
      .object({
        fallbackModelSelection: z.unknown().optional(),
        providerInstances: z
          .record(z.string(), z.record(z.string(), z.unknown()))
          .optional(),
      })
      .loose()
      .optional(),
  })
  .loose();

/** One exact model offered by an eligible account (`t3-catalog.ts`) that may be chosen as backup. */
export interface BackupModelOption {
  id: string;
  isDefault?: boolean;
  name: string;
}

/** Safe read-only usage and backup snapshot from T3 (`readT3Usage`). */
export interface ProviderUsageSnapshot {
  accounts: readonly {
    instanceId: string;
    limit?: UsageWindow;
  }[];
  backup: ModelSelection | null;
}

/** One instance as the setup pages draw it: T3's words and what T3 says can be done with it now. */
export interface ProviderRow {
  /** The account it is signed in with, as T3 names it. */
  account?: string;
  /** Exact model id stored as T3's `fallbackModelSelection` when this instance is the configured backup. */
  backupModel?: string;
  /** Exact models T3 offers for this instance when ready, signed in and meeting Life's host-hook checks. */
  backupModels?: BackupModelOption[];
  /** T3 can add another account of this one's provider, with its own sign-in. */
  canAddAccount: boolean;
  canInstall: boolean;
  /** An account added beside its provider's own (T3's default instance, whose id is its driver's): T3 can remove it. */
  canRemove: boolean;
  canSignIn: boolean;
  canSignOut: boolean;
  canUpdate: boolean;
  enabled: boolean;
  instanceId: string;
  label: string;
  /** Verified usage window currently blocking this account, reported by T3 (`readT3Usage`). */
  limit?: UsageWindow;
  /** T3's own line about it (its message, why it's unavailable, an update's state); none when all is well. */
  note?: string;
  ready: boolean;
  signedIn: boolean;
}

/** An install T3 runs (`ProviderInstallState`): its phase and its own line. */
const InstallState = z
  .object({ message: z.string().nullable(), phase: z.string() })
  .loose();
type InstallState = z.infer<typeof InstallState>;
const INSTALLING = new Set(["downloading", "extracting", "verifying"]);

type ProviderRecord = z.infer<typeof Provider>;

function providerNoteOf(
  p: ProviderRecord,
  install: InstallState | undefined
): string | undefined {
  // Raw updater output can include paths, package versions and terminal commands.
  const update = p.updateState;
  if (update?.status === "queued") return "Update queued. Keep Life open.";
  if (update?.status === "running") {
    const started = Date.parse(update.startedAt ?? "");
    const minutes = Math.floor((realTime() - started) / MIN);
    const elapsed = minutes > 0 ? ` (${minutes} min)` : "";
    return `Updating the provider software${elapsed}. Keep Life open. New requests may have to wait.`;
  }
  if (p.unavailableReason !== undefined && p.unavailableReason !== "")
    return p.unavailableReason;
  if (
    install &&
    install.phase !== "idle" &&
    install.message !== null &&
    install.message !== ""
  )
    return install.message;
  if (update?.status === "failed" || update?.status === "unchanged") {
    return canUpdateProvider(p)
      ? "The update didn’t finish. Check your connection, then choose Update again."
      : "Life couldn’t confirm the update. Check this account again before retrying.";
  }
  if (p.auth.status === "authenticated" && p.status === "ready") {
    if (p.compatibilityAdvisory?.status === "graceful") {
      return canUpdateProvider(p)
        ? "Some features may be unavailable until you update."
        : "Some features may be unavailable with this version.";
    }
    if (update?.status === "succeeded")
      return "Provider software is up to date.";
  }
  return p.message;
}

function canInstallProvider(
  p: ProviderRecord,
  install: InstallState | undefined
): boolean {
  const isInstalling = INSTALLING.has(install?.phase ?? "");
  return (
    p.enabled &&
    p.installed === false &&
    p.setup?.canInstall === true &&
    !isInstalling
  );
}

// `isProviderSettingsUpdateCandidate`: never to a version T3 marks broken or unsupported, nor twice at once.
function canUpdateProvider(p: ProviderRecord): boolean {
  const isUpdating =
    p.updateState?.status === "queued" || p.updateState?.status === "running";
  const latest = p.compatibilityAdvisory?.latestVersionStatus;
  return (
    p.enabled &&
    latest !== "broken" &&
    latest !== "unsupported" &&
    p.versionAdvisory?.status === "behind_latest" &&
    p.versionAdvisory.canUpdate === true &&
    !isUpdating
  );
}

function validLimitOf(limit: UsageWindow | undefined): UsageWindow | undefined {
  if (limit === undefined || !Number.isFinite(Date.parse(limit.resetsAt))) {
    return undefined;
  }
  return limit;
}

function providerRowOf(
  p: ProviderRecord,
  install: InstallState | undefined,
  extra?: {
    backupModel?: string;
    backupModels?: BackupModelOption[];
    limit?: UsageWindow;
  }
): ProviderRow {
  const signedIn = p.auth.status === "authenticated";
  const note = providerNoteOf(p, install);
  const account = p.auth.email ?? p.auth.label;
  const row: ProviderRow = {
    // Offered beside an account in use: on and signed in.
    canAddAccount: p.enabled && signedIn && p.setup?.canAddAccount === true,
    // T3's app's own rules for its buttons (`ProviderInstanceCard` at the pin).
    canInstall: canInstallProvider(p, install),
    // T3's `defaultInstanceIdForDriver`: the built-in instance's id is its driver's, and T3's app deletes no other.
    canRemove: p.instanceId !== p.driver,
    canSignIn:
      p.enabled &&
      !signedIn &&
      p.installed !== false &&
      p.setup?.canAuthenticate === true,
    canSignOut:
      p.enabled &&
      signedIn &&
      (p.auth.canLogout ?? p.setup?.canAuthenticate) === true,
    canUpdate: canUpdateProvider(p),
    enabled: p.enabled,
    instanceId: p.instanceId,
    label: accountNameOf(p),
    ready: p.status === "ready",
    signedIn,
  };
  if (account !== undefined) {
    row.account = account;
  }
  if (extra?.backupModel !== undefined) {
    row.backupModel = extra.backupModel;
  }
  if (extra?.backupModels !== undefined && extra.backupModels.length > 0) {
    row.backupModels = extra.backupModels;
  }
  if (extra?.limit !== undefined) {
    row.limit = extra.limit;
  }
  if (note !== undefined) {
    row.note = note;
  }
  return row;
}

/**
 * T3's provider instances as the setup pages show them, in T3's order, with each install T3 runs (`installs`, by
 * instance) and optional verified usage/backup annotations (`usage`, `catalog`). Pure.
 */
export function providerRowsOf(
  config: unknown,
  installs: Record<string, InstallState> = {},
  usage?: ProviderUsageSnapshot,
  catalog: T3Catalog = []
): ProviderRow[] {
  const parsed = Config.parse(config);
  const backup =
    usage !== undefined
      ? usage.backup
      : (ModelSelection.safeParse(parsed.settings?.fallbackModelSelection)
          .data ?? null);
  const limits = new Map<string, UsageWindow>();
  for (const a of usage?.accounts ?? []) {
    const limit = validLimitOf(a.limit);
    if (limit !== undefined) {
      limits.set(a.instanceId, limit);
    }
  }
  const modelLabel = modelLabelerOf();
  const catalogById = new Map(catalog.map((c) => [c.instanceId, c]));
  return parsed.providers.map((p) => {
    const catalogModels = catalogById.get(p.instanceId)?.models;
    const backupModels =
      catalogModels && catalogModels.length > 0
        ? catalogModels.map((m) => ({
            id: m.slug,
            ...(m.isDefault ? { isDefault: true } : {}),
            name: modelLabel(p.driver, m.slug, m.name),
          }))
        : undefined;
    return providerRowOf(p, installs[p.instanceId], {
      backupModel:
        backup?.instanceId === p.instanceId ? backup.model : undefined,
      backupModels,
      limit: limits.get(p.instanceId),
    });
  });
}

const Interaction = z
  .object({
    acceptsCallback: z.boolean().optional(),
    callbackKind: z.enum(["url", "code"]).optional(),
    fields: z
      .array(
        z.object({ label: z.string(), name: z.string(), secret: z.boolean() })
      )
      .optional(),
    id: z.string(),
    requiresConsent: z.boolean().optional(),
    type: z.string(),
    url: z.string().optional(),
    userCode: z.string().optional(),
  })
  .loose();

const AuthState = z
  .object({
    authorizationUrl: z.string().nullable(),
    flowId: z.string().nullable(),
    interaction: Interaction.nullish(),
    message: z.string().nullable(),
    phase: z.string(),
  })
  .loose();

/** A sign-in as the setup pages follow it: where to send him, what to show and what he may paste or type back. */
export interface SignInStep {
  /** The fields T3 asks him to type (a key), when it asks. */
  fields?: { label: string; name: string; secret: boolean }[];
  flowId?: string;
  interactionId?: string;
  message?: string;
  /** What he pastes back from his browser, when T3 can't catch the page itself. */
  pasteBack?: "url" | "code";
  /** T3's phase: `waiting` while he signs in, `succeeded`, `failed`, `cancelled`. */
  phase: string;
  /** A sign-in T3 runs in a terminal: Life has none to show; T3's own app or another method signs in. */
  terminal?: true;
  /** The page to open in his browser (only ever `https?://`). */
  url?: string;
  /** The code he enters on that page, for a device sign-in. */
  userCode?: string;
}

const WEB = /^https?:\/\//iu;

type InteractionRecord = z.infer<typeof Interaction>;

function interactionStepFieldsOf(
  i: InteractionRecord | undefined
): Omit<SignInStep, "flowId" | "message" | "phase" | "url"> {
  if (i === undefined) {
    return {};
  }
  return {
    ...(i.type === "credentials" && i.fields ? { fields: i.fields } : {}),
    interactionId: i.id,
    ...(i.type === "browser" && i.acceptsCallback === true
      ? { pasteBack: i.callbackKind ?? "url" }
      : {}),
    ...(i.type === "terminal" ? { terminal: true as const } : {}),
    ...(i.type === "deviceCode" && i.userCode !== undefined
      ? { userCode: i.userCode }
      : {}),
  };
}

/** T3's sign-in state as a step. Pure. */
export function signInStepOf(state: unknown): SignInStep {
  const s = AuthState.parse(state);
  const i = s.interaction ?? undefined;
  const url = i?.url ?? s.authorizationUrl ?? undefined;
  return {
    ...interactionStepFieldsOf(i),
    ...(s.flowId === null ? {} : { flowId: s.flowId }),
    ...(s.message === null ? {} : { message: s.message }),
    phase: s.phase,
    ...(url !== undefined && WEB.test(url) ? { url } : {}),
  };
}

/** T3's provider `instanceId`: its driver and its stored entry (the default instance's `{ driver }` when none). */
async function readProvider(client: ProviderSetupClient, instanceId: string) {
  const config = Config.parse(await client.rpc("server.getConfig", {}));
  const p = config.providers.find((each) => each.instanceId === instanceId);
  if (p === undefined) {
    throw new Error(`T3 lists no provider ${instanceId}`);
  }
  return {
    driver: p.driver,
    entry: config.settings?.providerInstances?.[instanceId] ?? {
      driver: p.driver,
    },
  };
}

/** `instanceId`'s plan usage as T3 reads it now; refused when T3 reads none. */
async function readPlanUsage(client: ProviderSetupClient, instanceId: string) {
  const config = await client.rpc("server.getConfig", {});
  const usage = planUsagesOf(config).find((u) => u.instanceId === instanceId);
  if (usage === undefined) {
    throw notDone(
      "Life can't read this account's usage now. Check that it is signed in, then try again."
    );
  }
  return usage;
}

const ResetOutcome = z.object({
  outcome: z.enum(["reset", "nothingToReset", "noCredit", "alreadyRedeemed"]),
});

const NO_SAVED_RESET = "This account has no saved reset left.";

/** Why a saved reset changed nothing, in his words; none when his limits were reset. */
const RESET_REFUSALS: Record<
  z.infer<typeof ResetOutcome>["outcome"],
  string | undefined
> = {
  alreadyRedeemed: "This saved reset was already used.",
  noCredit: NO_SAVED_RESET,
  nothingToReset:
    "There is nothing to reset yet, so your saved reset was not used.",
  reset: undefined,
};

/** An act T3 was asked for whose end isn't known: it may have happened, so it is never called failed nor asked again. */
export class ProviderActUnsure extends Error {
  override name = "ProviderActUnsure";
}

/** What an account act answers: that account's usage as read after it, absent when it can't be read. */
export interface AccountActDone {
  usage?: AccountPlanUsage;
}

/**
 * The accounts a saved reset was asked of, per client, until T3's answer: `Infinity` while one runs, then the moment an
 * unsure one ended. T3 takes no key of Life's for a reset, so this and the count he saw keep a second tap from spending
 * a second one.
 */
const askedResets = new WeakMap<ProviderSetupClient, Map<string, number>>();

/**
 * What T3 says, word for word at the pin, of a reset it surely didn't spend: it stopped before asking, or the provider
 * turned the ask away. Any other words, its own time limit included, leave it unsure.
 */
const NOT_SPENT = new Map(
  Object.entries({
    "Claude could not read its account.":
      "This account's sign-in can't be read on your computer, so your saved reset was not used.",
    "Claude could not read its login.":
      "This account's sign-in can't be read on your computer, so your saved reset was not used.",
    "Claude is rate limiting resets. Try again soon.":
      "Resets are being asked for too often, so your saved reset was not used. Try again soon.",
    "Claude resets are cooling down. Try again later.":
      "Resets are cooling down on this account, so your saved reset was not used. Try again later.",
    "Sign in to Claude again to redeem resets.":
      "This account is signed out on your computer, so your saved reset was not used. Sign in there, then try again.",
    "This provider is disabled.":
      "This account is turned off on your computer, so your saved reset was not used.",
  })
);

/** Why T3 surely spent nothing, or none when that can't be told. */
const notSpentWordsOf = (error: unknown) =>
  error instanceof T3CallFailed && error.kind === "refused"
    ? NOT_SPENT.get(t3RefusalDetailOf(error.message))
    : undefined;

/**
 * Spends one saved reset of `instanceId` (`provider.consumeResetCredit`), asked once and never again: only while the
 * account still holds the `savedCount` he saw. Once asked, only T3's outcome and the refusals of `NOT_SPENT`
 * are sure: its others carry its own timeouts too, and a reset it applied without reading the new limits.
 */
async function consumeSavedReset(
  client: ProviderSetupClient,
  {
    creditId,
    instanceId,
    savedCount,
  }: { creditId?: string; instanceId: string; savedCount: number }
) {
  const asked = askedResets.get(client) ?? new Map<string, number>();
  askedResets.set(client, asked);
  const before = asked.get(instanceId);
  if (before === Number.POSITIVE_INFINITY) {
    throw notDone("A saved reset is already being used on this account.");
  }
  // Held from here, before any wait: a second tap meets it.
  asked.set(instanceId, Number.POSITIVE_INFINITY);
  let after = before;
  try {
    if (before !== undefined) {
      await client.rpc("server.refreshProviders", {
        fresh: true,
        instanceId,
        limitsOnly: true,
      });
    }
    const usage = await readPlanUsage(client, instanceId);
    if (
      before !== undefined &&
      (usage.unavailable !== undefined || Date.parse(usage.checkedAt) <= before)
    ) {
      throw notDone(
        "Life asked for a saved reset here before and can't tell yet whether it was used. Try again once this account's usage can be read."
      );
    }
    const saved = usage.savedResets;
    if (saved === undefined || saved.count === 0) {
      throw notDone(NO_SAVED_RESET);
    }
    const held = [
      ...(saved.options ?? [])
        .filter((o) => o.count > 0)
        .map((o) => o.creditId),
      ...(saved.nextCreditId === undefined ? [] : [saved.nextCreditId]),
    ];
    if (
      saved.count !== savedCount ||
      (creditId === undefined
        ? new Set(held).size > 1
        : !held.includes(creditId))
    ) {
      throw notDone(
        "Your saved resets changed. Look at them again, then choose one."
      );
    }
    const read = ResetOutcome.safeParse(
      await client
        .rpc("provider.consumeResetCredit", {
          ...(creditId === undefined ? {} : { creditId }),
          instanceId,
        })
        .catch((error: unknown) => {
          const notSpent = notSpentWordsOf(error);
          if (notSpent !== undefined) {
            after = undefined;
            throw notDone(notSpent, { cause: error });
          }
          after = realTime();
          throw new ProviderActUnsure(
            "Your saved reset may have been used. Check this account's usage before trying again.",
            { cause: error }
          );
        })
    );
    if (!read.success) {
      after = realTime();
      throw new ProviderActUnsure(
        "Your saved reset may have been used. Check this account's usage before trying again."
      );
    }
    after = undefined;
    const refusal = RESET_REFUSALS[read.data.outcome];
    if (refusal !== undefined) {
      throw notDone(refusal);
    }
  } finally {
    if (after === undefined) asked.delete(instanceId);
    else asked.set(instanceId, after);
  }
}

/** Lets T3 read `instanceId`'s plan usage (`usageAccess` on its stored entry), only where T3 asks for it. */
async function allowUsageAccess(
  client: ProviderSetupClient,
  instanceId: string
) {
  if ((await readPlanUsage(client, instanceId)).needsUsageAccess !== true) {
    throw notDone("This account doesn't need usage access.");
  }
  const { entry } = await readProvider(client, instanceId);
  await client
    .rpc("server.updateSettings", {
      patch: {},
      providerInstanceMutation: {
        instance: { ...entry, usageAccess: "allowed" },
        instanceId,
        operation: "upsert",
      },
    })
    .catch((error: unknown) => {
      throw error instanceof T3CallFailed && error.kind === "refused"
        ? error
        : new ProviderActUnsure(
            "Usage access may have been allowed. Check this account before trying again.",
            { cause: error }
          );
    });
  // Allowed by now: a reading that fails is only a missing number.
  await client
    .rpc("server.refreshProviders", { instanceId })
    .catch((error: unknown) => errorOf(error));
}

/** Runs one confirmed act on one account, once. What fails after it is done never says it wasn't. */
export async function runAccountAct(
  client: ProviderSetupClient,
  ask: AccountActAsk
): Promise<AccountActDone> {
  await (ask.op === "use-saved-reset"
    ? consumeSavedReset(client, ask)
    : allowUsageAccess(client, ask.instanceId));
  try {
    return { usage: await readPlanUsage(client, ask.instanceId) };
  } catch (error) {
    log("agent-service.runtime", {
      runtime: "t3",
      step: "account-usage-after",
      what: "t3.side_step_failed",
      ...errorOf(error),
    });
    return {};
  }
}

/** The sign-in now, from T3's `provider.auth.subscribe` (its first value is the current state). */
async function readAuthState(client: ProviderSetupClient, instanceId: string) {
  return AuthState.parse(
    await client.firstOf("provider.auth.subscribe", { instanceId })
  );
}

/**
 * The step to show for `state`. His tap on Sign in is his consent to open the page, given as T3's app gives it before
 * opening one; the page to open is the one he consented to.
 */
async function readConsentedStep(
  client: ProviderSetupClient,
  instanceId: string,
  state: z.infer<typeof AuthState>
): Promise<SignInStep> {
  const i = state.interaction;
  const step = signInStepOf(state);
  if (
    i?.type !== "browser" ||
    i.requiresConsent !== true ||
    state.flowId === null
  ) {
    return step;
  }
  const accepted = signInStepOf(
    await client.rpc("provider.auth.respond", {
      flowId: state.flowId,
      instanceId,
      interactionId: i.id,
      response: { action: "accept", type: "browser" },
    })
  );
  return accepted.url === undefined && step.url !== undefined
    ? { ...accepted, url: step.url }
    : accepted;
}

/** Runs setup once and observes its terminal result. A cancelled flow or failed poll says nothing about sign-in. */
export async function runProviderSetup(
  client: ProviderSetupClient,
  ask: Exclude<ProviderSetupAsk, AccountActAsk>
) {
  const at = clock().getTime();
  const id = "instanceId" in ask ? ask.instanceId : undefined;
  const driver =
    id !== undefined ? (setupDrivers.get(client)?.get(id) ?? id) : undefined;
  const attempts = signInAttempts(client);
  if (ask.op === "sign-in") attempts.set(ask.instanceId, { at });
  const pending = id !== undefined ? attempts.get(id) : undefined;
  if (ask.op === "cancel-sign-in" && pending?.flow === ask.flowId)
    attempts.delete(ask.instanceId);
  let result: ProviderRow[] | SignInStep;
  try {
    result = await performSetup(client, ask, at);
  } catch (error) {
    // Privacy: a rejected setup action has no error payload in PostHog EU.
    if (ask.op === "sign-in" && attempts.get(ask.instanceId) === pending) {
      attempts.delete(ask.instanceId);
      reportToDeveloper(
        LIFE_STATE_DIR,
        providerDiagnosticOf(driver, "sign_in_failed"),
        at
      );
    }
    throw error;
  }
  if (
    id !== undefined &&
    pending &&
    attempts.get(id) === pending &&
    !Array.isArray(result)
  ) {
    if (ask.op === "sign-in" && result.flowId !== undefined)
      pending.flow = result.flowId;
    if (
      (ask.op === "sign-in" ||
        (pending.flow !== undefined && pending.flow === result.flowId)) &&
      ["failed", "succeeded", "cancelled"].includes(result.phase)
    ) {
      attempts.delete(id);
      if (result.phase === "failed") {
        reportToDeveloper(
          LIFE_STATE_DIR,
          providerDiagnosticOf(driver, "sign_in_failed"),
          pending.at
        );
      }
    }
  }
  return result;
}

async function performSetup(
  client: ProviderSetupClient,
  ask: Exclude<ProviderSetupAsk, AccountActAsk>,
  at: number
): Promise<ProviderRow[] | SignInStep> {
  const rows = async () => {
    const [config, usage] = await Promise.all([
      client.rpc("server.getConfig", {}),
      readT3Usage(client),
    ]);
    const parsed = Config.parse(config);
    setupDrivers.set(
      client,
      new Map(parsed.providers.map((p) => [p.instanceId, p.driver]))
    );
    observeUpdates(client, parsed);
    const catalog = await readT3Catalog({
      config: () => Promise.resolve(config),
    }).catch(() => []);
    // An install's progress is on T3's install stream: read for each instance that could be installed.
    const installs: Record<string, InstallState> = {};
    for (const p of parsed.providers) {
      if (p.enabled && p.installed === false && p.setup?.canInstall === true) {
        // A refused read leaves that row without its install's state, never the whole list.
        const state = InstallState.safeParse(
          await client
            .firstOf("provider.install.subscribe", {
              instanceId: p.instanceId,
            })
            .catch((error: unknown) => errorOf(error))
        );
        if (state.success) {
          installs[p.instanceId] = state.data;
        }
      }
    }
    return providerRowsOf(config, installs, usage, catalog);
  };
  switch (ask.op) {
    case "list":
      return await rows();
    case "enable":
    case "disable": {
      const { entry } = await readProvider(client, ask.instanceId);
      await client.rpc("server.updateSettings", {
        patch: {},
        providerInstanceMutation: {
          instance: { ...entry, enabled: ask.op === "enable" },
          instanceId: ask.instanceId,
          operation: "upsert",
        },
      });
      await client.rpc("server.refreshProviders", {
        instanceId: ask.instanceId,
      });
      return await rows();
    }
    case "sign-out":
      await client.rpc("provider.auth.logout", { instanceId: ask.instanceId });
      return await rows();
    case "add-account": {
      // Only where its row offers it; T3 builds it from the driver's own defaults (patch 0007), listed on and signed out.
      const current = await client.rpc("server.getConfig", {});
      if (
        !providerRowsOf(current).some(
          (r) => r.instanceId === ask.instanceId && r.canAddAccount
        )
      ) {
        throw new Error(`T3 offers no other account beside ${ask.instanceId}`);
      }
      await client.rpc("provider.addAccount", { instanceId: ask.instanceId });
      return await rows();
    }
    case "remove-account": {
      // Never a provider's own instance: T3 would only reset it to its defaults.
      const current = await client.rpc("server.getConfig", {});
      const parsed = Config.parse(current);
      if (
        !providerRowsOf(current).some(
          (r) => r.instanceId === ask.instanceId && r.canRemove
        )
      ) {
        throw new Error(`${ask.instanceId} is no added account`);
      }
      const currentBackup = ModelSelection.safeParse(
        parsed.settings?.fallbackModelSelection
      ).data;
      await client.rpc("server.updateSettings", {
        patch:
          currentBackup?.instanceId === ask.instanceId
            ? { fallbackModelSelection: null }
            : {},
        providerInstanceMutation: {
          instanceId: ask.instanceId,
          operation: "remove",
        },
      });
      return await rows();
    }
    case "set-backup":
    case "clear-backup": {
      const id = ask.op === "set-backup" ? ask.instanceId : undefined;
      let driver =
        id !== undefined
          ? (setupDrivers.get(client)?.get(id) ?? id)
          : undefined;
      try {
        let selection = null;
        if (ask.op === "set-backup") {
          const config = await client.rpc("server.getConfig", {});
          driver =
            Config.parse(config).providers.find(
              (p) => p.instanceId === ask.instanceId
            )?.driver ?? driver;
          selection = await requireT3Selection(
            { config: () => Promise.resolve(config) },
            {
              instanceId: ask.instanceId,
              model: ask.model,
              options: ask.options,
            }
          );
        }
        await client.rpc("server.updateSettings", {
          patch: { fallbackModelSelection: selection },
        });
      } catch (error) {
        // Privacy: only the failed backup change, never a later list refresh, goes to PostHog EU with consent.
        reportToDeveloper(
          LIFE_STATE_DIR,
          providerDiagnosticOf(driver, "backup_failed"),
          at
        );
        throw error;
      }
      return await rows();
    }
    case "update": {
      const { driver } = await readProvider(client, ask.instanceId);
      recordUpdate(client, ask.instanceId, at);
      // T3 runs the update to its end, often past a call's wait: the rows' `updateState` follows it, not this call.
      client
        .rpc("server.updateProvider", {
          instanceId: ask.instanceId,
          provider: driver,
        })
        .then((result) => {
          const config = Config.safeParse(result);
          if (config.success) observeUpdates(client, config.data);
        })
        .catch((error: unknown) => {
          // Its outcome is T3's `updateState` on the row; a wait outlived here is only noted.
          log("agent-service.runtime", {
            runtime: "t3",
            step: "provider-update",
            what: "t3.side_step_failed",
            ...errorOf(error),
          });
        });
      return await rows();
    }
    case "install":
      await client.rpc("provider.install.start", {
        instanceId: ask.instanceId,
      });
      return await rows();
    case "sign-in-state":
      return await readConsentedStep(
        client,
        ask.instanceId,
        await readAuthState(client, ask.instanceId)
      );
    case "sign-in": {
      // `server`: T3 on loopback catches the provider's callback itself, as T3's app asks of a local server.
      // T3 answers `starting`; the page or code comes on its auth stream, which the pages read every 3 s
      // (`sign-in-state`), never starting again.
      return await readConsentedStep(
        client,
        ask.instanceId,
        AuthState.parse(
          await client.rpc("provider.auth.start", {
            callbackMode: "server",
            instanceId: ask.instanceId,
          })
        )
      );
    }
    case "finish-sign-in":
      if (ask.values !== undefined) {
        if (ask.interactionId === undefined) {
          throw new Error(
            "finish-sign-in's typed values need the interactionId"
          );
        }
        return signInStepOf(
          await client.rpc("provider.auth.respond", {
            flowId: ask.flowId,
            instanceId: ask.instanceId,
            interactionId: ask.interactionId,
            response: { type: "credentials", values: ask.values },
          })
        );
      }
      if (ask.callback === undefined) {
        throw new Error(
          "finish-sign-in takes the pasted page or the typed values"
        );
      }
      return signInStepOf(
        await client.rpc("provider.auth.complete", {
          callbackUrl: ask.callback,
          flowId: ask.flowId,
          instanceId: ask.instanceId,
        })
      );
    case "cancel-sign-in":
      return signInStepOf(
        await client.rpc("provider.auth.cancel", {
          flowId: ask.flowId,
          instanceId: ask.instanceId,
        })
      );
    default:
      throw new Error("unknown provider setup ask");
  }
}

/** What T3 says when it refuses a call (its `ProviderSetupError`'s `detail`), else the failure as it came. Pure. */
function t3RefusalDetailOf(message: string): string {
  const detail = /"detail":"((?:[^"\\]|\\.)*)"/u.exec(message)?.[1];
  if (detail === undefined) {
    return message;
  }
  try {
    return z.string().parse(JSON.parse(`"${detail}"`));
  } catch {
    return detail;
  }
}
