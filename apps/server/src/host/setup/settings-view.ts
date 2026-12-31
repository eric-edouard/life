import { z } from "zod";

import {
  accountLabelOf,
  readAgentChoices,
  selectionChoicesOf,
  selectionLabelOf,
} from "../../agent-service-reads/agent-choices";
import { selectionOf } from "../../agent-service-reads/agent-service-read";
import { clock } from "../../core/clock";
import { gogJson } from "../../core/gog";
import { readLiveVoiceProviders } from "../../core/live-voice-providers";
import { listNotificationSounds } from "../../core/notification-sounds";
import { isTodoListAvailable } from "../../core/outputs";
import { readOpenRouterKey } from "../../core/secret";
import type { Settings } from "../../core/settings";
import {
  selectedPiModels,
  settings,
  withSettingsSnapshot,
} from "../../core/settings";
import { hiddenSourcesLineOf } from "../../memory/corrections/hidden-sources";
import { readMeSync, readOwnerEntry } from "../../memory/identity/read-truth";
import {
  llmFor,
  providerBySetupInstance,
  providerStatusOf,
} from "../../models/llm";
import {
  DEFAULT_OPENROUTER_MODEL,
  ensureModelEndpoints,
  openRouterCatalogList,
  openRouterSettingOverlay,
  readOpenRouterCatalog,
  retentionLabel,
} from "../../models/runtime-auth";
import type { OpenRouterCatalogModel } from "../../models/runtime-auth";
import {
  listPluginSettingRows,
  listSettingsPlugins,
} from "../../plugins/plugin-settings";
import { goalPartsOf } from "../../records/owner-text";
import { ownerNameOf } from "../../records/people-file";
import {
  hasTimedAlarms,
  reminderChoices,
  reminderZone,
  readListAccess,
} from "../../todo-list/backend";
import { readRecordingChoiceIfAnswered } from "../../voice-server/recording-choice";
import type { MacStepStatus } from "../../wire/settings/mac-step-catalog";
import { MAC_STEP_WORDS } from "../../wire/settings/mac-step-catalog";
import type { SettingDefinition } from "../../wire/settings/setting-definitions";
import {
  controlOf,
  RECORDING_CHOICE_KEYS,
  SETTING_DEFINITIONS,
} from "../../wire/settings/setting-definitions";
import { SETTING_SECTIONS } from "../../wire/settings/setting-sections";
import { UNKNOWN_ADD } from "../acts/change-todo-item";
import {
  connectorAddressOf,
  connectorOrigin,
} from "../connector/connector-http";
import { readPairingCodeEnds, readPairedApps } from "../connector/oauth-store";
import { readEncryption } from "../health/storage-encryption";
import { readNightlyReport } from "../outputs/report-delivery";
import type { HostComputer } from "../platform/computer-facts";
import { hostPlatform, hostPlatformFor } from "../platform/host-platform";
import { readHostPower } from "../platform/never-sleep";
import { readUnlock } from "../platform/unlock-mac";
import { readVoiceRecognition } from "../processes/voice-recognition";
import type { AIAccountsOverview } from "../settings/ai-accounts-overview";
import {
  activeAccountLimitOf,
  backupSummaryOf,
  limitSentenceOf,
  readAIAccountsOverview,
} from "../settings/ai-accounts-overview";
import {
  makeDisplayProbeCache,
  settingsProbeGenerationNow,
} from "../settings/display-probes";
import {
  autoAddReason,
  keysNear,
  readAutomation,
  readValuesNow,
} from "../settings/setting-values";
import { macStepsOf, readMacStepStatuses } from "./mac-steps";

// Every setting as the screen, Ask Life and the terminal read it (`readSettingsView`), with the steps that set each up.
// It changes nothing: the one writer is `changeSetting` (`settings/settings-gate.ts`).

const cachedStepsProbe =
  makeDisplayProbeCache<Awaited<ReturnType<typeof readMacStepStatuses>>>();
const cachedOpenRouterProbe = makeDisplayProbeCache<
  OpenRouterOverlay | undefined
