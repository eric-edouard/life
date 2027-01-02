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
import { isBackupOn, readSettings } from "../../core/settings";
import { appHere, SOURCES } from "../../memory/units/sources";
import {
  hasRequiredKeys,
  providerStatusOf,
  PROVIDERS,
  readEngine,
} from "../../models/llm";
import { clearRevokedPhonePush } from "../../phone-push/voice-server-push";
import type { OverviewNode } from "../../wire/overview";
import {
  hasPairedPhone,
  isPairedClient,
  isPairedPhoneClient,
  readConnectedApps,
  readPairedApps,
  revokePairedApp,
} from "../connector/oauth-store";
import { hostPlatform } from "../platform/host-platform";
import type { HostPlatform } from "../platform/host-platform-contract";
import { changeSetting } from "../settings/settings-gate";
import type {
  BuiltOverviewControl as Control,
  ControlsRead,
} from "./overview-control-builders";
import {
  collectOnControlOf,
  computerControlsOf,
  plainControl as plain,
  saveControlSetting as save,
  screenAppControlOf,
  sourceControlOf,
  switchControlOf as switchOf,
} from "./overview-control-builders";
import { momentOf, onThisComputer } from "./overview-words";

export type { ControlsRead } from "./overview-control-builders";
export {
  collectOnControlOf,
  computerControlsOf,
  screenWordsControlOf,
  sourceControlOf,
} from "./overview-control-builders";

// The settings on the panels of Life's window (`plan/2026-12-23-overview-controls.md`): the phone controls how Life treats
// the owner, the computer what Life reads and runs on. One table makes both what a panel shows and what a press saves, so
// nothing can be pressed that isn't offered. Every value is read as it is saved now; the one writer stays `changeSetting`.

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
