import type { AgentChoices } from "../../agent-service-reads/agent-choices";
import {
  accountLabelOf,
  readAgentChoices,
  selectionLabelOf,
} from "../../agent-service-reads/agent-choices";
import { selectionOf } from "../../agent-service-reads/agent-service-read";
import { clock } from "../../core/clock";
import type { Engine } from "../../core/engine";
import { isOn } from "../../core/outputs";
import { notDone } from "../../core/refused";
import type { Settings } from "../../core/settings";
import { isBackupOn, readSettings } from "../../core/settings";
import { appHere, SOURCES } from "../../memory/units/sources";
import {
  hasRequiredKeys,
  providerStatusOf,
  PROVIDERS,
  readEngine,
} from "../../models/llm";
import { clearRevokedPhonePush } from "../../phone-push/voice-server-push";
import type {
  OverviewAction,
  OverviewControl,
  OverviewNode,
} from "../../wire/overview";
import type { SettingChange } from "../../wire/settings/setting-definitions";
import {
  hasPairedPhone,
  isPairedClient,
  isPairedPhoneClient,
  readConnectedApps,
  readPairedApps,
  revokePairedApp,
} from "../connector/oauth-store";
import { hostPlatform } from "../platform/host-platform";
import type {
  HostPlatform,
  PowerNow,
} from "../platform/host-platform-contract";
import { isPluggedInOnly, liveSleepOf } from "../platform/never-sleep";
import { changeSetting } from "../settings/settings-gate";
import { countWordsOf, momentOf, onThisComputer } from "./overview-words";

// The settings on the panels of Life's window (`plan/2026-12-23-overview-controls.md`): the phone controls how Life treats
// the owner, the computer what Life reads and runs on. One table makes both what a panel shows and what a press saves, so
// nothing can be pressed that isn't offered. Every value is read as it is saved now; the one writer stays `changeSetting`.

/** What a choice does: saves settings, ends an app's access, or opens what has to be done first. */
type Act =
  | { does: OverviewAction }
  | { revokes: readonly string[] }
  | {
      /** The permission macOS is asked for once it is saved, while it is missing. */
      asks?: "screen_recording";
      saves: readonly SettingChange[];
    };