>();
const cachedHostPowerProbe =
  makeDisplayProbeCache<Awaited<ReturnType<typeof readHostPower>>>();
const cachedHostComputerProbe = makeDisplayProbeCache<HostComputer>();

const readDefaultHost = async (windows: boolean, scopeKey: string) => {
  const platform = hostPlatformFor(windows);
  // Lock state changes outside changeSettingOf (iPhone sends key or user locks/unlocks), so never cache it.
  const isLocked = await platform.readIsLocked();
  return {
    hostComputer: await cachedHostComputerProbe(scopeKey, () =>
      platform.readHostComputer()
    ),
    hostPower: await cachedHostPowerProbe(scopeKey, () =>
      readHostPower(platform.power)
    ),
    hostScreen: {
      givesStills: platform.screenHelper() !== undefined,
      isLocked,
    },
    ...(platform.unlocksFromPhone
      ? { hostUnlock: await readUnlock(() => Promise.resolve(isLocked)) }
      : {}),
  };
};

/** What a settings read shows: a section's, or one key's; none, every setting. */
const settingSectionIds = (): [string, ...string[]] => {
  const first = SETTING_SECTIONS[0];
  const rest = SETTING_SECTIONS.slice(1);
  return [first.id, ...rest.map((section) => section.id)];
};

export const SettingsQuery = z
  .object({
    key: z.string().optional().describe("One setting, by its key"),
    section: z
      .enum(settingSectionIds())
      .optional()
      .describe("Only this section's settings"),
  })
  .strict();

/** His profile from truth/ (`me.md` + owner entry in `people.yaml`), for Settings → Privacy → About you. */
function readProfile() {
  const me = readMeSync();
  const owner = readOwnerEntry();
  return {
    about: me?.about ?? null,
    called: owner ? ownerNameOf(owner) : null,
    goals: goalPartsOf(me?.goals).map((g, i) => ({
      ...g,
      number: i + 1,
    })),
    languages: owner?.languages ?? [],
    mayKeep: me?.mayKeep ?? null,
  };
}

/**
 * His settings as the screen, Ask Life and the terminal read them: per setting its key, words, section, choices, how
 * it is drawn (`controlOf`), default, value now, whether it differs from the default, its rules, and the Mac step that
 * sets it up with its status (`macStep`); the sections in the screen's order; the Mac steps of those sections, each with
 * its words and status, and the words every step's row shares; with Profile, `profile`;
 * and, with Devices and pairing, his paired apps.
 */

type ModelPause = {
  use: "agents" | "memory";
  model: string;
  name: string;
  reason: "unchecked" | "retention";
};
type OpenRouterOverlay = ReturnType<typeof openRouterSettingOverlay> & {
  models: OpenRouterCatalogModel[];
  pauses: ModelPause[];
};

const loadOpenRouterOverlay = async (
  current: Settings,
  fetchLive: boolean,
  usesMemory: boolean,
  choices: ReturnType<typeof readAgentChoices>
): Promise<OpenRouterOverlay> => {
  const activeModel = current.openrouter?.model ?? DEFAULT_OPENROUTER_MODEL;
  const catalog = fetchLive ? await readOpenRouterCatalog() : undefined;
  const agents = selectedPiModels(current);
  if (catalog)
    await Promise.all(
      [
        ...new Set([
          activeModel,
          ...agents,
          ...(current.openrouter?.mayKeepCopy ?? []),
        ]),
      ].map((id) => ensureModelEndpoints(id, catalog))
    );
  const models = openRouterCatalogList(
    catalog,
    activeModel,
    current.openrouter?.mayKeepCopy,
    current.openrouter?.speed
  );
  const pauses: ModelPause[] = [];
  const check = (use: ModelPause["use"], model: string) => {
    const row = models.find((m) => m.id === model);
    const piModel = choices?.instances
      .find((i) => i.instanceId === "pi")
      ?.models.find((m) => m.id === `openrouter/${model}`);
    const offered = use === "memory" || piModel !== undefined;
    const name =
      row && row.retention !== "unknown"
        ? row.name
        : (piModel?.name ?? row?.name ?? model);
    if (!offered || !row || row.retention === "unknown") {
      if (!catalog && offered && model === DEFAULT_OPENROUTER_MODEL) return;
      pauses.push({ use, model, name, reason: "unchecked" });
    } else if (row.retention !== "nothing" && !row.isAccepted)
      pauses.push({ use, model, name, reason: "retention" });
    else if (
      catalog &&
      !catalog.endpointsByModel.has(model) &&
      row.hosts.length === 0
    )
      pauses.push({ use, model, name, reason: "unchecked" });
  };
  if (usesMemory) check("memory", activeModel);
  for (const id of agents) check("agents", id);
  return {
    ...openRouterSettingOverlay(
      current.openrouter?.speed ?? "balanced",
      catalog,
      activeModel
    ),
    models,
    pauses,
  };
};

