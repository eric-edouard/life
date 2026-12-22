import { z } from "zod";

import {
  readAgentChoices,
  selectionChoicesOf,
  selectionLabelOf,
} from "../../agent-service-reads/agent-choices";
import { selectionOf } from "../../agent-service-reads/agent-service-read";
import { clock, SECOND } from "../../core/clock";
import { gogJson } from "../../core/gog";
import { isOn, off } from "../../core/outputs";
import { readOpenRouterKey } from "../../core/secret";
import type { Settings } from "../../core/settings";
import {
  isObject,
  setSettings,
  settings,
  VoiceTranscriber,
} from "../../core/settings";
import { hiddenSourcesLineOf } from "../../memory/corrections/hidden-sources";
import {
  readAreaIds,
  readMeSync,
  readOwnerEntry,
  readProjectAreas,
} from "../../memory/identity/read-truth";
import { readLedger } from "../../memory/ledger/read-ledger";
import { dayNow } from "../../memory/time/zone-store";
import { SOURCES } from "../../memory/units/sources";
import { llmFor } from "../../models/llm";
import {
  DEFAULT_OPENROUTER_MODEL,
  ensureModelEndpoints,
  openRouterSettingOverlay,
  readOpenRouterCatalog,
} from "../../models/runtime-auth";
import type { OwnerChangeFrom } from "../../records/owner-change";
import { goalsOf } from "../../records/owner-text";
import { ownerNameOf } from "../../records/people-file";
import {
  call,
  writeVoiceServer,
} from "../../sources/voice-server/voice-server-call";
import {
  reminderChoices,
  reminderZone,
  readListAccess,
} from "../../todo-list/backend";
import type { MacStepStatus } from "../../wire/settings/mac-step-catalog";
import { MAC_STEP_WORDS } from "../../wire/settings/mac-step-catalog";
import type {
  SettingChange,
  SettingDefinition,
} from "../../wire/settings/setting-definitions";
import {
  changeRulesOf,
  controlOf,
  SETTING_DEFINITIONS,
  settingDefinitionOf,
  settingsWithOf,
  settingValueOf,
} from "../../wire/settings/setting-definitions";
import { SETTING_SECTIONS } from "../../wire/settings/setting-sections";
import {
  autoAddOffOf,
  setAutoAdd,
  UNKNOWN_ADD,
} from "../acts/change-todo-item";
import { connectorOrigin, isLoopbackOrigin } from "../connector/connector-http";
import { readPairedApps } from "../connector/oauth-store";
import { hostPlatform, hostPlatformFor } from "../platform/host-platform";
import { readHostPower } from "../platform/never-sleep";
import { readUnlock } from "../platform/unlock-mac";
import {
  cancelEmbedderModelDownload,
  retryEmbedderModelDownload,
} from "../processes/embedder-model";
import { hasVoiceJobs, voiceStart } from "../processes/voice";
import { reconcileVoiceSwitches } from "../processes/voice-switches";
import { effectiveVoiceTranscriberOf } from "../setup/computer";
import type { EngineChoice } from "../setup/init";
import { macStepsOf, readMacStepStatuses } from "../setup/mac-steps";
import {
  writeConnectorOriginPolicy,
  writeUpdateChecksPolicy,
} from "../status/update-checks-policy";
import type { AIAccountsOverview } from "./ai-accounts-overview";
import {
  accountLabelOf,
  activeAccountLimitOf,
  backupSummaryOf,
  limitSentenceOf,
  readAIAccountsOverview,
} from "./ai-accounts-overview";
import { recordOwnerChange } from "./owner-changes";

// The gate: his one way to change a setting, from every door (the screen, Ask Life, `bun life settings`, setup and a
// card), and the one read of them all. It looks each key up on the list (`SETTING_DEFINITIONS`), checks the value and
// the setting's rules, hands it to its store's one writer, and keeps one owner change per key.