type Confirm = OverviewControl["choices"][number]["confirm"];
interface Choice {
  act: Act;
  confirm: Confirm;
  id: string;
  label: string;
}
type Control = Omit<OverviewControl, "choices"> & {
  choices: readonly Choice[];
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

const page = (id: string): OverviewAction => ({ kind: "page", page: id });
const save = (key: string, value: unknown): Act => ({
  saves: [{ key, value }],
});
const plain = (
  control: Omit<Control, "detail" | "fix"> & Partial<Pick<Control, "detail">>
): Control => ({
  detail: null,
  fix: null,
  ...control,
});

/** A list with `name` in it or out of it, whatever it holds by then. */
const withName = (name: string, isIn: boolean) => (now: unknown) => {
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
): Control {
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
  const localChoice: Choice | null =
    isPhotos && !isMac
      ? null
      : {
          act: isPhotos
            ? save("photos.source", "local")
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
  const satelliteChoice: Choice = {
    act: isPhotos
      ? {
          saves: [
            { key: "photos.source", value: "satellite" },
            ...(photosName === undefined || now.sources.includes(photosName)
              ? []
              : [{ key: "sources", value: withName(photosName, true) }]),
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
  isOn: boolean,
  detail: string
) =>
  isOn && isScreenAllowed === false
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

/** Remember the screen switch (used both on This computer and the promoted Remember the screen map row). */
export function screenWordsControlOf(r: ControlsRead): Control {
  const { isScreenAllowed, screenWindows, settings: now, unreadLanguage } = r;
  const readsScreen = now.screen?.remembersWords === true;
  const readsScreenLocally = readsScreen && now.screen?.source !== "satellite";
  return switchOf({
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
          fix: { does: page("computer_screen"), words: "Fix" },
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
): Control {
  const isOn = now.sources.some((s) => s === id);
  const isHidden = now.memory?.hiddenSources?.some((s) => s === id) === true;
  const reads = { key: "sources", value: withName(id, true) };
  const hides = (is: boolean) => ({
    key: "memory.hiddenSources",
    value: withName(id, is),
  });
  return {
    choices: [
      {
        act: {
          saves: [
            ...(isOn ? [] : [reads]),
            ...(isHidden ? [hides(false)] : []),
          ],
        },
        confirm: isOn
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
          saves: [...(isHidden ? [] : [hides(true)]), ...(isOn ? [] : [reads])],
        },
        confirm: isHidden
          ? isOn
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
          saves: isOn ? [{ key: "sources", value: withName(id, false) }] : [],
        },
        confirm: null,
        id: "off",
        label: "Off",
      },
    ],
    detail: isOn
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
    now: isOn ? (isHidden ? "hidden" : "shown") : "off",
  };
}

// ── this computer ─────────────────────────────────────────────────────────────────────────────────────────────────────

function switchOf({
  asks,
  confirm = null,
  fix = null,
  isOn,
  key,
  offConfirm = null,
  ...words
}: Pick<Control, "id" | "label"> &
  Partial<Pick<Control, "detail" | "fix">> & {
    asks?: "screen_recording";
    confirm?: Confirm;
    isOn: boolean;
    key: string;
    offConfirm?: Confirm;
  }): Control {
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
      { act: save(key, false), confirm: offConfirm, id: "off", label: "Off" },
    ],
    fix,
    look: "switch",
    now: isOn ? "on" : "off",
  };
}

function sleepOf({ power, settings: now }: ControlsRead): Control[] {
  // Unread, what holds now can't be said, nor what choosing Never needs.
  if (!power) {
    return [];
  }
  const isNever = now.host?.neverSleep !== false;
  const hasAgents = isOn("agentService");
  const isKept = hasAgents && now.agentService?.keepAwake !== false;
  const pluggedIn = isPluggedInOnly(power, now.host?.pluggedInOnly);
  const state = liveSleepOf(isNever, power, now.host?.pluggedInOnly);
  const setTo = (never: boolean, keeps?: boolean): Act => ({
    saves: [
      ...(isNever === never ? [] : [{ key: "host.neverSleep", value: never }]),
      ...(keeps === undefined || keeps === isKept
        ? []
        : [{ key: "agentService.keepAwake", value: keeps }]),
    ],
  });
  const lets: Confirm = isNever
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
          ? { does: page("power"), words: "Lid settings" }
          : null,
      id: "sleep",
      label: "Can sleep",
      look: "menu",
      now: isNever ? "never" : isKept ? "idle" : "system",
    },
  ];
}

export function computerControlsOf(r: ControlsRead): Control[] {
  const { isScreenAllowed, settings: now } = r;
  const isOnPhone = now.host?.screenOnPhone === true;
  return [
    ...sleepOf(r),
    switchOf({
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
    switchOf({
      id: "login",
      isOn: now.openAtLogin !== false,
      key: "openAtLogin",
      label: "Open at login",
    }),
    switchOf({
      id: "updates",
      isOn: now.updateChecks !== false,
      key: "updateChecks",
      label: "Check for updates",
    }),
    switchOf({
      id: "update-downloads",
      isOn: now.updateDownloads === true,
      key: "updateDownloads",
      label: "Download updates ahead",
    }),
  ];
}

/** One app on the page of today's screen, read or left out. `entry`: what `screen.excludedApps` holds, or would. */
const screenAppControlOf = (now: Settings, entry: string): Control =>
  plain({
    choices: [
      {
        act: save("screen.excludedApps", withName(entry, false)),
        confirm: null,
        id: "read",
        label: "Read",
      },
      {
        act: save("screen.excludedApps", withName(entry, true)),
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

// ── AI usage ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const LIMITS = [10, 25, 50, 100, 200];

export function aiControlsOf(r: ControlsRead): Control[] {
  const { catalog, settings: now } = r;
  const engine = readEngine(now);
  const engines = [
    ...new Set([engine, ...(r.engines ?? [])]),
  ] as readonly Engine[];
  const selected = isOn("agentService") ? selectionOf({}) : undefined;
  const isListed = catalog?.instances.some(
    (i) => i.instanceId === selected?.instanceId
  );
  const limit = now.budget?.monthlyUsd;
  return [
    ...(engines.length < 2
      ? []
      : [
          plain({
            choices: engines.map((e) => {
              const p = providerStatusOf(e);
              return {
                act: save("engine", e),
                confirm:
                  e === engine
                    ? null
                    : {
                        button: `Use ${p.label}`,
                        title: `Use ${p.label} for memory?`,
                        words: p.integration.privacy,
                      },
                id: e,
                label: p.label,
              };
            }),
            id: "memory-ai",
            label: "Memory AI",
            look: "menu",
            now: engine,
          }),
        ]),
    ...(!isOn("agentService") || !catalog || catalog.instances.length === 0
      ? []
      : [
          plain({
            choices: catalog.instances.map(({ instanceId }) => {
              const name = accountLabelOf(catalog, instanceId);
              const isNow = instanceId === selected?.instanceId;
              return {
                // The one in use keeps the model and effort picked on the phone.
                act: isNow
                  ? { saves: [] }
                  : save("agentService.defaultSelection", { instanceId }),
                confirm: isNow
                  ? null
                  : {
                      button: `Use ${name}`,
                      title: `Use ${name} for agents?`,
                      words: `What your agents read goes to ${name}. It uses this account’s own model until you pick another on your phone.`,
                    },
                id: instanceId,
                label: isNow ? selectionLabelOf(selected, catalog) : name,
              };
            }),
            detail:
              now.agentService?.roleSelections?.main === undefined
                ? null
                : "Ask Life has its own choice, set on your phone.",
            id: "agent-ai",
            label: "Agent AI",
            look: "menu",
            now: isListed === true ? (selected?.instanceId ?? null) : null,
          }),
        ]),
    plain({
      choices: [
        {
          act: save("budget.monthlyUsd", null),
          confirm:
            limit === undefined
              ? null
              : {
                  button: "Remove the limit",
                  title: "Remove the monthly limit?",
                  words: "Life and your agents can then spend any amount.",
                },
          id: "none",
          label: "None",
        },
        ...[...new Set([...LIMITS, ...(limit === undefined ? [] : [limit])])]
          .toSorted((a, b) => a - b)
          .map((usd) => ({
            act: save("budget.monthlyUsd", usd),
            confirm: null,
            id: String(usd),
            label: `$${usd}`,
          })),
      ],
      detail: "At the limit, background work pauses and Life asks you.",
      id: "limit",
      label: "Monthly limit",
      look: "menu",
      now: limit === undefined ? "none" : String(limit),
    }),
  ];
}

// ── backup, connected apps ────────────────────────────────────────────────────────────────────────────────────────────

export const backupControlsOf = ({
  settings: now,
}: Pick<ControlsRead, "settings">): Control[] =>
  now.backup === undefined
    ? []
    : [
        switchOf({
          id: "backup",
          isOn: isBackupOn(now),
          key: "backup",
          label: "Back up every night",
          offConfirm: {
            button: "Pause",
            title: "Pause your backup?",
            words:
              "What’s new stays only on this Mac until you turn it on again. The backups you have are kept.",
          },
        }),
      ];

/**
 * The apps he connected (`readConnectedApps`): his phone and his agents each end where they are managed. One row per Mac install, otherwise per name,
 * since each ordinary sign-in pairs anew. An ordinary app cannot join a Mac row by copying its name.
 */
export const appControlsOf = ({
  apps = [],
}: Pick<ControlsRead, "apps">): Control[] =>
  [
    ...Map.groupBy(apps, (app) =>
      app.isMacApp ? `mac-app:${app.client}` : `app:${app.name}`
    ),
  ].map(([id, paired]) => {
    const name = paired[0]?.name ?? "";
    const latest = new Date(Math.max(...paired.map((a) => a.usedAt.getTime())));
    const at = momentOf(latest.toISOString(), clock());
    const used = `Last used ${at.replace(/^(?:To|Yester)day/u, (day) => day.toLowerCase())}.`;
    const many = paired.length > 1 ? `${paired.length} connections` : undefined;
    return {
      ...plain({
        choices: [
          {
            act: { revokes: paired.map((a) => a.client) },
            confirm: {
              button: "Disconnect",
              title: `Disconnect ${name}?`,
              words:
                many === undefined
                  ? `${name} can’t read your memory any more. Pair it again to reconnect it.`
                  : `${name} can’t read your memory any more. This ends its ${many}. Pair it again to reconnect it.`,
            },
            id: "disconnect",
            label: "Disconnect",
          },
        ],
        id,
        label: name,
        look: "button",
        now: null,
      }),
      detail: paired[0]?.isMacApp
        ? `Mac · ${used}`
        : many === undefined
          ? used
          : `${many}. ${used}`,
    };
  });

// ── drawn, and pressed ────────────────────────────────────────────────────────────────────────────────────────────────

/** `controls` as the apps draw them, in the words of the computer they are read on. */
export const drawn = (
  controls: readonly Control[],
  computer: HostPlatform["computerWord"]
): OverviewNode["controls"] => {
  const say = (words: string) => onThisComputer(words, computer);
  return controls.map(({ choices, detail, ...control }) => ({
    ...control,
    choices: choices.map(({ act, confirm, ...choice }) => ({
      ...choice,
      confirm: confirm && {
        button: confirm.button,
        title: say(confirm.title),
        words: say(confirm.words),
      },
      does:
        "does" in act
          ? act.does
          : { choice: choice.id, control: control.id, kind: "choose" as const },
    })),
    detail: detail === null ? null : say(detail),
  }));
};

const MEMORY_AIS = ["openrouter", "claude", "codex"] as const;
/**
 * The memory's AIs that are set up here: a program signed in, or a key kept. OpenRouter is never asked its balance for
 * this: its key goes there only while it is his engine (SECURITY.md, "What leaves the Mac").
 */
export const readReadyEngines = async (): Promise<Engine[]> => {
  if (readSettings().aiDeferred) return [];
  const ready = await Promise.all(
    MEMORY_AIS.map(async (engine) => {
      if (PROVIDERS[engine].isPrepaid) {
        return hasRequiredKeys(engine) ? [engine] : [];
      }
      const met = await PROVIDERS[engine].check?.();
      // A check that couldn’t ask proves nothing: a slow program doesn’t take its AI off the menu.
      return met?.installed !== false &&
        (met?.isUnread === true || met?.signedIn !== false)
        ? [engine]
        : [];
    })
  );
  return ready.flat();
};

/** The control a press names, from what is true now; its own reads alone. */
async function readControl(id: string): Promise<Control | undefined> {
  const r: ControlsRead = { host: hostPlatform, settings: readSettings() };
  const [kind = "", rest = ""] = id.split(/:(.*)/su);
  if (kind === "collect-on" && (rest === "photos" || rest === "screen-words")) {
    const sat = readPairedApps().find((a) => a.isSatellite);
    if (!sat) {
      return undefined;
    }
    return collectOnControlOf(r, rest, sat.name);
  }
  if (kind === "source") {
    const source = SOURCES.find(
      (s) => rest === s.name && s.retired !== true && appHere(s)
    );
    return (
      source && sourceControlOf(r, { id: source.name, name: source.label })
    );
  }
  if (kind === "screen-app" && rest.trim() !== "") {
    return screenAppControlOf(r.settings, rest.trim());
  }
  const all = {
    app: () => appControlsOf({ apps: readConnectedApps() }),
    "mac-app": () => appControlsOf({ apps: readConnectedApps() }),
    "agent-ai": () => aiControlsOf({ ...r, ...catalogNow() }),
    backup: () => backupControlsOf(r),
    limit: () => aiControlsOf(r),
    "memory-ai": async () =>
      aiControlsOf({ ...r, engines: await readReadyEngines() }),
    sleep: async () =>
      computerControlsOf({ ...r, power: await hostPlatform.power.read() }),
  }[kind];
  return (await (all?.() ?? computerControlsOf(r))).find((c) => c.id === id);
}

/** What the agent service last read from T3, when it did. */
export const catalogNow = (): Pick<ControlsRead, "catalog"> => {
  const catalog = readAgentChoices();
  return catalog ? { catalog } : {};
};

/**
 * One choice pressed in Life's window (`life settings choose`): saved as a tap, by the one writer. Refused, saving
 * nothing, when the control or the choice isn't offered now, or when it asks first and he wasn't asked.
 */
export async function chooseOnOverview(
  id: string,
  choice: string,
  isConfirmed: boolean
) {
  const control = await readControl(id);
  if (!control) {
    throw notDone("This can’t be changed on this computer.");
  }
  const picked = control.choices.find((c) => c.id === choice);
  if (!picked) {
    throw notDone("This choice isn’t there any more. Look again.");
  }
  if (picked.confirm && !isConfirmed) {
    throw notDone("This asks “Are you sure?” first.");
  }
  const { act } = picked;
  if ("does" in act) {
    throw notDone("This has to be finished in Life’s setup first.");
  }
  if ("revokes" in act) {
    for (const client of act.revokes) {
      // One that ended meanwhile is already what he asked for, and doesn't stop the rest.
      if (isPairedClient(client)) {
        const wasPhone = isPairedPhoneClient(client);
        const revoked = revokePairedApp(
          client,
          "his tap in Life's window",
          "tap"
        );
        if (wasPhone) {
          await clearRevokedPhonePush(
            revoked.removed,
            revoked.forgottenTokens,
            hasPairedPhone()
          );
        }
      }
    }
    return { done: true };
  }
  if (act.saves.length > 0 && control.now !== picked.id) {
    await changeSetting(act.saves, "his tap in Life's window", "tap", {
      by: "tap",
    });
  }
  if (act.asks) {
    const access = await hostPlatform.screenAccess.read();
    if (access[act.asks] !== "done") {
      await hostPlatform.screenAccess.ask(act.asks);
    }
  }
  return { done: true };
}