const readOpenRouterOverlay = (
  defs: readonly SettingDefinition[],
  current: Settings,
  needsAIOverview: boolean,
  catalog: ReturnType<typeof readAgentChoices>
): Promise<OpenRouterOverlay> | undefined => {
  const usesMemory = [current.engine, current.backfillEngine].some(
    (engine) =>
      engine !== undefined && providerStatusOf(engine).hasSpeedRouting === true
  );
  const isOpenRouterActive = usesMemory || selectedPiModels(current).size > 0;
  const hasPiAccount =
    catalog?.instances.some(
      (i) => i.instanceId === "pi" || i.driver === "pi"
    ) === true;
  const fetchLive =
    isOpenRouterActive || hasPiAccount || readOpenRouterKey() !== undefined;
  const hasOpenRouterRow = defs.some(
    (d): boolean => d.key === "openrouter.speed" || d.key === "openrouter.model"
  );
  // Always populate `openRouterModels` when AI settings are read so Claude/ChatGPT users
  // can browse OpenRouter models when switching or setting per-project overrides;
  // only hit the network when OpenRouter is active, connected in T3, or has a key.
  return hasOpenRouterRow || needsAIOverview
    ? loadOpenRouterOverlay(current, fetchLive, usesMemory, catalog)
    : undefined;
};

const hasAgentChoices = (d: SettingDefinition) =>
  d.key === "agentService.defaultSelection" ||
  d.key === "agentService.roleSelections";

const backupSentenceOf = (
  catalog: ReturnType<typeof readAgentChoices>,
  now: Date
) => {
  const summary = backupSummaryOf(catalog, now);
  return summary !== undefined
    ? `Backup: ${summary}. Change in AI accounts on your computer.`
    : undefined;
};