/** His "Are you sure?": the screen's tap, his answer to a card, or the terminal's `--yes`. */
export const SettingConfirmed = z
  .object({ by: z.enum(["card", "tap", "yes-flag"]) })
  .strict();
export type SettingConfirmed = z.infer<typeof SettingConfirmed>;

/** The keys to name when `key` is none: its section's, by its first part, else every one. */
function keysNear(key: string) {
  const [first] = key.split(".");
  const near = SETTING_DEFINITIONS.filter((d) => d.key.split(".")[0] === first);
  return (near.length > 0 ? near : SETTING_DEFINITIONS)
    .map((d) => d.key)
    .join(", ");
}

/** Refuses a scope naming none of his areas or projects of `truth/`: a typo would limit nothing. */
function unknownScopesRefused(scopes: readonly string[]) {
  const known = new Set([
    ...readAreaIds().map((a) => `area:${a}`),
    ...[...readProjectAreas().keys()].map((p) => `project:${p}`),
  ]);
  const unknown = scopes.filter((k) => !known.has(k));
  if (unknown.length > 0) {
    throw new Error(
      `Not done: ${unknown.join(", ")} is none of his areas or projects (\`read_area_page_by_area_or_project\` lists them).`
    );
  }
}

/** `change` checked against its definition: the definition and the value as it will be kept. */
function checkedOf({ key, value }: SettingChange) {
  const def = settingDefinitionOf(key);
  if (!def) {
    throw new Error(
      `Not done: no setting \`${key}\`. Settings: ${keysNear(key)}.`
    );
  }
  if (value === null || value === undefined) {
    return { def, value: null };
  }
  const parsed = def.value.safeParse(value);
  if (!parsed.success) {
    throw new Error(
      `Not done: \`${key}\` takes ${z.prettifyError(parsed.error)}`
    );
  }
  if (key === "agentService.scopes" && isObject(parsed.data)) {
    unknownScopesRefused(Object.keys(parsed.data));
  }
  return { def, value: parsed.data };
}

/** A value as the owner changes say it: none is "not set". */
const shownOf = (v: unknown) =>
  v === null || v === undefined ? "not set" : JSON.stringify(v);

const autoAddReason = (defs: readonly SettingDefinition[]) =>
  defs.some((d) => d.store === "ledger")
    ? autoAddOffOf(readLedger())
    : undefined;

/** The voice server's switch a voice setting is: its key's last part. */
const switchOf = (key: string) => {
  const last = key.split(".").at(-1);
  if (last === undefined) {
    throw new Error(`Not done: no voice switch in \`${key}\`.`);
  }
  return last;
};

/** The voice server's settings now, by key; none when it doesn't answer. */
async function readVoiceSettings(): Promise<
  Record<string, unknown> | undefined
> {
  const switchesSchema = z.record(z.string(), z.unknown());
  const vocabularySchema = z.object({ terms: z.array(z.string()) });
  try {
    const [switches, vocabulary] = await Promise.all([
      call("/switches", { timeoutS: 10 }),
      call("/vocabulary", { timeoutS: 10 }),
    ]);
    return {
      ...switchesSchema.parse(switches),
      vocabulary: vocabularySchema.parse(vocabulary).terms,
    };
  } catch {
    return undefined;
  }
}

/** `defs`' values now, as he reads them; a voice setting's is `null` while the voice server doesn't answer. */
async function readValuesNow(
  defs: readonly SettingDefinition[],
  current: Settings = settings(),
  reason = autoAddReason(defs) ?? null
) {
  const voice = defs.some((d) => d.store === "voice")
    ? await readVoiceSettings()
    : undefined;
  return defs.map((def) => {
    if (def.store === "ledger") {
      return reason === null;
    }
    if (def.store === "voice") {
      return voice?.[switchOf(def.key)] ?? null;
    }
    return settingValueOf(def, current);
  });
}

