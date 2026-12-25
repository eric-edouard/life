import { z } from "zod";

import type { AccountPlanUsage } from "../../../agent-service-reads/agent-choices";
import { realTime } from "../../../core/clock";
import { log } from "../../../core/log";
import { errorOf } from "../../../core/log-line";
import { notDone } from "../../../core/refused";
import { planUsagesOf } from "./t3-catalog";
import { T3CallFailed } from "./t3-client";
import type {
  AccountActAsk,
  ProviderSetupClient,
} from "./t3-provider-setup-view";
import { Config } from "./t3-provider-setup-view";

// Confirmed one-shot acts on a T3 provider account's plan: spending a saved reset and allowing usage access.

/** T3's provider `instanceId`: its driver and its stored entry (the default instance's `{ driver }` when none). */
export async function readProvider(
  client: ProviderSetupClient,
  instanceId: string
) {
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