const overlayRowOf = (
  d: SettingDefinition,
  overlay: OpenRouterOverlay | undefined,
  current: Settings,
  catalog: ReturnType<typeof readAgentChoices>,
  aiOverview: AIAccountsOverview | undefined
): {
  caption: string | undefined;
  choices:
    | readonly {
        label: string;
        value: unknown;
        agent?: ReturnType<typeof selectionChoicesOf>[number]["agent"];
      }[]
    | undefined;
} => {
  const service = current.agentService;
  if (d.key === "agentAccess") {
    return {
      caption:
        "Applies to new work only. Prior work, including on another computer, can still be running; use Stop in Agents or check a disconnected computer. Isolated needs OpenRouter connected and selected for Ask Life and agents. Tasks with another AI or project override will not start until their AI uses a supported OpenRouter model.",
      choices: d.choices,
    };
  }
  if (d.key === "memoryTier") {
    const lines: string[] = [];
    for (const engine of new Set([current.engine, current.backfillEngine])) {
      if (engine === undefined) continue;
      const p = providerStatusOf(engine);
      if (!p.hasSubscriptionTier) continue;
      const { model, effort } = llmFor("main", engine);
      lines.push(
        `${p.accountLabel ?? p.label} · ${effort !== undefined && effort !== "" ? `${model} (${effort})` : model}`
      );
    }
    return {
      caption:
        lines.join(" · ") ||
        "Applies when you use Claude or ChatGPT for memory.",
      choices: d.choices,
    };
  }
  if (overlay && d.key === "openrouter.speed") {
    return { caption: overlay.speedCaption, choices: d.choices };
  }
  if (d.key === "openrouter.model") {
    const activeId = current.openrouter?.model ?? DEFAULT_OPENROUTER_MODEL;
    const match = overlay?.models.find((m) => m.id === activeId);
    return {
      caption: match ? retentionLabel(match) : activeId,
      choices: d.choices,
    };
  }
  if (hasAgentChoices(d)) {
    const now = clock();
    const provider = service?.setupProvider;
    const setupProvider = providerBySetupInstance(provider);
    const setup =
      setupProvider !== undefined
        ? `${setupProvider.accountLabel ?? setupProvider.label} from setup`
        : "None";
    const choices = selectionChoicesOf(
      catalog?.instances
        ? {
            ...catalog,
            instances: catalog.instances.map((instance) =>
              instance.driver !== "pi"
                ? instance
                : {
                    ...instance,
                    models: instance.models.map((m) => {
                      const openRouterModel =
                        m.openRouterModel ??
                        (m.id.startsWith("openrouter/")
                          ? m.id.slice("openrouter/".length)
                          : undefined);
                      if (openRouterModel === undefined) return m;
                      const match = overlay?.models.find(
                        (row) => row.id === openRouterModel
                      );
                      return {
                        ...m,
                        openRouterModel,
                        retention: match?.retention ?? "unknown",
                        isAccepted: match?.isAccepted ?? false,
                      };
                    }),
                  }
            ),
          }
        : undefined
    );
    // A saved model can inherit effort even when the menu only offers explicit efforts.
    const saved =
      d.key === "agentService.roleSelections"
        ? service?.roleSelections?.main
        : service?.defaultSelection;
    const match = choices.find(
      ({ value }) =>
        value.instanceId === saved?.instanceId && value.model === saved.model
    );
    if (
      saved?.model !== undefined &&
      (saved.options?.length ?? 0) === 0 &&
      match &&
      ("options" in match.value || saved.options !== undefined)
    ) {
      choices.unshift({
        agent: { ...match.agent, effort: "Default" },
        label: `${selectionLabelOf(saved, catalog)} · Default effort`,
        value: { ...saved, model: saved.model },
      });
    }
    const unchecked = overlay?.pauses.find(
      (p) =>
        p.use === "agents" &&
        p.reason === "unchecked" &&
        saved?.instanceId === "pi" &&
        saved.model === `openrouter/${p.model}`
    );
    const uncheckedCaption = unchecked
      ? `${unchecked.name} · Couldn't check`
      : undefined;
    const backupNote = backupSentenceOf(catalog, now);
    if (d.key === "agentService.roleSelections") {
      // Ask Life is the only standing role. Keep the existing page and write rules, including reset confirmation.
      const inherited =
        service?.defaultSelection || setup === "None"
          ? "Use Agents run on"
          : `Use ${setup}`;
      const selected = selectionOf({ role: "main" });
      const model =
        selected?.model !== undefined &&
        selected.model !== null &&
        catalog?.instances.some(
          (i) =>
            i.instanceId === selected.instanceId &&
            i.models.some((m) => m.id === selected.model)
        ) === true
          ? selectionLabelOf(selected, catalog)
          : undefined;
      const ask = aiOverview?.askLife;
      const baseParts =
        ask !== undefined && ask.effective !== "Off"
          ? [
              `Ask Life now runs on: ${ask.effective}.`,
              `Configured: ${ask.configured}.`,
              ...(ask.switch !== undefined
                ? [
                    ask.switch.status === "failed"
                      ? `Switch to ${ask.switch.target} failed: ${ask.switch.reason}`
                      : `Pending switch to ${ask.switch.target}: ${ask.switch.reason}`,
                  ]
                : []),
            ]
          : [
              model !== undefined
                ? `Selected model: ${model}. Change it here for Ask Life only.`
                : "Optional. Ask Life follows Agents run on unless you choose a different model here.",
            ];
      const baseCaption = baseParts.join(" ");
      const roleLimit = activeAccountLimitOf(
        catalog,
        selected?.instanceId,
        now
      );
      const caption = roleLimit
        ? [
            baseCaption,
            limitSentenceOf(
              accountLabelOf(catalog, selected?.instanceId),
              roleLimit,
              now
            ),
            service?.roleSelections?.main
              ? "Automatic backup does not apply while Ask Life uses a custom model."
              : (backupNote ??
                "Choose a backup in AI accounts on your computer."),
          ].join(" ")
        : baseCaption;
      return {
        caption: uncheckedCaption ?? caption,
        choices: [
          { label: inherited, value: null },
          ...choices.map(({ agent, label, value }) => ({
            agent,
            label,
            value: { main: value },
          })),
        ],
      };
    }
    if (provider === "none" && !service?.defaultSelection) {
      return {
        caption:
          "Your memory account doesn’t cover agents. Connect an account in AI accounts on your computer, then choose it here.",
        choices: [{ label: setup, value: null }, ...choices],
      };
    }
    const primary = selectionOf({});
    const primaryLimit = activeAccountLimitOf(
      catalog,
      primary?.instanceId,
      now
    );
    const parts = [
      ...(primaryLimit
        ? [
            limitSentenceOf(
              accountLabelOf(catalog, primary?.instanceId),
              primaryLimit,
              now
            ),
          ]
        : []),
      ...(backupNote !== undefined
        ? [backupNote]
        : primaryLimit
          ? ["Choose a backup in AI accounts on your computer."]
          : []),
    ];
    return {
      caption:
        uncheckedCaption ?? (parts.length > 0 ? parts.join(" ") : d.caption),
      choices: [{ label: setup, value: null }, ...choices],
    };
  }
  return { caption: d.caption, choices: d.choices };
};

