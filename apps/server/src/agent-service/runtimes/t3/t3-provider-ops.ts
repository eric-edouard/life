import { isAgentDriverId } from "../../../core/agent-providers";
import { errorOf } from "../../../core/log-line";
import {
  selectionKeyOf,
  type ModelSelection,
} from "../../../core/model-selection";
import type { PrePromptRefusal } from "../../../wire/main-session-wire";
import type { Agent } from "../../contracts/contract";
import { PrePromptCancelled } from "../../contracts/contract";
import {
  readClassifiedT3Refusal,
  refreshAgentChoices,
  requireT3Selection,
  SelectionRefused,
} from "./t3-catalog";
import type { T3Client } from "./t3-client";
import { T3CallFailed } from "./t3-client";
import type { T3ProcessHost } from "./t3-process-host";
import { observed } from "./t3-process-host";
import type { AccountActDone } from "./t3-provider-account-acts";
import { runAccountAct } from "./t3-provider-account-acts";
import { runProviderSetup } from "./t3-provider-setup";
import type {
  ProviderRow,
  ProviderSetupAsk,
  SignInStep,
} from "./t3-provider-setup-view";
import { isAccountAct } from "./t3-provider-setup-view";
import { T3ServerRefused } from "./t3-server";
import { readT3Usage } from "./t3-usage";

const whyOf = (error: unknown) => errorOf(error).error;

/**
 * Why instance `id` can't run a turn now, classified (`readClassifiedT3Refusal`: absent, not ready, signed out, short
 * of a host hook, or T3 not on Life's settings); undefined when it may. A catalog T3 can't give refuses as
 * `check_unavailable`.
 */
export async function unlistedRefusal(
  client: T3Client,
  id: string
): Promise<{ detail: string; refusal: PrePromptRefusal } | undefined> {
  try {
    const classified = await readClassifiedT3Refusal(client, id);
    if (classified === undefined) {
      return undefined;
    }
    return {
      detail:
        classified.isSignIn === true
          ? classified.detail
          : `${id} isn't ready on the embedded T3: ${classified.detail}`,
      refusal: classified.refusal,
    };
  } catch (error) {
    if (error instanceof T3CallFailed) {
      return {
        detail: `the embedded T3 server gave no provider catalog: ${whyOf(error)}`,
        refusal: { reason: "check_unavailable" },
      };
    }
    throw error;
  }
}

/**
 * Agent `agent`'s selection as T3 runs it (`requireT3Selection`), else a refusal before the prompt with a fixed
 * classification. A refused selection is checked once more, its instance checked again by T3 first when still not
 * listed (T3 lists none as ready before its first check, and one may turn ready between two reads); nothing is picked
 * in its place. Only known T3 transport/catalog errors (`T3CallFailed`) map to resumable `check_unavailable`;
 * unexpected exceptions stay generic (`PrePromptCancelled` without a refusal).
 */
export async function checkSelection(client: T3Client, agent: Agent) {
  const check = () =>
    requireT3Selection(
      client,
      agent.selection,
      !!agent.pluginChat,
      !!agent.isolated
    );
  try {
    return await check().catch(async (firstError: unknown) => {
      if (!(firstError instanceof SelectionRefused)) {
        throw firstError;
      }
      if (
        (await unlistedRefusal(client, agent.selection.instanceId)) !==
        undefined
      ) {
        await client.refreshProvider(agent.selection.instanceId);
      }
      return await check();
    });
  } catch (error) {
    if (agent.isolated)
      throw new PrePromptCancelled(whyOf(error), {
        reason: "isolated_unavailable",
      });
    if (error instanceof SelectionRefused) {
      throw new PrePromptCancelled(whyOf(error), error.refusal);
    }
    if (error instanceof T3CallFailed) {
      throw new PrePromptCancelled(whyOf(error), {
        reason: "check_unavailable",
      });
    }
    throw new PrePromptCancelled(whyOf(error));
  }
}

/** Validate T3's suggested destination against Life's own subscription and tool restrictions. */
export async function selectionForTurn(
  client: T3Client,
  agent: Agent,
  projectId: string
): Promise<ModelSelection> {
  const primary = await checkSelection(client, agent);
  if (agent.isolated || !agent.recordBackup) return primary;
  const decision = await readT3Usage(client, { primary, projectId });
  const selected = decision?.selection;
  if (
    !selected ||
    !decision.limit ||
    !decision.backup ||
    selected.instanceId === primary.instanceId ||
    selectionKeyOf(selected) !== selectionKeyOf(decision.backup) ||
    (agent.recipients && !agent.recipients.includes(selected.instanceId))
  )
    return primary;
  const id = selected.instanceId;
  const setupProvider = isAgentDriverId(id) ? id : undefined;
  if (agent.selection.setupProvider && !setupProvider) return primary;
  try {
    return await requireT3Selection(client, {
      ...selected,
      ...(agent.selection.setupProvider && setupProvider
        ? { setupProvider }
        : {}),
    });
  } catch {
    return primary;
  }
}

export const refusalOn =
  (host: T3ProcessHost, instanceId: string) =>
  async (
    mode?: "interactive"
  ): Promise<{ detail: string; refusal: PrePromptRefusal } | undefined> => {
    let client: T3Client;
    try {
      ({ client } = await host.up());
    } catch (error) {
      // Only a known availability failure is resumable; anything else stays generic.
      if (
        !(error instanceof T3CallFailed || error instanceof T3ServerRefused)
      ) {
        throw error;
      }
      return {
        detail: `the embedded T3 server couldn't check ${instanceId}: ${errorOf(error).error}`,
        refusal: { reason: "check_unavailable" },
      };
    }
    try {
      const why = await unlistedRefusal(client, instanceId);
      // T3 may still be checking a cold provider. Only an interactive request can ask it to refresh.
      if (why !== undefined && mode === "interactive") {
        await client.refreshProvider(instanceId);
        return await unlistedRefusal(client, instanceId);
      }
      return why;
    } catch (error) {
      if (error instanceof T3CallFailed) {
        return {
          detail: `the embedded T3 server couldn't check ${instanceId}: ${errorOf(error).error}`,
          refusal: { reason: "check_unavailable" },
        };
      }
      throw error;
    }
  };

export async function runT3ProviderSetup(
  host: T3ProcessHost,
  ask: ProviderSetupAsk
): Promise<AccountActDone | ProviderRow[] | SignInStep> {
  if ("instanceId" in ask && ask.instanceId === "plugin-chat")
    throw new Error("Private chat provider.");
  const { client } = await host.up();
  if (isAccountAct(ask)) {
    // Unsure or done, his screens follow what T3 now holds.
    try {
      return await runAccountAct(client, ask);
    } finally {
      await refreshAgentChoices(client).catch(observed("choices"));
    }
  }
  const answer = await runProviderSetup(client, ask);
  // His picker follows what he just changed, not the next poll; a read changes nothing.
  if (
    ask.op !== "list" &&
    (ask.op !== "sign-in-state" ||
      (!Array.isArray(answer) && answer.phase === "succeeded"))
  ) {
    await refreshAgentChoices(client).catch(observed("choices"));
  }
  return answer;
}
