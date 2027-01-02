import type { AgentChoices } from "../../agent-service-reads/agent-choices";
import type { Engine } from "../../core/engine";
import { isOn } from "../../core/outputs";
import type { Settings } from "../../core/settings";
import { SOURCES } from "../../memory/units/sources";
import type { OverviewAction, OverviewControl } from "../../wire/overview";
import type { SettingChange } from "../../wire/settings/setting-definitions";
import type { readConnectedApps } from "../connector/oauth-store";
import type {
  HostPlatform,
  PowerNow,
} from "../platform/host-platform-contract";
import { isPluggedInOnly, liveSleepOf } from "../platform/never-sleep";
import { countWordsOf } from "./overview-words";

/** What a choice does: saves settings, ends an app's access, or opens what has to be done first. */
export type OverviewControlAct =
  | { does: OverviewAction }
  | { revokes: readonly string[] }
  | {
      /** The permission macOS is asked for once it is saved, while it is missing. */
      asks?: "screen_recording";
      saves: readonly SettingChange[];
    };

export type OverviewControlConfirm =
  OverviewControl["choices"][number]["confirm"];

export interface OverviewControlChoice {
  act: OverviewControlAct;
  confirm: OverviewControlConfirm;
  id: string;
  label: string;
}

export type BuiltOverviewControl = Omit<OverviewControl, "choices"> & {
  choices: readonly OverviewControlChoice[];
};

/** What the controls are made from. A read that failed is absent, and what it decides is left out. */
export interface ControlsRead {
  apps?: ReturnType<typeof readConnectedApps>;
  catalog?: AgentChoices;
  /** The engines set up here (`readReadyEngines`). */
  engines?: readonly Engine[];
  host: Pick<HostPlatform, "computerWord">;
  /** Whether macOS lets Life see the screen; always so on Windows. */
  isScreenAllowed?: boolean;
  /** With whose hold keeps it awake, where that was read. */
  power?: PowerNow & { isHeldByLife?: boolean };
  /** The windows Life read on the screen today. */
  screenWindows?: number;
  settings: Settings;
  /** The language this PC can't read the screen in, named in English. */
  unreadLanguage?: string;
}

export const controlPageAction = (id: string): OverviewAction => ({
  kind: "page",
  page: id,
});

export const saveControlSetting = (
  key: string,
  value: unknown
): OverviewControlAct => ({
  saves: [{ key, value }],
});

export const plainControl = (
  control: Omit<BuiltOverviewControl, "detail" | "fix"> &
    Partial<Pick<BuiltOverviewControl, "detail">>
): BuiltOverviewControl => ({
  detail: null,
  fix: null,
  ...control,
});

/** A list with `name` in it or out of it, whatever it holds by then. */
export const withControlListName =
  (name: string, isIn: boolean) => (now: unknown) => {
    const list: unknown[] = Array.isArray(now) ? now : [];
    return isIn
      ? [...new Set([...list, name])]
      : list.filter((one) => one !== name);
  };