/** Probe only a requested destination, never all integrations when opening Settings. */
async function readDestinationAccess(
  key: string | undefined,
  windows: boolean
) {
  const { todoList, appointmentsCalendar } = settings();
  try {
    if (key === "todoList" && isTodoListAvailable(todoList, windows))
      return await readListAccess();
    if (key === "appointmentsCalendar" && appointmentsCalendar) {
      const { calendar, account } = appointmentsCalendar;
      const result = await gogJson<{
        calendars?: { id: string; primary?: boolean; accessRole?: string }[];
      }>(
        "calendar",
        account,
        ["calendars", "--max=100", "--readonly"],
        undefined,
        2000
      );
      const role = result.calendars?.find((c) =>
        calendar === "primary" ? c.primary === true : c.id === calendar
      )?.accessRole;
      if (role !== undefined)
        return ["writer", "owner"].includes(role)
          ? "Calendar allows edits."
          : "No edit access.";
    }
  } catch (error) {
    if (
      /insufficient|invalid_grant|revoked|denied|not authorized/i.test(
        String(error)
      )
    )
      return "Access denied. Check permissions.";
  }
  return "Access unverified.";
}

export function readSettingsView(
  q: z.infer<typeof SettingsQuery> = {},
  readStatuses = readMacStepStatuses,
  windows = hostPlatform.windows,
  readHost?: () => Promise<{
    hostPower: unknown;
    hostScreen?: unknown;
    hostUnlock?: unknown;
  }>
) {
  return withSettingsSnapshot((current) =>
    readSettingsViewBody(current, q, readStatuses, windows, readHost)
  );
}

