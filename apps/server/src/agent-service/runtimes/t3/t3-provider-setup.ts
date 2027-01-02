import type { z } from "zod";

import { clock } from "../../../core/clock";
import {
  providerDiagnosticOf,
  reportToDeveloper,
} from "../../../core/developer-reporting";
import { log } from "../../../core/log";
import { errorOf } from "../../../core/log-line";
import { ModelSelection } from "../../../core/model-selection";
import { LIFE_STATE_DIR } from "../../../core/paths";
import { readT3Catalog, requireT3Selection } from "./t3-catalog";
import { readProvider } from "./t3-provider-account-acts";
import type {
  AccountActAsk,
  ProviderRow,
  ProviderSetupAsk,
  ProviderSetupClient,
  SignInStep,
} from "./t3-provider-setup-view";
import {
  AuthState,
  Config,
  InstallState,
  providerRowsOf,
  signInStepOf,
} from "./t3-provider-setup-view";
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
  if (accepted.flowId !== state.flowId) return { phase: "cancelled" };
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
    case "sign-in-state": {
      const state = await readAuthState(client, ask.instanceId);
      // Reading the page can also accept a browser interaction. Check before doing either.
      if (ask.flowId !== undefined && state.flowId !== ask.flowId) {
        return { phase: "cancelled" };
      }
      return await readConsentedStep(client, ask.instanceId, state);
    }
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