/** Where a moveable source (`photos` or `screen-words`) is collected when a helper Mac is paired. */
export function collectOnControlOf(
  { host, settings: now }: Pick<ControlsRead, "host" | "settings">,
  target: "photos" | "screen-words",
  satelliteName = "Helper Mac"
): BuiltOverviewControl {
  const isMac = host.computerWord === "Mac";
  const isPhotos = target === "photos";
  const current = isPhotos
    ? now.photos?.source === "satellite"
      ? "satellite"
      : "local"
    : now.screen?.source === "satellite"
      ? "satellite"
      : "local";
  const localLabel = isMac ? "This Mac" : "This PC";
  const localChoice: OverviewControlChoice | null =
    isPhotos && !isMac
      ? null
      : {
          act: isPhotos
            ? saveControlSetting("photos.source", "local")
            : {
                ...(now.screen?.remembersWords === true && isMac
                  ? { asks: "screen_recording" as const }
                  : {}),
                saves: [{ key: "screen.source", value: "local" }],
              },
          confirm: null,
          id: "local",
          label: localLabel,
        };
  const photosName = SOURCES.find((d) => d.photos !== undefined)?.name;
  const satelliteChoice: OverviewControlChoice = {
    act: isPhotos
      ? {
          saves: [
            { key: "photos.source", value: "satellite" },
            ...(photosName === undefined || now.sources.includes(photosName)
              ? []
              : [
                  {
                    key: "sources",
                    value: withControlListName(photosName, true),
                  },
                ]),
          ],
        }
      : {
          saves: [
            { key: "screen.source", value: "satellite" },
            ...(now.screen?.remembersWords === true
              ? []
              : [{ key: "screen.remembersWords", value: true }]),
          ],
        },
    confirm: null,
    id: "satellite",
    label: satelliteName,
  };
  return {
    choices: [...(localChoice === null ? [] : [localChoice]), satelliteChoice],
    detail:
      isPhotos && !isMac
        ? "Photos can only be read on a Mac. What Life already has stays."
        : current === "satellite"
          ? isPhotos
            ? `${satelliteName} reads its Photos library and sends descriptions here. What Life already has stays.`
            : `The words in the window you use on ${satelliteName}. What Life already has stays.`
          : isPhotos
            ? "This Mac reads its own Photos library. What Life already has stays."
            : `The words in the window you use on ${localLabel.toLowerCase()}. What Life already has stays.`,
    fix: null,
    id: `collect-on:${target}`,
    label: "Collect on",
    look: "pills",
    now: isPhotos && !isMac && current === "local" ? null : current,
  };
}

/** What is on but shown nothing until macOS allows Screen Recording. */
const screenSeenOf = (
  isScreenAllowed: boolean | undefined,
  isOnScreen: boolean,
  detail: string
) =>
  isOnScreen && isScreenAllowed === false
    ? {
        detail: "Needs Screen Recording",
        fix: {
          does: {
            kind: "permission",
            permission: "screen_recording",
          } as const,
          words: "Allow",
        },
      }
    : { detail };

export function switchControlOf({
  asks,
  confirm = null,
  fix = null,
  isOn: isSwitchOn,
  key,
  offConfirm = null,
  ...words
}: Pick<BuiltOverviewControl, "id" | "label"> &
  Partial<Pick<BuiltOverviewControl, "detail" | "fix">> & {
    asks?: "screen_recording";
    confirm?: OverviewControlConfirm;
    isOn: boolean;
    key: string;
    offConfirm?: OverviewControlConfirm;
  }): BuiltOverviewControl {
  return {
    detail: null,
    ...words,
    choices: [
      {
        act: { saves: [{ key, value: true }], ...(asks && { asks }) },
        confirm,
        id: "on",
        label: "On",
      },
      {
        act: saveControlSetting(key, false),
        confirm: offConfirm,
        id: "off",
        label: "Off",
      },
    ],
    fix,
    look: "switch",
    now: isSwitchOn ? "on" : "off",
  };
}

/** Remember the screen switch (used both on This computer and the promoted Remember the screen map row). */
export function screenWordsControlOf(r: ControlsRead): BuiltOverviewControl {
  const { isScreenAllowed, screenWindows, settings: now, unreadLanguage } = r;
  const readsScreen = now.screen?.remembersWords === true;
  const readsScreenLocally = readsScreen && now.screen?.source !== "satellite";
  return switchControlOf({
    ...(now.screen?.source === "satellite"
      ? {}
      : { asks: "screen_recording" as const }),
    confirm: {
      button: "Turn on",
      title: "Remember what’s on your screen?",
      words:
        "Life keeps the words in the window you use, never pictures. They stay on this Mac, and only your AI reads them, to answer you.",
    },
    id: "screen-words",
    isOn: readsScreen,
    key: "screen.remembersWords",
    label: "Remember the screen",
    ...(readsScreenLocally && unreadLanguage !== undefined
      ? {
          detail: `Needs text reading for ${unreadLanguage}`,
          fix: { does: controlPageAction("computer_screen"), words: "Fix" },
        }
      : screenSeenOf(
          isScreenAllowed,
          readsScreenLocally,
          readsScreen && screenWindows !== undefined
            ? screenWindows === 0
              ? "Nothing yet today"
              : `${countWordsOf(screenWindows, "window")} today`
            : "Find anything you saw on it"
        )),
  });
}

