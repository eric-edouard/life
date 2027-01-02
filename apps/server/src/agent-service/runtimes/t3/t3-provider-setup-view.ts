import { z } from "zod";

import {
  accountNameOf,
  modelLabelerOf,
  type UsageWindow,
} from "../../../agent-service-reads/agent-choices";
import { MIN, realTime } from "../../../core/clock";
import { ModelSelection, SelectionOption } from "../../../core/model-selection";
import type { T3Catalog } from "./t3-catalog";

// Pure wire schemas and row/step projections for the owner's provider setup on the embedded T3.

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
      "sign-out",
      "update",
    ]),
  }),
  z.strictObject({
    // The phone follows only the flow it started, once T3 has assigned it an id.
    flowId: z.string().min(1).optional(),
    instanceId: z.string().min(1),
    op: z.literal("sign-in-state"),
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

export const Config = z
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
interface BackupModelOption {
  id: string;
  isDefault?: boolean;
  name: string;
}

/** Safe read-only usage and backup snapshot from T3 (`readT3Usage`). */
interface ProviderUsageSnapshot {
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
export const InstallState = z
  .object({ message: z.string().nullable(), phase: z.string() })
  .loose();
export type InstallState = z.infer<typeof InstallState>;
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
  return parsed.providers
    .filter((p) => p.instanceId !== "plugin-chat")
    .map((p) => {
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

export const AuthState = z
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
