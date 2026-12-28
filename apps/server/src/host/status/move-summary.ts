import { readOpenRouterKey } from "../../core/secret";
import {
  readHeldAddress,
  readMoveUsed,
  readPairedAppIds,
} from "../backups/move-handoff";
import type {
  HandoffPart,
  MoveReceipt,
  MoveUsed,
} from "../backups/move-receipt";
import { readMoveReceipt } from "../backups/move-receipt";
import type { Integration } from "../integrations/integrations";
import { integrationsNow } from "../integrations/integrations";
import { readOnePasswordStatus } from "../site-sign-in/one-password-vault";

// What a move brought here and what is left to reconnect, read each time it is shown, for the Mac's and Windows' setup
// alike: a line ticks only when its thing works here now. The Mac adds its own permissions, which only Life.app can read.

/** `failed`: it was carried and didn't make it. `unknown`: nothing here can tell, and it is said. */
export type MoveLineState = "done" | "failed" | "todo" | "unknown";

/** One thing the person used on the old computer. */
export interface MoveLine {
  /** What its button says, with the setup page (`step`) that does it. None: it is done on the phone, or in Terminal for plugins. */
  act?: string;
  id: string;
  /** Life can't be sure the old computer used it, or it can do without: said, but "Done" never waits for it. */
  isOptional?: boolean;
  name: string;
  state: MoveLineState;
  step?: "address" | "agents" | "ai" | "messaging" | "pair" | "sources";
}

export interface MoveSummary {
  /** What came with it, as one sentence. */
  brought: string;
  lines: MoveLine[];
}

/** What works here now, beside the integrations. */
export interface MoveChecks {
  address: string | undefined;
  /** The apps paired here, each by its pairing. */
  apps: readonly string[];
  /** 1Password's own tool, without which its sign-in does nothing. */
  hasOnePasswordTool: boolean;
  hasOpenRouterKey: boolean;
  isAddressWaiting: boolean;
  /** What this computer is signed in to, read as the old one's was. */
  used: MoveUsed;
}

type Row = Pick<Integration, "group" | "id" | "name" | "setup" | "state">;

/** A messaging app's messages came with the backup, so only its link says whether it works here. */
const networkStateOf = ({ setup }: Row): MoveLineState =>
  setup === "connected" ? "done" : setup === "unknown" ? "unknown" : "todo";

const integrationStateOf = ({ state }: Row): MoveLineState =>
  state === "working" ? "done" : state === "connecting" ? "unknown" : "todo";

const integrationLinesOf = (rows: readonly Row[]): MoveLine[] =>
  rows.flatMap((row): MoveLine[] => {
    if (row.state === "off") {
      return [];
    }
    const base = { id: row.id, name: row.name };
    if (row.group === "messaging") {
      return [
        { ...base, act: "Link", state: networkStateOf(row), step: "messaging" },
      ];
    }
    if (row.id === "google" || row.id === "ai") {
      return [
        {
          ...base,
          act: "Sign in",
          state: integrationStateOf(row),
          step: row.id === "ai" ? "ai" : "sources",
        },
      ];
    }
    return [];
  });

/** What was carried and didn't make it, and an address on its way: ticked once it works here. The rest needs no line. */
function carriedLinesOf(receipt: MoveReceipt, now: MoveChecks): MoveLine[] {
  const failed: readonly HandoffPart[] =
    receipt.handoff === "unreadable" ? ["address", "apps"] : receipt.failed;
  // What this computer already had says nothing of what was lost, until something new takes its place.
  const hasAddress =
    now.address !== undefined &&
    (now.address === receipt.address || now.address !== receipt.had.address);
  // What a handoff no one can read held is a guess.
  const guess = receipt.handoff === "unreadable" ? { isOptional: true } : {};
  const stateOf = (isHere: boolean): MoveLineState =>
    isHere ? "done" : "failed";
  const lines: MoveLine[] = [];
  if (failed.includes("address") || receipt.address !== undefined) {
    // The relay hands it over within minutes; refused, nothing waits any more, and one chosen instead does as well.
    const isOnItsWay = !hasAddress && now.isAddressWaiting;
    lines.push({
      act: "Choose",
      id: "address",
      // An address already here works, and one he chose can't be changed.
      ...(now.address === undefined || isOnItsWay
        ? guess
        : { isOptional: true }),
      name: "Web address",
      state: isOnItsWay ? "unknown" : stateOf(hasAddress),
      step: "address",
    });
  }
  if (failed.includes("apps")) {
    lines.push({
      act: "Pair",
      id: "apps",
      ...guess,
      name: "Paired apps",
      state: stateOf(now.apps.some((id) => !receipt.had.apps.includes(id))),
      step: "pair",
    });
  }
  if (failed.includes("openrouter")) {
    lines.push({
      act: "Sign in",
      id: "openrouter",
      name: "OpenRouter",
      state: stateOf(now.hasOpenRouterKey),
      step: "agents",
    });
  }
  return lines;
}

/** What only the old computer could tell was used. Signed in again from the phone, but for the phone itself and plugins, whose keys only a command sets. */
function usedLinesOf(receipt: MoveReceipt, now: MoveChecks): MoveLine[] {
  const { used } = receipt;
  const isDone = (is: boolean): MoveLineState => (is ? "done" : "todo");
  const phone: MoveLine = {
    act: "Pair",
    id: "phone",
    name: "Your phone",
    state: isDone(now.used.phone),
    step: "pair",
  };
  if (!used) {
    return [
      { ...phone, isOptional: true },
      {
        id: "others",
        isOptional: true,
        name: "1Password, plugins and Connected Lives",
        state: "unknown",
      },
    ];
  }
  return [
    ...(used.phone ? [phone] : []),
    ...(used.onePassword
      ? [
          {
            id: "one_password",
            name: "1Password",
            state: isDone(now.used.onePassword && now.hasOnePasswordTool),
          },
        ]
      : []),
    ...(used.plugins.length > 0
      ? [
          {
            id: "plugins",
            name: "Plugins",
            state: isDone(
              used.plugins.every((id) => now.used.plugins.includes(id))
            ),
          },
        ]
      : []),
    ...(used.connectedLives
      ? [
          {
            id: "connected_lives",
            name: "Connected Lives",
            state: isDone(now.used.connectedLives),
          },
        ]
      : []),
  ];
}

/** The list, from what the move left and what works now. Pure. */
export const moveSummaryOf = (
  receipt: MoveReceipt,
  rows: readonly Row[],
  now: MoveChecks
): MoveSummary => ({
  brought: receipt.voice
    ? "Memory, messages and recordings came with it."
    : "Memory and messages came with it.",
  lines: [
    ...carriedLinesOf(receipt, now),
    ...integrationLinesOf(rows),
    ...usedLinesOf(receipt, now),
  ],
});

/** The move's list as it stands; null when no move is left to finish. */
export async function readMoveSummary(): Promise<MoveSummary | null> {
  const receipt = readMoveReceipt();
  if (receipt === null) {
    return null;
  }
  const held = readHeldAddress();
  const used = readMoveUsed();
  return moveSummaryOf(receipt, await integrationsNow(), {
    address: held.address,
    apps: readPairedAppIds(),
    // The tool alone, on this computer: asking 1Password at each read would use up its daily limit.
    hasOnePasswordTool:
      used.onePassword && (await readOnePasswordStatus()).opSupported,
    hasOpenRouterKey: readOpenRouterKey() !== undefined,
    isAddressWaiting: held.isWaiting,
    used,
  });
}