// ── sources ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Whether Life reads a source, and whether memory shows it: the phone's three choices, over the same two lists. */
export function sourceControlOf(
  { settings: now }: Pick<ControlsRead, "settings">,
  { id, name }: { id: string; name: string }
): BuiltOverviewControl {
  const isSourceOn = now.sources.some((s) => s === id);
  const isHidden = now.memory?.hiddenSources?.some((s) => s === id) === true;
  const reads = { key: "sources", value: withControlListName(id, true) };
  const hides = (is: boolean) => ({
    key: "memory.hiddenSources",
    value: withControlListName(id, is),
  });
  return {
    choices: [
      {
        act: {
          saves: [
            ...(isSourceOn ? [] : [reads]),
            ...(isHidden ? [hides(false)] : []),
          ],
        },
        confirm: isSourceOn
          ? isHidden
            ? {
                button: "Show in memory",
                title: `Show ${name} in memory?`,
                words: `Everything Life read from ${name} comes back into your days, search, people and matters.`,
              }
            : null
          : {
              button: "Turn on",
              title: `Turn on ${name}?`,
              words: isHidden
                ? "Life reads it again. Everything it saved before comes back into your memory."
                : "Life reads it again and remembers what matters.",
            },
        id: "shown",
        label: "In memory",
      },
      {
        act: {
          saves: [
            ...(isHidden ? [] : [hides(true)]),
            ...(isSourceOn ? [] : [reads]),
          ],
        },
        confirm: isHidden
          ? isSourceOn
            ? null
            : {
                button: "Turn on",
                title: `Turn on ${name}, hidden?`,
                words: "Life saves it again, but leaves it out of your memory.",
              }
          : {
              button: "Hide from memory",
              title: `Hide ${name} from memory?`,
              words:
                "Your days, search, people and matters leave it out. Life keeps what it has, so you can show it again at once. Summaries about people and projects may still mention it.",
            },
        id: "hidden",
        label: "Hidden",
      },
      {
        act: {
          saves: isSourceOn
            ? [{ key: "sources", value: withControlListName(id, false) }]
            : [],
        },
        confirm: null,
        id: "off",
        label: "Off",
      },
    ],
    detail: isSourceOn
      ? isHidden
        ? "Life keeps saving it, but leaves it out of your memory."
        : "Life reads it and remembers what matters."
      : isHidden
        ? "Life doesn’t read it. What it already knows stays hidden."
        : "Life doesn’t read it. What it already knows stays.",
    fix: null,
    id: `source:${id}`,
    label: "Memory",
    look: "pills",
    now: isSourceOn ? (isHidden ? "hidden" : "shown") : "off",
  };
}

// ── this computer ─────────────────────────────────────────────────────────────────────────────────────────────────────