/**
 * What the voice server is told for `checked`: its own settings and `voice.transcriber` (explicit choice, or reset
 * back to `local` — never automatic cloud). Written before settings.json, so a voice server that refuses changes
 * nothing. During setup (`from === "setup"`), `setupLanguages` starts/restarts voice and reconciles switches after
 * persisting `settings.json`. `engine` is reconciled best-effort after settings.json (`reconcileVoiceSwitches`), so
 * changing it never blocks when voice is set up but stopped.
 */
async function writeVoice(
  checked: { def: SettingDefinition; value: unknown }[],
  from: OwnerChangeFrom
) {
  const switches: Record<string, unknown> = {};
  let terms: unknown;
  for (const { def, value } of checked) {
    const v = value ?? def.default;
    if (def.key === "vocabulary") {
      terms = v;
    } else if (def.store === "voice") {
      switches[switchOf(def.key)] = v;
    } else if (def.key === "voice.heyLifeTranscriber") {
      switches.heyLifeTranscriber = v;
    } else if (def.key === "voice.transcriber" && from !== "setup") {
      const transcriber = VoiceTranscriber.nullable().safeParse(v);
      switches.transcriber = effectiveVoiceTranscriberOf(
        transcriber.success ? (transcriber.data ?? undefined) : undefined
      );
    }
  }
  try {
    if (Object.keys(switches).length > 0) {
      await writeVoiceServer({
        body: switches,
        method: "PUT",
        path: "/switches",
        timeoutS: 10,
      });
    }
    if (terms !== undefined) {
      await writeVoiceServer({
        body: { terms },
        method: "PUT",
        path: "/vocabulary",
        timeoutS: 10,
      });
    }
  } catch (error) {
    throw new Error(
      `Not done: the voice server didn't take it (${error instanceof Error ? error.message : String(error)}).`,
      { cause: error }
    );
  }
}

/**
 * `changes`, with the day Photos' describing starts (`describePhotos.from`, his today) when they add the Photos source
 * and none is set: a source's default lives here, never in a setup screen (#2566).
 */
function withPhotosStartOf(changes: readonly SettingChange[], now: Settings) {
  const sources = changes.find((c) => c.key === "sources")?.value;
  const photosNames = SOURCES.filter((s) => s.photos).map((s) => s.name);
  const isAdded =
    Array.isArray(sources) &&
    photosNames.some((n) => sources.includes(n) && !now.sources.includes(n));
  return isAdded &&
    !now.describePhotos &&
    !changes.some((c) => c.key === "describePhotos.from")
    ? [
        ...changes,
        {
          key: "describePhotos.from",
          value: dayNow(),
        },
      ]
    : changes;
}

/** Enforces host capability and OpenRouter key prerequisites when changing `voice.transcriber`. */
function assertVoiceTranscriberChange(value: unknown, from: OwnerChangeFrom) {
  if (value === "hybrid" && from !== "setup" && !hostPlatform.isCapableHere()) {
    throw new Error(
      "Not done: `hybrid` needs a Mac that supports local speech; use `mai` for cloud-only transcription."
    );
  }
  if ((value === "hybrid" || value === "mai") && !readOpenRouterKey()) {
    throw new Error(
      "Not done: connect OpenRouter on your Mac before turning on cloud transcription."
    );
  }
}

/** Syncs voice switches and (on speech or recognition changes outside setup) restarts voice so credentials/scope activate or revoke promptly. */
async function syncVoiceAfterSettings(
  checked: readonly { def: SettingDefinition }[],
  from: OwnerChangeFrom,
  saved: Settings
) {
  const keys = new Set(checked.map(({ def }) => def.key));
  if (keys.has("engine")) {
    await reconcileVoiceSwitches(saved, { tries: 1 });
  }
  if (keys.has("search.semanticModel")) {
    if (saved.search?.semanticModel === false) {
      cancelEmbedderModelDownload();
    } else {
      retryEmbedderModelDownload();
    }
    if (from !== "setup" && hasVoiceJobs()) {
      await voiceStart();
    }
  }
  if (
    from !== "setup" &&
    (keys.has("voice.transcriber") ||
      keys.has("voice.speakers") ||
      keys.has("voice.heyLifeTranscriber") ||
      keys.has("phone.dictation")) &&
    hasVoiceJobs()
  ) {
    const states = await voiceStart();
    if (states.server === "restarted") {
      await reconcileVoiceSwitches(saved, { tries: 5, waitMs: SECOND });
    }
  }
}

