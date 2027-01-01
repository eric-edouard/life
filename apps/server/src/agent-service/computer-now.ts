import { cachedNonBlockingState } from "../core/cached";
import { clock, MIN } from "../core/clock";
import { asDataOf } from "../core/data-tag";
import { isOwnLife } from "../core/platform";
import { integrationsNow } from "../host/integrations/integrations";
import type { Integration } from "../host/integrations/integrations";
import { hostPlatform } from "../host/platform/host-platform";
import { settingsPage } from "../memory/units/sources";

// What works on the owner's computer as a full turn starts (`AgentService.computerNow`): the screen and the connections that
// don't work. Facts only; `prompts/host-access.vN.md` says how to read them.

/** How long a turn waits for the screen's state. */
const SCREEN_WAIT_MS = 1000;

/** The connections that don't work, with when they were read: kept 5 minutes, a failed read 10 seconds, and never waited for. */
const connectionsNow = (read: () => Promise<Integration[]>) =>
  cachedNonBlockingState({
    fallback: null,
    key: "computer-now.connections",
    ms: 5 * MIN,
    read: async () => ({
      at: clock().toISOString(),
      notWorking: (await read())
        .filter((i) => i.state === "broken" || i.state === "waiting_on_user")
        .map(({ canReconnectFromPhone, name, state, why }) => ({
          name,
          state,
          why,
          // Setup on the computer refuses these (`openMacSetupStep`): they reconnect in his app.
          ...(canReconnectFromPhone === true
            ? { fixAt: settingsPage("phone/messaging-networks") }
            : {}),
        })),
    }),
    retryNullAfter: 10_000,
  }).value;

const screenNow = async (readIsLocked: () => Promise<boolean | null>) => {
  const isLocked = await Promise.race([
    readIsLocked().catch(() => null),
    Bun.sleep(SCREEN_WAIT_MS).then(() => null),
  ]);
  return isLocked === null ? "unknown" : isLocked ? "locked" : "unlocked";
};

/** The `computer_now` block a full turn's message carries; none on a second Life, whose owner's computer this isn't. Never throws. */
export async function readComputerNow({
  isOwn = isOwnLife(),
  platform = hostPlatform,
  readIntegrations = () => integrationsNow(),
}: {
  isOwn?: boolean;
  platform?: Pick<typeof hostPlatform, "readIsLocked" | "unlocksFromPhone">;
  readIntegrations?: () => Promise<Integration[]>;
} = {}): Promise<string | undefined> {
  if (!isOwn) {
    return undefined;
  }
  const connections = connectionsNow(readIntegrations);
  const screen = await screenNow(platform.readIsLocked);
  return asDataOf(
    "computer_now",
    JSON.stringify({
      screen,
      ...(screen === "unlocked"
        ? {}
        : {
            unlock: platform.unlocksFromPhone
              ? "ask_owner_to_unlock_host"
              : "only at the computer",
          }),
      connectionsNotWorking: connections?.notWorking ?? "not checked yet",
      connectionsCheckedAt: connections?.at,
    })
  );
}
