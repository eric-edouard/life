import { z } from "zod";

import { log } from "../../../core/log";
import { errorOf } from "../../../core/log-line";

// The owner's provider setup on the embedded T3, from Life's setup pages (Mac and Windows) through the helper's
// `life agent-service providers` (the owner's direction of 19 Dec 2026: T3 owns provider setup, sign-in, installs,
// updates and the catalog; "Life should not have much idea of what a provider is"). Each ask is one of T3's own provider
// calls, as T3's app makes them (`apps/web/src/components/settings/` at the pin): its instances listed in T3's words,
// turned on or off (`server.updateSettings` with a `providerInstanceMutation`), signed in (`provider.auth.*`, the
// callback caught by T3 itself on loopback), signed out, updated (`server.updateProvider`), another account of its
// provider added (`provider.addAccount`, Life's T3 patch 0007) or an added one removed (the `remove` mutation, as T3's
// app deletes a non-default instance). No driver is named here:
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
]);
export type ProviderSetupAsk = z.infer<typeof ProviderSetupAsk>;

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
      .object({ latestVersionStatus: z.string().optional() })
      .loose()
      .nullish(),
    status: z.string(),
    unavailableReason: z.string().optional(),
    updateState: z
      .object({ message: z.string().nullable(), status: z.string() })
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
        providerInstances: z
          .record(z.string(), z.record(z.string(), z.unknown()))
          .optional(),
      })
      .loose()
      .optional(),
  })
  .loose();

/** One instance as the setup pages draw it: T3's words and what T3 says can be done with it now. */
export interface ProviderRow {
  /** The account it is signed in with, as T3 names it. */
  account?: string;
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
  const installMessage =
    install?.phase === "idle" ? undefined : install?.message;
  return (
    p.unavailableReason ?? p.updateState?.message ?? installMessage ?? p.message
  );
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

function providerRowOf(
  p: ProviderRecord,
  install: InstallState | undefined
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
    label: p.displayName ?? p.instanceId,
    ready: p.status === "ready",
    signedIn,
  };
  if (account !== undefined) {
    row.account = account;
  }
  if (note !== undefined) {
    row.note = note;
  }
  return row;
}

/**
 * T3's provider instances as the setup pages show them, in T3's order, with each install T3 runs (`installs`, by
 * instance). Pure.
 */
export function providerRowsOf(
  config: unknown,
  installs: Record<string, InstallState> = {}
): ProviderRow[] {
  return Config.parse(config).providers.map((p) =>
    providerRowOf(p, installs[p.instanceId])
  );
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

/** Runs `ask` on T3: the rows after a change, or the sign-in's step. */
export async function runProviderSetup(
  client: ProviderSetupClient,
  ask: ProviderSetupAsk
): Promise<ProviderRow[] | SignInStep> {
  const rows = async () => {
    const config = await client.rpc("server.getConfig", {});
    // An install's progress is on T3's install stream: read for each instance that could be installed.
    const installs: Record<string, InstallState> = {};
    for (const p of Config.parse(config).providers) {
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
    return providerRowsOf(config, installs);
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
    case "add-account":
      // Only where its row offers it; T3 builds it from the driver's own defaults (patch 0007), listed on and signed out.
      if (
        !(await rows()).some(
          (r) => r.instanceId === ask.instanceId && r.canAddAccount
        )
      ) {
        throw new Error(`T3 offers no other account beside ${ask.instanceId}`);
      }
      await client.rpc("provider.addAccount", { instanceId: ask.instanceId });
      return await rows();
    case "remove-account":
      // Never a provider's own instance: T3 would only reset it to its defaults.
      if (
        !(await rows()).some(
          (r) => r.instanceId === ask.instanceId && r.canRemove
        )
      ) {
        throw new Error(`${ask.instanceId} is no added account`);
      }
      await client.rpc("server.updateSettings", {
        patch: {},
        providerInstanceMutation: {
          instanceId: ask.instanceId,
          operation: "remove",
        },
      });
      return await rows();
    case "update": {
      const { driver } = await readProvider(client, ask.instanceId);
      // T3 runs the update to its end, often past a call's wait: the rows' `updateState` follows it, not this call.
      client
        .rpc("server.updateProvider", {
          instanceId: ask.instanceId,
          provider: driver,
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
export function t3RefusalDetailOf(message: string): string {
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