/**
 * His change to one or more settings, from `from`, allowed by `allowedBy` (his words, his tap, his answer). Refused,
 * changing nothing, when a key is not a setting, a value does not fit, a `typed` setting comes on spoken words or through an agent, or a
 * change that needs his confirm comes without it, or the voice server refuses its part. The voice server is written
 * first (`writeVoice`), then settings.json's changes at once, in one whole write; then one owner change per key.
 * Returns each setting as it now stands, with its default.
 */
export async function changeSetting(...a: Parameters<typeof changeSettingOf>) {
  return (await changeSettingOf(...a)).map(({ changed: _, ...now }) => now);
}

/** Display-only live probes cached briefly per scope and settings generation; writes invalidate immediately. */
const DISPLAY_PROBE_TTL_MS = 15_000;
const DISPLAY_PROBE_MAX_ENTRIES = 64;
let settingsProbeGeneration = 0;
const displayProbeClearers: (() => void)[] = [];

const makeDisplayProbeCache = <T>() => {
  const entries = new Map<string, { at: number; value: T }>();
  displayProbeClearers.push(() => {
    entries.clear();
  });
  return (key: string, load: () => Promise<T>): Promise<T> => {
    const now = clock().getTime();
    const hit = entries.get(key);
    if (hit !== undefined && now - hit.at < DISPLAY_PROBE_TTL_MS) {
      return Promise.resolve(hit.value);
    }
    return load().then((value) => {
      if (entries.size >= DISPLAY_PROBE_MAX_ENTRIES) {
        entries.clear();
      }
      entries.set(key, { at: clock().getTime(), value });
      return value;
    });
  };
};

const clearDisplayProbes = () => {
  settingsProbeGeneration += 1;
  for (const clear of displayProbeClearers) {
    clear();
  }
};

const cachedStepsProbe =
  makeDisplayProbeCache<Awaited<ReturnType<typeof readMacStepStatuses>>>();
const cachedOpenRouterProbe = makeDisplayProbeCache<
  OpenRouterOverlay | undefined
>();
const cachedHostPowerProbe =
  makeDisplayProbeCache<Awaited<ReturnType<typeof readHostPower>>>();

const readDefaultHost = async (windows: boolean, scopeKey: string) => ({
  hostPower: await cachedHostPowerProbe(scopeKey, () =>
    readHostPower(hostPlatformFor(windows).power)
  ),
  // Unlock state changes outside changeSettingOf (iPhone sends key), so never cache it.
  ...(!windows ? { hostUnlock: await readUnlock() } : {}),
});

