import { cachedNonBlockingState } from "../core/cached";
import { clock, MIN } from "../core/clock";
import { asDataOf } from "../core/data-tag";
import { isOwnLife } from "../core/platform";
import type { Settings } from "../core/settings";
import { settings } from "../core/settings";
import { integrationsNow } from "../host/integrations/integrations";
import type { Integration } from "../host/integrations/integrations";
import { hostPlatform } from "../host/platform/host-platform";
import { readAccessNow } from "../host/platform/mac-access";
import type { AccessStatuses } from "../memory/asks/access";
import { FIXED_MAC_STEPS } from "../wire/settings/mac-step-catalog";
import { settingDefinitionOf } from "../wire/settings/setting-definitions";

// What works on the owner's computer as a full turn starts (`AgentService.computerNow`): the screen, the connections that
// don't work, and the permissions and computer features that are off. Facts only; `prompts/host-access.vN.md` says how to read them.

/** How long a turn waits for the screen's state and the permissions, read side by side. */
const READ_WAIT_MS = 1000;

/** The connections that don't work, with when they were read: kept 5 minutes, a failed read 10 seconds, and never waited for. */
const connectionsNow = (read: () => Promise<Integration[]>) =>
  cachedNonBlockingState({
    fallback: null,
    key: "computer-now.connections",
    ms: 5 * MIN,
    read: async () => ({
      at: clock().toISOString(),
      notWorking: (await read())
        .filter(
          (i) =>
            i.isUnread === true ||
            i.state === "broken" ||
            i.state === "waiting_on_user"
        )
        .map(({ canReconnectFromPhone, name, state, why }) => ({
          name,
          state,
          why,
          // Setup on the computer refuses these (`openMacSetupStep`): they reconnect in his app.
          ...(canReconnectFromPhone === true
            ? { fixAt: "life://open?screen=settings/phone/messaging-networks" }
            : {}),
        })),
    }),
    retryNullAfter: 10_000,
  }).value;

const inTime = async <T>(read: () => Promise<T>): Promise<T | null> =>
  await Promise.race([
    read().catch(() => null),
    Bun.sleep(READ_WAIT_MS).then(() => null),
  ]);

/** The macOS permissions Life uses that are off; Photos and Contacts are never asked for (Full Disk Access covers them). Pure. */
const permissionsOffOf = ({ statuses }: AccessStatuses) => [
  ...FIXED_MAC_STEPS.flatMap(({ caption, id, label, permission }) => {
    if (
      permission === undefined ||
      permission === "photos" ||
      permission === "contacts" ||
      statuses[permission] === "done"
    ) {
      return [];
    }
    const status = statuses[permission] ?? "unknown";
    return [{ gives: caption, name: label, openStep: id, status }];
  }),
  // No step opens it. macOS also says `missing` while Messages is closed, so only a refusal is known.
  ...(statuses.automation === "done"
    ? []
    : [
        {
          allowAt: "System Settings, Privacy & Security, Automation",
          gives: "React, reply, edit and unsend in Messages",
          name: "Automation of Messages",
          status: statuses.automation === "refused" ? "refused" : "unknown",
        },
      ]),
];

/** The computer's own features the owner can turn on, while they are off. Pure. */
const featuresOffOf = (
  { host, screen }: Pick<Settings, "host" | "screen">,
  unlocksFromPhone: boolean
) =>
  [
    { isOn: host?.screenOnPhone, key: "host.screenOnPhone" },
    { isOn: screen?.remembersWords, key: "screen.remembersWords" },
    ...(unlocksFromPhone
      ? [{ isOn: host?.unlockFromPhone, key: "host.unlockFromPhone" }]
      : []),
  ]
    .filter(({ isOn }) => isOn !== true)
    .map(({ key }) => ({
      name: settingDefinitionOf(key)?.label ?? key,
      setting: key,
    }));

const screenNow = async (readIsLocked: () => Promise<boolean | null>) => {
  const isLocked = await inTime(readIsLocked);
  return isLocked === null ? "unknown" : isLocked ? "locked" : "unlocked";
};

/** The `computer_now` block a full turn's message carries; none on a second Life, whose owner's computer this isn't. Never throws. */
export async function readComputerNow({
  isOwn = isOwnLife(),
  platform = hostPlatform,
  readAccess = readAccessNow,
  readIntegrations = () => integrationsNow(),
  readSettings = settings,
}: {
  isOwn?: boolean;
  platform?: Pick<
    typeof hostPlatform,
    "asksFullDiskAccess" | "readIsLocked" | "unlocksFromPhone"
  >;
  readAccess?: () => Promise<AccessStatuses>;
  readIntegrations?: () => Promise<Integration[]>;
  readSettings?: () => Pick<Settings, "host" | "screen">;
} = {}): Promise<string | undefined> {
  if (!isOwn) {
    return undefined;
  }
  const connections = connectionsNow(readIntegrations);
  const [screen, access] = await Promise.all([
    screenNow(platform.readIsLocked),
    platform.asksFullDiskAccess ? inTime(readAccess) : undefined,
  ]);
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
      ...(access === undefined
        ? {}
        : {
            permissionsOff:
              access === null ? "not checked" : permissionsOffOf(access),
          }),
      featuresOff: featuresOffOf(readSettings(), platform.unlocksFromPhone),
      connectionsNotWorking: connections?.notWorking ?? "not checked yet",
      connectionsCheckedAt: connections?.at,
    })
  );
}