function sleepOf({
  power,
  settings: now,
}: ControlsRead): BuiltOverviewControl[] {
  // Unread, what holds now can't be said, nor what choosing Never needs.
  if (!power) {
    return [];
  }
  const isNever = now.host?.neverSleep !== false;
  const hasAgents = isOn("agentService");
  const isKept = hasAgents && now.agentService?.keepAwake !== false;
  const pluggedIn = isPluggedInOnly(power, now.host?.pluggedInOnly);
  const state = liveSleepOf(isNever, power, now.host?.pluggedInOnly);
  const setTo = (never: boolean, keeps?: boolean): OverviewControlAct => ({
    saves: [
      ...(isNever === never ? [] : [{ key: "host.neverSleep", value: never }]),
      ...(keeps === undefined || keeps === isKept
        ? []
        : [{ key: "agentService.keepAwake", value: keeps }]),
    ],
  });
  const lets: OverviewControlConfirm = isNever
    ? {
        button: "Let it sleep",
        title: "Let this Mac sleep?",
        words:
          "While it sleeps, your phone and your agents can’t reach Life, and Life reads nothing new.",
      }
    : null;
  const why = {
    battery: "The battery is low, so it can sleep for now.",
    heat: "It’s too hot, so it can sleep for now.",
    stillHeld: "Sleep is still disabled. Check before closing the lid.",
    pluggedIn: "The screen can still turn off.",
    unplugged: "Life keeps this Mac awake only when it detects external power.",
    // Life lifts its own hold a moment after the choice: until then it is no other app's.
    off:
      power.isHeld && power.isHeldByLife === false
        ? "Another app keeps it awake now."
        : null,
    on: power.isHeld
      ? null
      : "Life hasn’t confirmed that the computer will stay awake.",
  }[state];
  return [
    {
      choices: [
        {
          act: setTo(true),
          confirm: null,
          id: "never",
          label: pluggedIn ? "Awake while plugged in" : "Never",
        },
        ...(hasAgents
          ? [
              {
                act: setTo(false, true),
                confirm: lets,
                id: "idle",
                label: "When no agent works",
              },
            ]
          : []),
        {
          act: setTo(false, hasAgents ? false : undefined),
          confirm: lets,
          id: "system",
          label: "System default",
        },
      ],
      detail: why,
      fix:
        power.hasBattery === true
          ? { does: controlPageAction("power"), words: "Lid settings" }
          : null,
      id: "sleep",
      label: "Can sleep",
      look: "menu",
      now: isNever ? "never" : isKept ? "idle" : "system",
    },
  ];
}

export function computerControlsOf(r: ControlsRead): BuiltOverviewControl[] {
  const { isScreenAllowed, settings: now } = r;
  const isOnPhone = now.host?.screenOnPhone === true;
  return [
    ...sleepOf(r),
    switchControlOf({
      asks: "screen_recording",
      id: "screen-on-phone",
      isOn: isOnPhone,
      key: "host.screenOnPhone",
      label: "See it from your phone",
      ...screenSeenOf(
        isScreenAllowed,
        isOnPhone,
        "See this Mac’s screen on your phone, and click there."
      ),
    }),
    screenWordsControlOf(r),
    switchControlOf({
      id: "login",
      isOn: now.openAtLogin !== false,
      key: "openAtLogin",
      label: "Open at login",
    }),
    switchControlOf({
      id: "updates",
      isOn: now.updateChecks !== false,
      key: "updateChecks",
      label: "Check for updates",
    }),
    switchControlOf({
      id: "update-downloads",
      isOn: now.updateDownloads === true,
      key: "updateDownloads",
      label: "Download updates ahead",
    }),
  ];
}

/** One app on the page of today's screen, read or left out. `entry`: what `screen.excludedApps` holds, or would. */
export const screenAppControlOf = (
  now: Settings,
  entry: string
): BuiltOverviewControl =>
  plainControl({
    choices: [
      {
        act: saveControlSetting(
          "screen.excludedApps",
          withControlListName(entry, false)
        ),
        confirm: null,
        id: "read",
        label: "Read",
      },
      {
        act: saveControlSetting(
          "screen.excludedApps",
          withControlListName(entry, true)
        ),
        confirm: null,
        id: "excluded",
        label: "Excluded",
      },
    ],
    id: `screen-app:${entry}`,
    label: entry,
    look: "pills",
    now:
      now.screen?.excludedApps?.includes(entry) === true ? "excluded" : "read",
  });