async function readSettingsViewBody(
  current: Settings,
  q: z.infer<typeof SettingsQuery>,
  readStatuses: typeof readMacStepStatuses,
  windows: boolean,
  readHost?: () => Promise<{
    hostPower: unknown;
    hostScreen?: unknown;
    hostUnlock?: unknown;
  }>
) {
  const platform = hostPlatformFor(windows);
  const { words } = platform;
  const defs = SETTING_DEFINITIONS.filter(
    (d) =>
      (q.key === undefined ? d.isUnlisted !== true : d.key === q.key) &&
      (q.section === undefined || d.section === q.section)
  );
  const pluginRows = listPluginSettingRows().filter(
    (r) =>
      (q.key === undefined || r.key === q.key) &&
      (q.section === undefined || r.section === q.section)
  );
  const plugins =
    q.key === undefined && (q.section === undefined || q.section === "plugins")
      ? listSettingsPlugins()
      : [];
  if (q.key !== undefined && defs.length === 0 && pluginRows.length === 0) {
    throw new Error(
      `Not done: no setting \`${q.key}\`. Settings: ${keysNear(q.key)}.`
    );
  }
  const steps = macStepsOf().filter(
    (m) =>
      (q.key === undefined && (q.section ?? m.section) === m.section) ||
      defs.some((d) => d.macStep === m.id)
  );
  const reason = autoAddReason(defs) ?? null;
  const choicesNow = reminderChoices(windows);
  const scopeKey = `${settingsProbeGenerationNow()}:${windows ? 1 : 0}:${q.key ?? ""}:${q.section ?? ""}:${JSON.stringify(current)}`;
  const includes = (section: string) =>
    q.key === undefined && (q.section ?? section) === section;
  const needsAIOverview =
    includes("ai") || includes("agents") || defs.some(hasAgentChoices);
  const catalog = needsAIOverview ? readAgentChoices() : undefined;
  const [values, statuses, openRouterOverlay, access] = await Promise.all([
    readValuesNow(defs, current, reason),
    steps.length > 0
      ? readStatuses === readMacStepStatuses
        ? cachedStepsProbe(scopeKey, () =>
            readStatuses(steps, undefined, current)
          )
        : readStatuses(steps, undefined, current)
      : new Map<string, MacStepStatus>(),
    cachedOpenRouterProbe(scopeKey, () =>
      Promise.resolve(
        readOpenRouterOverlay(defs, current, needsAIOverview, catalog)
      )
    ),
    readDestinationAccess(q.key, windows),
  ]);
  const { todoList } = current;
  const listOn = isTodoListAvailable(todoList, windows);
  // A timed alarm rings in this zone.
  const zone = listOn && hasTimedAlarms(todoList) ? ` ${reminderZone()}.` : "";
  const destinationCaptions = new Map([
    ["todoList", choicesNow.list + zone + (listOn ? " " + access : "")],
    [
      "appointmentsCalendar",
      choicesNow.calendar + (current.appointmentsCalendar ? " " + access : ""),
    ],
  ]);
  const aiOverview = needsAIOverview
    ? readAIAccountsOverview({ catalog, current, words })
    : undefined;
  if (aiOverview?.memory.engine === "openrouter" && openRouterOverlay) {
    const active = openRouterOverlay.models.find(
      (m) => m.id === (current.openrouter?.model ?? DEFAULT_OPENROUTER_MODEL)
    );
    if (active) aiOverview.memory.status = retentionLabel(active);
  }
  const rows = defs.map((d, i) => {
    const value = values[i];
    const stepStatus =
      d.macStep === undefined ? undefined : statuses.get(d.macStep);
    const { caption: rawCaption, choices: rawChoices } = overlayRowOf(
      d,
      openRouterOverlay,
      current,
      catalog,
      aiOverview
    );
    const caption =
      destinationCaptions.get(d.key) ??
      (d.store === "ledger" && reason === UNKNOWN_ADD
        ? UNKNOWN_ADD
        : rawCaption !== undefined && rawCaption.length > 0
          ? words(rawCaption)
          : undefined);
    const choices = rawChoices?.map((choice) => ({
      ...choice,
      label: words(choice.label),
      value: choice.value,
    }));
    return {
      ...(caption !== undefined ? { caption } : {}),
      ...(choices !== undefined ? { choices } : {}),
      control: controlOf(d),
      default: d.default,
      // A reset of a set one asks "Are you sure?" (`changeRulesOf`): the phone asks before it sends.
      ...(d.hasLiveDefault === true ? { hasLiveDefault: true } : {}),
      info: {
        ...d.info,
        default: words(d.info.default),
        effect: words(d.info.effect),
        title: words(d.info.title),
        what: words(d.info.what),
        ...(d.info.note !== undefined && d.info.note !== ""
          ? { note: words(d.info.note) }
          : {}),
      },
      ...(d.store === "voice" && value === null ? { isUnavailable: true } : {}),
      // A voice setting the voice server didn't answer is unknown, not changed.
      isChanged:
        !(d.store === "voice" && value === null) &&
        JSON.stringify(value) !== JSON.stringify(d.default),
      ...(d.needs ? { needs: d.needs } : {}),
      key: d.key,
      label: words(d.label),
      ...(d.macStep !== undefined &&
        stepStatus !== undefined && {
          macStep: { id: d.macStep, status: stepStatus },
        }),
      ...(d.rules.length > 0 ? { rules: d.rules } : {}),
      section: d.section,
      ...(d.key === "phone.notificationSounds"
        ? { sounds: listNotificationSounds() }
        : {}),
      ...(d.unit !== undefined ? { unit: d.unit } : {}),
      value,
    };
  });
  const visibleSteps = steps.filter((step) => statuses.has(step.id));
  const hiddenFromMemory = hiddenSourcesLineOf();
  return {
    storageEncryption: readEncryption(),
    ...((includes("ai") || includes("agents")) && aiOverview !== undefined
      ? { aiOverview }
      : {}),
    ...(openRouterOverlay !== undefined
      ? {
          openRouterModels: openRouterOverlay.models,
          ...(openRouterOverlay.pauses.length
            ? { openRouterPauses: openRouterOverlay.pauses }
            : {}),
        }
      : {}),
    ...(includes("agents") && { automation: readAutomation(current) }),
    ...(visibleSteps.length > 0 && {
      macSteps: visibleSteps.map(({ page, permission: _, ...m }) => ({
        ...m,
        canOpen: page !== undefined,
        caption: words(m.caption),
        label: !windows && m.id === "agents" ? "AI accounts" : words(m.label),
        status: statuses.get(m.id),
      })),
      macStepWords: {
        ...MAC_STEP_WORDS,
        button: words(MAC_STEP_WORDS.button),
        buttonCaption: words(MAC_STEP_WORDS.buttonCaption),
        statuses: Object.fromEntries(
          Object.entries(MAC_STEP_WORDS.statuses).map(([key, text]) => [
            key,
            words(text),
          ])
        ),
      },
    }),
    ...(includes("devicesAndPairing") && {
      ...connectorAddressOf(connectorOrigin()),
      pairedApps: readPairedApps(),
      ...readPairingCodeEnds(),
    }),
    // What Computer alerts draws; Google's answer is the one the steps above read, 5 minutes old at most.
    ...(defs.some((d) => d.key === "nightlyReportAccount") && {
      nightlyReport: await readNightlyReport(clock()),
    }),
    // What this computer lacks to keep only his conversations; absent while the voice server doesn't answer.
    ...(defs.some((d) => d.key in RECORDING_CHOICE_KEYS) && {
      myConversationsNeeds: (await readRecordingChoiceIfAnswered())
        ?.myConversationsNeeds,
    }),
    ...(includes("profile") && { profile: readProfile() }),
    ...(includes("pendant") && { liveVoice: readLiveVoiceProviders() }),
    ...(plugins.length > 0 && { plugins }),
    // The sources he hid from memory, as the fact an agent reads (`hiddenSourcesLineOf`).
    ...(includes("sources") &&
      hiddenFromMemory !== undefined && { hiddenFromMemory }),
    // What never sleep is doing now (Your Mac / Your PC's live line); unlock stays uncached.
    ...(includes("host") &&
      (readHost ? await readHost() : await readDefaultHost(windows, scopeKey))),
    // Mac-only local speech model consent & download state (Windows asks via its own setup installer).
    ...(!windows &&
      (includes("host") || includes("pendant")) &&
      (await (async () => {
        const speechModels = await readVoiceRecognition().catch(() => null);
        return speechModels ? { speechModels } : {};
      })())),
    sections: SETTING_SECTIONS.filter(
      (s) =>
        defs.some((d) => d.section === s.id) ||
        pluginRows.some((r) => r.section === s.id) ||
        (s.id === "plugins" && plugins.length > 0) ||
        steps.some((m) => m.section === s.id)
    ).map((section) => ({
      ...section,
      title: platform.sectionTitle(section.id, section.title),
    })),
    settings: [...rows, ...pluginRows],
  };
}