/** The one writer of a setting (see `changeSetting`), also saying of each whether its value moved. */
export async function changeSettingOf(
  changes: readonly SettingChange[],
  allowedBy: string,
  from: OwnerChangeFrom,
  confirmed?: SettingConfirmed,
  setupChoice?: EngineChoice
) {
  if (changes.length === 0) {
    throw new Error("Not done: name a setting to change.");
  }
  const current = settings();
  const checked = withPhotosStartOf(changes, current).map(checkedOf);
  const before = await readValuesNow(
    checked.map(({ def }) => def),
    current
  );
  for (const [i, { def, value }] of checked.entries()) {
    const rules = changeRulesOf(def, before[i], value);
    // An agent's words come from its assignment, which keeps no record of whether he typed or said them.
    if (rules.has("typed") && (from === "spoken" || from === "agent")) {
      throw new Error(
        `Not done: \`${def.key}\` changes only on typed words or a tap; ask him to type it or change it in Settings.`
      );
    }
    if (rules.has("confirm") && !confirmed) {
      throw new Error(
        `Not done: \`${def.key}\` needs his "Are you sure?" first: his tap in Settings, or \`--yes\` in the terminal.`
      );
    }
    if (def.store === "ledger" && off("todoList")) {
      throw new Error(`Not done: ${off("todoList")}`);
    }
  }
  for (const { def, value } of checked) {
    if (def.key === "voice.transcriber") {
      assertVoiceTranscriberChange(value, from);
    }
    if (
      def.key === "phone.dictation" &&
      value === "remote" &&
      readOpenRouterKey() === undefined
    ) {
      throw new Error(
        "Not done: connect OpenRouter on your Mac before turning on remote dictation."
      );
    }
    if (
      def.key === "voice.heyLifeTranscriber" &&
      value === "mai" &&
      readOpenRouterKey() === undefined
    ) {
      throw new Error(
        "Not done: connect OpenRouter on your Mac before choosing MAI for Hey Life."
      );
    }
  }
  await writeVoice(checked, from);
  const inFile = checked.filter(({ def }) => def.store === "settings");
  let saved = current;
  if (inFile.length > 0) {
    try {
      setSettings((now) => {
        const next = inFile.reduce<Record<string, unknown>>(
          (all, { def, value }) => settingsWithOf(all, def, value),
          now
        );
        // The setup command precedes sign-in. Record only intent, never credentials or a guessed model.
        // Check the latest settings under the writer lock so a concurrent manual choice wins.
        if (
          from === "setup" &&
          confirmed?.by === "tap" &&
          setupChoice !== undefined &&
          isObject(next.agentService) &&
          (now.agentService === undefined || isOn("agentService")) &&
          now.agentService?.defaultSelection === undefined
        ) {
          next.agentService = {
            ...next.agentService,
            setupProvider:
              setupChoice === "openrouter"
                ? "none"
                : setupChoice === "codex"
                  ? "codex"
                  : "claudeAgent",
          };
        }
        // A part gone from `next` is removed (null), not kept from `now`.
        return Object.fromEntries(
          Object.keys({ ...now, ...next }).map((k) => [k, next[k] ?? null])
        );
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        throw new TypeError(`Not done: ${z.prettifyError(error)}`, {
          cause: error,
        });
      }
      throw error;
    }
    saved = settings();
    if (inFile.some(({ def }) => def.key === "updateChecks")) {
      writeUpdateChecksPolicy(saved.updateChecks !== false);
    }
    if (
      inFile.some(
        ({ def }) => def.key === "connector" || def.key.startsWith("connector.")
      )
    ) {
      writeConnectorOriginPolicy(
        saved.connector?.off === true
          ? { off: true }
          : { off: false, origin: saved.connector?.origin }
      );
    }
  }
  await syncVoiceAfterSettings(checked, from, saved);
  // One ledger setting today (`autoAdd`): its lines append in order.
  await Promise.all(
    checked
      .filter(({ def }) => def.store === "ledger")
      .map(({ def, value }) =>
        setAutoAdd(Boolean(value ?? def.default), allowedBy)
      )
  );
  const after = await readValuesNow(
    checked.map(({ def }) => def),
    saved
  );
  for (const [i, { def, value }] of checked.entries()) {
    const was = shownOf(before[i]);
    recordOwnerChange({
      act: "setting",
      allowedBy,
      from,
      ref: def.key,
      what:
        value === null
          ? `${def.key} reset to default ${shownOf(def.default)} (was ${was})`
          : `${def.key} set to ${shownOf(after[i])} (was ${was})`,
    });
  }
  clearDisplayProbes();
  return checked.map(({ def }, i) => ({
    // Whether its value moved: a write receipt names only these.
    changed: shownOf(before[i]) !== shownOf(after[i]),
    default: def.default,
    key: def.key,
    value: after[i],
  }));
}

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

/** His profile from truth/ (`me.md` + owner entry in `people.yaml`), for Settings → Profile. */
function readProfile() {
  const me = readMeSync();
  const owner = readOwnerEntry();
  return {
    about: me?.about ?? null,
    called: owner ? ownerNameOf(owner) : null,
    goals: goalsOf(me?.goals).map((g, i) => ({
      number: i + 1,
      projects: g.projects,
      text: g.text,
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
type OpenRouterOverlay = ReturnType<typeof openRouterSettingOverlay>;

const loadOpenRouterOverlay = async (
  current: Settings
): Promise<OpenRouterOverlay> => {
  const catalog = await readOpenRouterCatalog();
  if (catalog) await ensureModelEndpoints(DEFAULT_OPENROUTER_MODEL, catalog);
  return openRouterSettingOverlay(
    current.openrouter?.speed ?? "balanced",
    catalog
  );
};

const readOpenRouterOverlay = (
  defs: readonly SettingDefinition[],
  current: Settings
): Promise<OpenRouterOverlay> | undefined => {
  const isOpenRouterActive =
    current.engine === "openrouter" || current.backfillEngine === "openrouter";
  const hasOpenRouterRow = defs.some(
    (d): boolean => d.key === "openrouter.speed"
  );
  return isOpenRouterActive && hasOpenRouterRow
    ? loadOpenRouterOverlay(current)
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
  if (d.key === "memoryTier") {
    const lines: string[] = [];
    for (const engine of new Set([current.engine, current.backfillEngine])) {
      if (engine !== "claude" && engine !== "codex") continue;
      const levels = new Set(
        (["fast", "main", "deep"] as const).map((tier) => {
          const { model, effort } = llmFor(tier, engine);
          return effort ? `${model} (${effort})` : model;
        })
      );
      lines.push(
        `${engine === "codex" ? "ChatGPT" : "Claude"} · ${[...levels].join(", ")}`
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
  if (hasAgentChoices(d)) {
    const now = clock();
    const provider = service?.setupProvider;
    const setup =
      provider === "codex"
        ? "ChatGPT from setup"
        : provider === "claudeAgent"
          ? "Claude from setup"
          : "None";
    const choices = selectionChoicesOf(catalog);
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
        caption,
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
      caption: parts.length > 0 ? parts.join(" ") : d.caption,
      choices: [{ label: setup, value: null }, ...choices],
    };
  }
  return { caption: d.caption, choices: d.choices };
};

/**
 * Where an assistant (Claude, ChatGPT, any MCP client) adds Life: the connector's `/mcp` on the address a tunnel or the
 * web address gave it. None while the connector is off or only this Mac reaches it (its loopback origin).
 */
export function connectorAddressOf(origin: string | undefined): {
  connectorAddress?: string;
} {
  return origin && !isLoopbackOrigin(origin)
    ? { connectorAddress: `${origin}/mcp` }
    : {};
}

/** Probe only a requested destination, never all integrations when opening Settings. */
async function readDestinationAccess(
  key: string | undefined,
  windows: boolean
) {
  const { todoList, appointmentsCalendar } = settings();
  try {
    if (
      key === "todoList" &&
      todoList &&
      !(windows && todoList.backend === "reminders")
    )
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

export async function readSettingsView(
  q: z.infer<typeof SettingsQuery> = {},
  readStatuses = readMacStepStatuses,
  windows = hostPlatform.windows,
  readHost?: () => Promise<{
    hostPower: unknown;
    hostUnlock?: unknown;
  }>
) {
  const platform = hostPlatformFor(windows);
  const { words } = platform;
  const defs = SETTING_DEFINITIONS.filter(
    (d) =>
      (q.key === undefined || d.key === q.key) &&
      (q.section === undefined || d.section === q.section)
  );
  if (q.key !== undefined && defs.length === 0) {
    throw new Error(
      `Not done: no setting \`${q.key}\`. Settings: ${keysNear(q.key)}.`
    );
  }
  const steps = macStepsOf().filter(
    (m) =>
      (q.key === undefined && (q.section ?? m.section) === m.section) ||
      defs.some((d) => d.macStep === m.id)
  );
  const current = settings();
  const reason = autoAddReason(defs) ?? null;
  const choicesNow = reminderChoices(windows);
  const scopeKey = `${settingsProbeGeneration}:${windows ? 1 : 0}:${q.key ?? ""}:${q.section ?? ""}:${JSON.stringify(current)}`;
  const unlockSteps = steps.filter((m) => m.id === "unlock");
  const cachedSteps = steps.filter((m) => m.id !== "unlock");
  const [values, cachedStatuses, unlockStatuses, openRouterOverlay, access] =
    await Promise.all([
      readValuesNow(defs, current, reason),
      cachedSteps.length > 0
        ? readStatuses === readMacStepStatuses
          ? cachedStepsProbe(scopeKey, () =>
              readStatuses(cachedSteps, undefined, current)
            )
          : readStatuses(cachedSteps, undefined, current)
        : new Map<string, MacStepStatus>(),
      // Unlock step status changes outside changeSettingOf (iPhone sends key), so always read fresh.
      unlockSteps.length > 0
        ? readStatuses(unlockSteps, undefined, current)
        : new Map<string, MacStepStatus>(),
      cachedOpenRouterProbe(scopeKey, () =>
        Promise.resolve(readOpenRouterOverlay(defs, current))
      ),
      readDestinationAccess(q.key, windows),
    ]);
  const statuses = new Map([...cachedStatuses, ...unlockStatuses]);
  const listOn =
    Boolean(current.todoList) &&
    !(windows && current.todoList?.backend === "reminders");
  const zone =
    listOn && current.todoList?.backend === "reminders"
      ? ` ${reminderZone()}.`
      : "";
  const destinationCaptions = new Map([
    ["todoList", choicesNow.list + zone + (listOn ? " " + access : "")],
    [
      "appointmentsCalendar",
      choicesNow.calendar + (current.appointmentsCalendar ? " " + access : ""),
    ],
  ]);
  const includes = (section: string) =>
    q.key === undefined && (q.section ?? section) === section;
  const needsAIOverview =
    includes("ai") || includes("agents") || defs.some(hasAgentChoices);
  const catalog = needsAIOverview ? readAgentChoices() : undefined;
  const aiOverview = needsAIOverview
    ? readAIAccountsOverview({ catalog, current, words })
    : undefined;
  const rows = defs.map((d, i) => {
    const value = values[i];
    const stepStatus = d.macStep ? statuses.get(d.macStep) : undefined;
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
      ...(d.hasLiveDefault ? { hasLiveDefault: true } : {}),
      info: {
        ...d.info,
        default: words(d.info.default),
        effect: words(d.info.effect),
        title: words(d.info.title),
        what: words(d.info.what),
        ...(d.info.note ? { note: words(d.info.note) } : {}),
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
      ...(d.unit !== undefined ? { unit: d.unit } : {}),
      value,
    };
  });
  const visibleSteps = steps.filter((step) => statuses.has(step.id));
  const hiddenFromMemory = hiddenSourcesLineOf();
  return {
    ...((includes("ai") || includes("agents")) && aiOverview !== undefined
      ? { aiOverview }
      : {}),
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
    }),
    ...(includes("profile") && { profile: readProfile() }),
    // The sources he hid from memory, as the fact an agent reads (`hiddenSourcesLineOf`).
    ...(includes("sources") &&
      hiddenFromMemory !== undefined && { hiddenFromMemory }),
    // What never sleep is doing now (Your Mac / Your PC's live line); unlock stays uncached.
    ...(includes("host") &&
      (readHost ? await readHost() : await readDefaultHost(windows, scopeKey))),
    sections: SETTING_SECTIONS.filter(
      (s) =>
        defs.some((d) => d.section === s.id) ||
        steps.some((m) => m.section === s.id)
    ).map((section) => ({
      ...section,
      title: platform.sectionTitle(section.id, section.title),
    })),
    settings: rows,
  };
}
