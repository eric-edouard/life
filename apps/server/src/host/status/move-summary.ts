import { statSync } from "node:fs";

import { clock, HOUR, MIN } from "../../core/clock";
import { hasLiveVoiceKey } from "../../core/live-voice-providers";
import { readOpenRouterKey, SECRETS } from "../../core/secret";
import { readCredits } from "../../models/runtime-auth";
import {
  readHeldAddress,
  readMoveUsed,
  readPairedAppIds,
} from "../backups/move-handoff";
import type {
  HandoffPart,
  MoveReceipt,
  MoveUsed,
  OnePasswordAnswer,
  SignInAnswer,
} from "../backups/move-receipt";
import {
  readMoveReceipt,
  readOnePasswordAnswer,
  writeOnePasswordAnswer,
} from "../backups/move-receipt";
import type { Integration } from "../integrations/integrations";
import { integrationsNow } from "../integrations/integrations";
import {
  checkOnePasswordSignIn,
  readOnePasswordStatus,
} from "../site-sign-in/one-password-vault";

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

/** A plugin installed here: its files and its switch came with the backup, its keys didn't. */
export interface MovedPlugin {
  id: string;
  /** Switched on and allowed: one that is off needs no key. */
  isOn: boolean;
  isStarted: boolean;
  /** The keys it is given; it never sees another. */
  keys: readonly string[];
}

/** What works here now, beside the integrations. */
export interface MoveChecks {
  address: string | undefined;
  /** The apps paired here, each by its pairing. */
  apps: readonly string[];
  hasLiveVoiceKey: boolean;
  isAddressWaiting: boolean;
  /** What 1Password answered to the sign-in saved here; refused without one, or without its tool. */
  onePassword: SignInAnswer;
  /** What OpenRouter answered to the key saved here; refused without one. */
  openRouter: SignInAnswer;
  plugins: readonly MovedPlugin[];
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
  if (failed.includes("liveVoice")) {
    lines.push({
      id: "liveVoice",
      name: "Live voice",
      state: stateOf(now.hasLiveVoiceKey),
    });
  }
  if (failed.includes("openrouter")) {
    lines.push({
      act: "Sign in",
      id: "openrouter",
      name: "OpenRouter",
      state:
        now.openRouter === "unknown"
          ? "unknown"
          : stateOf(now.openRouter === "works"),
      step: "agents",
    });
  }
  return lines;
}

/** The plugins' line: only a plugin can try its own keys, so those the old computer held are here, and it starts. */
function pluginLinesOf(
  held: readonly string[],
  { plugins, used }: MoveChecks
): MoveLine[] {
  const needed = held.flatMap((name) => {
    const [id = "", key = ""] = name.split("/");
    const plugin = plugins.find((p) => p.id === id);
    return plugin && !(plugin.isOn && plugin.keys.includes(key))
      ? []
      : [plugin?.isStarted === true && used.plugins.includes(name)];
  });
  return needed.length === 0
    ? []
    : [
        {
          id: "plugins",
          name: "Plugins",
          state: needed.every(Boolean) ? "done" : "todo",
        },
      ];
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
            state:
              now.onePassword === "unknown"
                ? ("unknown" as const)
                : isDone(now.onePassword === "works"),
          },
        ]
      : []),
    ...pluginLinesOf(used.plugins, now),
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

/** Whether 1Password's answer still stands: for the same sign-in, an hour, or 5 minutes when it wasn't a yes. Pure. */
export const isAnswerFresh = (
  answer: OnePasswordAnswer | undefined,
  savedAt: number,
  now: number
): answer is OnePasswordAnswer =>
  answer !== undefined &&
  answer.savedAt === savedAt &&
  now - answer.askedAt < (answer.state === "works" ? HOUR : 5 * MIN);

/** 1Password asked once an hour at most while it works: the list is read every few seconds, each time by a new process. */
async function askOnePassword(): Promise<SignInAnswer> {
  if (!(await readOnePasswordStatus()).opSupported) {
    return "refused";
  }
  // Disconnected meanwhile.
  const savedAt = statSync(SECRETS.onePassword, {
    throwIfNoEntry: false,
  })?.mtimeMs;
  if (savedAt === undefined) {
    return "refused";
  }
  const now = clock().getTime();
  const last = readOnePasswordAnswer();
  if (isAnswerFresh(last, savedAt, now)) {
    return last.state;
  }
  const state = await checkOnePasswordSignIn();
  // Done clicked meanwhile: nothing is kept.
  if (readMoveReceipt() !== null) {
    writeOnePasswordAnswer({ askedAt: now, savedAt, state });
  }
  return state;
}

/** Privacy: the key alone goes to OpenRouter (SECURITY.md, "What leaves the Mac"), only while the list shows its line. */
async function askOpenRouter(): Promise<SignInAnswer> {
  const key = readOpenRouterKey();
  if (key === undefined) {
    return "refused";
  }
  const answer = await readCredits(key);
  return answer.isKeyRefused === true
    ? "refused"
    : answer.isUnread === true
      ? "unknown"
      : "works";
}

/** The move's list as it stands, with the plugins here; null when no move is left to finish. */
export async function readMoveSummary(
  plugins: readonly MovedPlugin[]
): Promise<MoveSummary | null> {
  const receipt = readMoveReceipt();
  if (receipt === null) {
    return null;
  }
  const held = readHeldAddress();
  const used = readMoveUsed();
  const [rows, onePassword, openRouter] = await Promise.all([
    integrationsNow(),
    receipt.used?.onePassword === true && used.onePassword
      ? askOnePassword()
      : ("refused" as const),
    receipt.failed.includes("openrouter")
      ? askOpenRouter()
      : ("refused" as const),
  ]);
  return moveSummaryOf(receipt, rows, {
    address: held.address,
    apps: readPairedAppIds(),
    hasLiveVoiceKey: hasLiveVoiceKey(),
    isAddressWaiting: held.isWaiting,
    onePassword,
    openRouter,
    plugins,
    used,
  });
}
