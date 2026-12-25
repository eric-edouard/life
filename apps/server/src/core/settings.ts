import { existsSync, readFileSync, copyFileSync, constants } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

import { z } from "zod";

import { AgentRole } from "./agent-role";
import { clock } from "./clock";
import { Reporting } from "./developer-reporting";
import { Engine } from "./engine";
import { keptReader } from "./file-read-cache";
import { writeWhole } from "./files";
import { withSyncLock } from "./lock";
import {
  InstanceId,
  SelectedModel,
  PI_FLASH,
  RETIRED_RUNTIME_INSTANCES,
  isOtherOpenRouterModel,
  SelectionOption,
  SettingSelection,
} from "./model-selection";
import { LIFE_STATE_DIR } from "./paths";
import { HOME, isAppState, isPathInAppState } from "./platform";
import { PREFERENCE_DEFAULTS, Preferences } from "./preferences";
import { SourceName } from "./source-name";

// What makes one install differ from another, in one file: who it serves, where its parts are, what is turned on.
// Secrets are not here: they stay in the environment (`.env` for a checkout, the app passes them to the helper). A
// part left out is off. A test run reads its own (apps/server/src/test-data/state/settings.json), never his.

export const SETTINGS = join(LIFE_STATE_DIR, "settings.json");

/** A currency's ISO code: THB, EUR. */
export const Currency = z.string().regex(/^[A-Z]{3}$/, "an ISO code: THB, EUR");

/** Who pays when not him: a project or an organization (or person) of his directory, by its ref. */
export const PayerRef = z.string().regex(/^(?:person|project):[\w.-]+$/);

/** An agent scope (`agentService.scopes`): one of his areas or projects of `truth/`, as a read subject names it. */
export const ScopeKey = z
  .string()
  .regex(/^(?:area|project):[a-z0-9]+(?:-[a-z0-9]+)*$/);

/**
 * The apps he pays with (his yes of 28 Nov 2026): a payment card whose `amount` need is in an entry's currency, for its
 * payer (absent: him), shows that app (`needsShownOf`); an entry with no payer serves any payer with none of its own.
 * Never defaulted.
 */
export const PayWith = z
  .array(
    z
      .object({
        // The `app` need's own two fields (`memory/asks/needs.ts`), which core cannot import.
        app: z
          .object({
            name: z.string().min(1).max(60),
            /** An https link into the app (a universal link), as the `app` need takes it. */
            url: z.url({ protocol: /^https$/ }),
          })
          .strict(),
        currency: Currency,
        payer: PayerRef.optional(),
      })
      .strict()
  )
  .max(20);
export type PayWith = z.infer<typeof PayWith>;

/**
 * His chat signals per network (a source's name): whether his read receipts (`readReceipts`) and his typing (`typing`)
 * go out from Messaging (chat acts, `host/messaging/chat-acts.ts`). Set from his phone alone
 * (`change_setting`'s `messaging.readReceipts` and `messaging.typing`, Settings’ Read receipts and typing). Each key's default is
 * here, never in a reader: no network, so a network left out is off.
 */
export const MessagingSignals = z
  .object({
    agentReplies: z.boolean().default(false),
    readReceipts: z.partialRecord(SourceName, z.boolean()).default({}),
    typing: z.partialRecord(SourceName, z.boolean()).default({}),
  })
  .strict();
export type MessagingSignals = z.infer<typeof MessagingSignals>;

/** Explicit transcription mode stored in settings (`voice.transcriber`). */
export const VoiceTranscriber = z.enum(["local", "hybrid", "mai"]);
export type VoiceTranscriber = z.infer<typeof VoiceTranscriber>;
/** Whether his choice needs speech installed on this computer: alone, or beside the cloud's. */
export const usesLocalSpeech = (
  transcriber: VoiceTranscriber | undefined
): boolean => transcriber === "local" || transcriber === "hybrid";

/** Only for recognizing saved choices during the one-time Flash conversion. */
export const OPENROUTER_MODEL_PATTERN =
  /^(?:~deepseek\/deepseek-(?:flash|pro)-latest|deepseek\/deepseek-v4(?:\.\d+)?-(?:flash|pro)(?:-\d{4})?)$/u;

/** OpenRouter host-selection preference: balanced fp8, cheapest ZDR, or fastest ZDR. */
export const OpenRouterSpeed = z.enum(["balanced", "cheapest", "fastest"]);
export type OpenRouterSpeed = z.infer<typeof OpenRouterSpeed>;

const notificationWords = z.string().trim().min(1).max(240).optional();
const notificationFields = z
  .strictObject({
    body: notificationWords,
    title: notificationWords,
  })
  .optional();

export const Settings = z
  .object({
    /** Who mails him his agents' reports: the night judges them; the arrival reader skips them, message by message. */
    agentReportSenders: z.array(z.email()).default([]),
    /** His calendar (Google's, through `gog` as `account`) that Life keeps its appointments in, marked unconfirmed (`host/outputs/appointments-calendar.ts`); the voice naming also reads its events of a recording's day (`memory/people/naming-day.ts`). */
    appointmentsCalendar: z
      .object({ account: z.string(), calendar: z.string() })
      .strict()
      .optional(),
    /** The model runner for imports and historical model backfills; absent, his `engine` (`readBackfillEngine`). */
    backfillEngine: Engine.optional(),
    /** Who draws the portraits on people's pages; absent, his `engine`, and only when that is Claude (`readPortraitEngine`). No other engine draws one. */
    portraitEngine: Engine.extract(["claude"]).optional(),
    /**
     * The local day (`YYYY-MM-DD`) the backfill reads his history from: absent means no backfill. His pick of a range in
     * setup is the approval; the month's amount and the quota's reserve bound it (`host/night/backfill.ts`).
     */
    backfillFrom: z.iso.date().optional(),
    /**
     * The daily restic snapshot (`backup.ts`): its repository, and `password`, the shell command an older setting stored
     * that prints it (a command needs a `sh`: the Mac only). Left out, restic reads Life's key file itself
     * (`SECRETS.backupKey`). Without the setting there is no backup; `off` alone, with no repository, is his choice to
     * go without one he never set up.
     */
    backup: z
      .object({
        off: z.boolean().optional(),
        password: z.string().optional(),
        repository: z.string().optional(),
      })
      .strict()
      .refine(
        (backup) => backup.off === true || backup.repository !== undefined,
        "a backup that is on needs its repository"
      )
      .optional(),
    /**
     * What Life may spend in a month, in billed dollars (his subscriptions don't count), changed by his word
     * (`change_setting`, his yes of 25 Nov 2026). Asked once before it is passed (a fix ask); past it, background work
     * slows, recording and answering never stop; one piece of work stops at his `workSpendingStopPercent` of it (`spendingStopOf`, `host/health/spending.ts`).
     * Absent means no amount: no stop.
     */
    budget: z
      .object({ monthlyUsd: z.number().positive().max(100_000) })
      .strict()
      .optional(),
    /**
     * The connector (/mcp), its sign-in (Life's own issuer, `oauth.ts`) and the Mac link: on unless `off` is true (legacy `false` reads as `{off:true}`). Absent, its
     * origin is this Mac's loopback (`connector`, `host/http/http.ts`).
     */
    connector: z
      .preprocess(
        (value) => (value === false ? { off: true } : value),
        z
          .object({ off: z.boolean().optional(), origin: z.url().optional() })
          .strict()
      )
      .optional(),
    /**
     * The Mac writes a description of each photo taken from this local day on (`host/watcher/describe-photos.ts`); a local
     * model, no image leaves it. Without it, none.
     */
    describePhotos: z.object({ from: z.iso.date() }).strict().optional(),
    /**
     * The agent service (`apps/server/src/agent-service/`): Life starts and wakes his registered agents. Absent means off: the app starts
     * no agent service helper and no agent service code runs. `defaultSelection`: what a start that names none runs on, a
     * T3 selection as T3 names it (`ModelSelection`: an instance, a model, its options; no model: the instance's default), picked from T3's live catalog
     * (`agent-service-reads/agent-choices.ts`); none set, a start that names none is refused until he picks one.
     * `roleSelections`: per standing role (`AgentRole`), what its agent starts on when the start names none; a role left
     * out, and every worker, takes `defaultSelection` (the owner's word of 22 Nov 2026). A selection T3 no longer offers
     * refuses visibly; nothing runs in its place. Changing either switches the standing agent it names a new instance
     * for, as his `hand_over` would (`followRuntimeSettings`, his word of 9 Dec 2026). `instanceDefaults`: per T3
     * instance, the model and options an agent on it runs with when neither it nor the role's or default selection on
     * that instance names one (his "Models and effort"); else, while T3 lists it, his built-in default for that instance
     * (`BUILT_IN_SELECTIONS`, `agent-service-reads/agent-service-read.ts`), and only without a default or setup pick the first of those T3 lists.
     * `scopes`: per scope of his own, `area:<id>` or `project:<id>` of `truth/` (a matter's projects, their areas and its
     * areas), what a worker for a matter in it starts on (`selection`) and which T3 instances may see its work
     * (`allowed`): a turn on a matter whose scope leaves its instance out is refused before the prompt, and so is a task
     * it delegates elsewhere (`scopeRefusalOf`, `memory/matters/matter-scope.ts`).
     * `agentsRepo`: his agents' git repo (an absolute path): each assignment's notes file, under `assignments/`, and each
     * agent's home, committed by the agent service after each turn; absent, the notes files live under the agent service's own folders and
     * nothing is committed.
     * `claudeLogin`: the Claude Code login folder (`CLAUDE_CONFIG_DIR`) Life's own claude engine calls (pipeline, quota,
     * evals: `models/providers/claude.ts`) run on. Left out, Claude Code's default login (`~/.claude`). `email` is retired and read by nothing: the next write of the key drops it, then it leaves the schema.
     */
    agentService: z
      .object({
        agentsRepo: z
          .string()
          .refine(isAbsolute, "an absolute path")
          .optional(),
        claudeLogin: z
          .object({
            configDir: z.string().refine(isAbsolute, "an absolute path"),
            email: z.email().optional(),
          })
          .strict()
          .optional(),
        /** Let T3 auto-update installed provider CLIs when idle (default false). */
        autoUpdateProviders: z.boolean().optional(),
        /** Compact Codex thread context asynchronously beside active turns (default true; Codex only via patch 0011). */
        backgroundCompaction: z.boolean().optional(),
        /** Hold an OS sleep inhibitor while any agent turn is running (default true). */
        keepAwake: z.boolean().optional(),
        /** Predict the owner's next follow-up in Ask Life's composer (default true). */
        promptSuggestions: z.boolean().optional(),
        defaultSelection: SettingSelection.optional(),
        // Only a setup pick grants this default. OpenRouter alone grants no agent provider.
        setupProvider: z.enum(["codex", "claudeAgent", "none"]).optional(),
        off: z.boolean().optional(),
        requestedWorkSince: z.iso.datetime().optional(),
        instanceDefaults: z
          .record(
            InstanceId,
            z
              .object({
                model: SelectedModel.optional(),
                options: z.array(SelectionOption).optional(),
              })
              .strict()
          )
          .optional(),
        initiative: z
          .object({
            since: z.iso.datetime(),
            requestedSince: z.iso.datetime(),
          })
          .strict()
          .optional(),
        roleSelections: z
          .partialRecord(AgentRole.extract(["main"]), SettingSelection)
          .optional(),
        scopes: z
          .record(
            ScopeKey,
            z
              .object({
                allowed: z.array(InstanceId).min(1).optional(),
                selection: SettingSelection.optional(),
              })
              .strict()
          )
          .optional(),
      })
      .strict()
      .optional(),
    /** What he calls each device Screen Time reads, by its Biome id (`sources/screen/screen.ts`); one left out shows its platform. */
    deviceNames: z.record(z.string().min(1), z.string().min(1)).optional(),
    /** The model runner the memory steps use: chosen at `init` (`bun life init --engine`); absent, claude (`readEngine`). */
    engine: Engine.optional(),
    /** The share used above which discretionary subscription work waits. */
    subscriptionReservePercent: z.number().int().min(0).max(100).optional(),
    /** Explicit working tier on the isolated subscription runner. Judges and metered routes stay fixed. */
    memoryTier: z.enum(["fast", "main", "deep"]).optional(),
    /** GitHub's historical read allowlist (owner/name): only these archived repositories remain readable. */
    githubRepos: z
      .array(z.string().regex(/^[\w.-]+\/[\w.-]+$/))
      .min(1)
      .max(5)
      .optional(),
    /** His host's own controls (Settings, Your Mac / Your PC). */
    host: z
      .object({
        /** Keep the host awake, lid closed included (`host/platform/never-sleep.ts`); on unless `false`. */
        neverSleep: z.boolean().optional(),
        /** His computer's screen on his phone, to click and type there (`host/http/computer-screen.ts`); off unless `true`. */
        screenOnPhone: z.boolean().optional(),
        /** Unlock this Mac from his iPhone with Face ID (`host/platform/unlock-mac.ts`); off unless `true`. */
        unlockFromPhone: z.boolean().optional(),
      })
      .strict()
      .optional(),
    /** The chat with Life's retired bot (a chat key): its messages were Life's output, never facts. */
    lifeChat: z.string().optional(),
    /** Life's own mail: its sender and the owner's address, the only recipient. Without it nothing is mailed. */
    mail: z.object({ from: z.email(), to: z.email() }).strict().optional(),
    /**
     * What memory shows. `hiddenSources`: the sources he hid from memory (`isSourceHidden`,
     * `memory/corrections/hidden-sources.ts`): memory's read doors leave them out; capture, the archive and builders
     * run as before, so showing one again is instant and exact.
     */
    memory: z
      .object({ hiddenSources: z.array(SourceName).optional() })
      .strict()
      .optional(),
    /**
     * The language his memory is written in (asked at the first run beside his name): every prompt's `{{language}}`
     * (`models/prompt-parts.ts`). Quotes stay as said; topic tags stay English. Absent: English, as before the key.
     */
    memoryLanguage: z.string().min(1).default("English"),
    /** His chat signals per network (`MessagingSignals`): absent, every one off. */
    messaging: MessagingSignals.prefault({}),
    /**
     * Life opens when he logs in to his Mac: Life.app registers itself (`SMAppService`, read through `appAnswer`), Windows
     * its run key (`host/windows/supervise.ts`). On unless `false`.
     */
    openAtLogin: z.boolean().optional(),
    /** OpenRouter host-routing preferences for memory and interactive `pi` sessions; absent uses defaults. */
    openrouter: z
      .object({
        speed: OpenRouterSpeed.optional(),
      })
      .strict()
      .optional(),
    /** The calendar the episodes are projected on (`host/outputs/past-calendar.ts`): a Google one through `gog` as `account`, or without one an Apple one through the app's EventKit tool. */
    pastCalendar: z
      .object({ account: z.string().optional(), calendar: z.string() })
      .strict()
      .optional(),
    /**
     * His payments. `backend`, where they come from (`apps/server/src/payments/`): his `money` CLI; on, `read_day` and
     * `read_payments` place each payment in his day; absent (the default), Life shows none. `payWith`, the apps he pays
     * with (`PayWith`, set by his word through `change_setting`).
     */
    payments: z
      .object({
        backend: z.literal("money").optional(),
        payWith: PayWith.optional(),
      })
      .strict()
      .optional(),
    /**
     * The personal add-ons (`core/add-ons.ts`): memory layers about his relationships and himself, each off while its
     * key is absent. Each takes `{}` (its scope fields come later), except `histories`.
     */
    personal: z
      .object({
        /** The Views and Health sections of pages (`memory/pages/page-format.ts`). */
        aboutMe: z.object({}).strict().optional(),
        /**
         * The histories (`personal/histories.ts`): each night reads the closed months from `from` (YYYY-MM) on that it has
         * not read, for whoever has a page.
         */
        histories: z
          .object({ from: z.string().regex(/^\d{4}-\d{2}$/) })
          .strict()
          .optional(),
        /** What each person is like and what repeats between them and him (`personal/personas.ts`). */
        personas: z.object({}).strict().optional(),
        /** The Between us section of the pages of people close to him (`memory/pages/page-format.ts`). */
        relationships: z.object({}).strict().optional(),
      })
      .strict()
      .optional(),
    /**
     * His phones' own settings, kept here so a new phone and every door read the same ones (`read_settings`); his phone
     * reads them and applies them. Absent: the definition's default (`wire/settings/setting-rows.json`).
     */
    phone: z
      .object({
        /** Android only: the Omi sync runs, and starts again after a restart. */
        androidSyncOn: z.boolean().optional(),
        appearance: z.enum(["auto", "dark", "light"]).optional(),
        /** The app's taps and buzzes; on unless false. */
        haptics: z.boolean().optional(),
        /** How Messaging lists his chats: one row per chat, or one per person, their 1:1 chats merged. */
        messagingRows: z.enum(["chat", "person"]).optional(),
        notificationWording: z
          .strictObject({
            answer: notificationFields,
            calendar: notificationFields,
            draftReady: z.strictObject({ title: notificationWords }).optional(),
            exactAlert: notificationFields,
            failure: notificationFields,
            heard: notificationFields,
            requestPreviewUnavailable: notificationFields,
            voiceWaiting: notificationFields,
          })
          .optional(),
        /** Hides the pendant's controls and warnings. */
        noPendant: z.boolean().optional(),
        /** Battery percent under which the phone warns once; 0: never. */
        pendantBatteryWarning: z
          .union([z.literal(0), z.literal(10), z.literal(20), z.literal(30)])
          .optional(),
        /** Ask Life's + offers Current screen (Developer tools); off unless true. */
        composerScreenCapture: z.boolean().optional(),
        /** The pendant's light, sent when it connects. */
        pendantLight: z
          .union([z.literal(10), z.literal(35), z.literal(65), z.literal(100)])
          .optional(),
        /** The pendant's light fully off over `pendantLight` (Developer tools); off unless true. */
        pendantLightOff: z.boolean().optional(),
        /** Siri may ask Life and show his people (`ask_life` with `siri`); on unless false: what it hears passes through Apple. */
        siri: z.boolean().optional(),
        /** Storage percent over which the phone warns once; 0: never. */
        pendantStorageWarning: z
          .union([z.literal(0), z.literal(70), z.literal(80), z.literal(90)])
          .optional(),
      })
      .strict()
      .optional(),
    /** His preferences (`core/preferences.ts`): only those he changed; the rest are `PREFERENCE_DEFAULTS` (`readPreferences`). */
    preferences: Preferences.optional(),
    reporting: Reporting.optional(),
    /** The folder holding his code repos, `~/` allowed: where a coding step's worktree starts from, in the repo its project names (`readRepoFolder`); never read into memory. */
    reposFolder: z.string().optional(),
    /** Search by meaning's on-demand local embedding model (`host/processes/embedder-model.ts`): on unless `false`. */
    search: z
      .object({
        semanticModel: z.boolean().optional(),
      })
      .strict()
      .optional(),
    /**
     * The setup steps he doesn't need (`wire/settings/setup-step-catalog.ts`), by id, so no phone offers them again. Any
     * string: a step retired later must never stop the settings from opening.
     */
    setupSkipped: z.array(z.string().min(1).max(40)).max(50).optional(),
    /** The sources he turned on, by name: no other is read, searched or shown. */
    sources: z.array(SourceName).default([]),
    /**
     * His to-do list, input and output (`apps/server/src/todo-list/`), and its one backend: his Apple Reminders (remctl) or
     * his Google Tasks (`gog` as `account`). On, Life acts there when he asks and reads his changes back;
     * without it (the default), nothing in Life touches either.
     */
    todoList: z
      .discriminatedUnion("backend", [
        z.object({ backend: z.literal("reminders") }).strict(),
        z
          .object({ account: z.string(), backend: z.literal("google") })
          .strict(),
      ])
      .optional(),
    /**
     * Life's update check (`host/windows/update.ts` on Windows, Sparkle in Life.app through `appAnswer`): on unless
     * `false`. A Windows install Velopack made reads the release's feed at start and every six hours and applies what it
     * finds once no nightly runs. Life.app applies the switch on refresh. Its menu can always ask for a check.
     */
    updateChecks: z.boolean().optional(),
    /**
     * The words of his computer's screen (`host/processes/remember-screen.ts`). `remembersWords`: off unless `true`, and off
     * no helper runs. `excludedApps`: the apps he leaves out, by bundle id or name, beside the ones Life always does
     * (`sources/screen/screen-words.ts`).
     */
    screen: z
      .object({
        excludedApps: z.array(z.string().trim().min(1)).optional(),
        remembersWords: z.boolean().optional(),
      })
      .strict()
      .optional(),
    /**
     * Voice's processes on this Mac (`host/processes/voice.ts`): `speakers`, speaker recognition, on unless false; `url`,
     * optional override for the voice server's loopback address (absent: `VOICE_URL`). The voice server snapshots into
     * Life's backup repository whenever `backup` is set.
     */
    voice: z
      .object({
        /**
         * Whose voice counts on a live "Hey Life" send (`voice.heyLifeCheck`): `wake` (absent, default: goes once his
         * voice said "Hey Life", cutting anyone clearly not him and holding messages when any kept word is unconfirmed)
         * or `everything` (every word must be in a clean turn confirmed as his).
         */
        heyLifeCheck: z.enum(["wake", "everything"]).optional(),
        /**
         * On-device "Hey Life" wake-word confidence threshold (`voice.heyLifeThreshold`, 0.50–0.99, default 0.94):
         * higher reduces false triggers while walking or around others; lower catches softer or noisier greetings.
         */
        heyLifeThreshold: z.number().min(0.5).max(0.99).optional(),
        /**
         * How a Hey Life wake clip is transcribed (`voice.heyLifeTranscriber`): `local` (absent) on this computer, or
         * `mai`, the clip alone (the greeting's start to the block's end) to Microsoft MAI on OpenRouter/Azure ZDR,
         * granted to the voice server by `LIFE_WAKE_CLIP_GRANTED` with the key (`host/processes/voice.ts`).
         */
        heyLifeTranscriber: z.enum(["local", "mai"]).optional(),
        /**
         * Whether Life listens to the owner's calls on this computer, both sides (`host/processes/call-sound.ts`): off
         * unless `true`, and off nothing records and the computer asks nothing.
         */
        listensToCalls: z.boolean().optional(),
        speakers: z.boolean().optional(),
        /**
         * His explicit transcription mode (`voice.transcriber`): `local` (on this computer only), `hybrid` (six local
         * languages locally, identified other-language turns via Microsoft MAI on OpenRouter/Azure ZDR on a capable Mac),
         * or `mai` (whole recordings via MAI on OpenRouter/Azure ZDR, explicit cloud-only choice). Legacy `scribe` and
         * `speech` values normalize to undefined on read without rewriting stored data and grant no cloud access.
         */
        transcriber: z
          .preprocess(
            (value) =>
              value === "scribe" || value === "speech" ? undefined : value,
            VoiceTranscriber.optional()
          )
          .optional(),
        url: z.url().optional(),
      })
      .strict()
      .optional(),
    /**
     * Shows a stored voice guess as "probably <name>" when a conversation's words are opened (`fetch`, `memory/people/voice-guesses.ts`),
     * for sure and likely guesses only, and nowhere else. Absent means off. His yes, with the score's numbers.
     */
    voiceGuessesShown: z.literal(true).optional(),
    /**
     * The voice naming (`memory/people/voice-naming.ts`): each night guesses who the voices nobody named are, for the parts of
     * long conversations recorded in person, at most 40 calls. A guess is only stored, shown nowhere, and acts on nothing.
     * Needs a voice server with `GET /speakers/voices`. Absent means off: no call is made; what is stored is read all the same.
     */
    voiceNaming: z.literal(true).optional(),
  })
  .strict();
export type Settings = z.infer<typeof Settings>;

/** A JSON object: not null, not an array. */
export const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * One-time: v0.12 and older kept agents by Life's runtime names; each becomes its T3 instance, with its model and effort.
 * No default runtime meant the memory engine's own (Claude's, Codex's, else pi): said now, or his work could go to another AI.
 * A choice made since stands.
 * A name T3 has no instance for, a retired role, and v0.10's `claudeApp` and `webSearch` are left out: the backup keeps them.
 */
function convertRuntimes(raw: unknown) {
  if (!(isObject(raw) && isObject(raw.agentService))) return false;
  const {
    claudeApp,
    defaultRuntime,
    roleRuntimes,
    runtimes,
    webSearch,
    ...service
  } = raw.agentService;
  if (
    [claudeApp, defaultRuntime, roleRuntimes, runtimes, webSearch].every(
      (v) => v === undefined
    )
  ) {
    return false;
  }
  const selectionOf = (name: unknown) => {
    const known = Object.entries(RETIRED_RUNTIME_INSTANCES).find(
      ([n]) => n === name
    );
    if (!known) return undefined;
    const [runtime, { effort, instanceId }] = known;
    const set = isObject(runtimes) ? runtimes[runtime] : undefined;
    const { effort: value, model }: Record<string, unknown> = isObject(set)
      ? set
      : {};
    return {
      instanceId,
      // pi ran on OpenRouter alone, whose one model is Flash now.
      ...(typeof model === "string"
        ? { model: runtime === "pi" ? PI_FLASH : model }
        : {}),
      ...(typeof value === "string"
        ? { options: [{ id: effort, value }] }
        : {}),
    };
  };
  const instanceDefaults = Object.keys(isObject(runtimes) ? runtimes : {})
    .map(selectionOf)
    .filter((s) => s !== undefined)
    .map(({ instanceId, ...preference }) => [instanceId, preference] as const)
    .filter(([, preference]) => Object.keys(preference).length > 0);
  const { engine } = raw;
  const engineRuntime =
    engine === "claude" || engine === "codex" ? engine : "pi";
  const defaultSelection =
    service.setupProvider === undefined
      ? (selectionOf(defaultRuntime) ?? selectionOf(engineRuntime))
      : undefined;
  const main = isObject(roleRuntimes)
    ? selectionOf(roleRuntimes.main)
    : undefined;
  const newer = (key: string) => (isObject(service[key]) ? service[key] : {});
  raw.agentService = {
    ...(defaultSelection ? { defaultSelection } : {}),
    ...service,
    ...(instanceDefaults.length > 0
      ? {
          instanceDefaults: {
            ...Object.fromEntries(instanceDefaults),
            ...newer("instanceDefaults"),
          },
        }
      : {}),
    ...(main ? { roleSelections: { main, ...newer("roleSelections") } } : {}),
  };
  return true;
}

/** One-time conversion. Only model fields are changed. Reject unrelated invalid data before writing. */
function convertFlash(raw: unknown) {
  if (!isObject(raw)) return false;
  let changed = false;
  const route = raw.openrouter;
  if (
    isObject(route) &&
    typeof route.model === "string" &&
    OPENROUTER_MODEL_PATTERN.test(route.model)
  ) {
    delete route.model;
    if (!Object.keys(route).length) delete raw.openrouter;
    changed = true;
  }
  const service = raw.agentService;
  if (!isObject(service)) return changed;
  const values = (v: unknown) => (isObject(v) ? Object.values(v) : []);
  for (const selection of [
    service.defaultSelection,
    ...values(service.instanceDefaults),
    ...values(service.roleSelections),
    ...values(service.scopes).map((scope) =>
      isObject(scope) ? scope.selection : undefined
    ),
  ]) {
    if (
      isObject(selection) &&
      typeof selection.model === "string" &&
      isOtherOpenRouterModel(selection.model.trim())
    ) {
      selection.model = PI_FLASH;
      changed = true;
    }
  }
  return changed;
}

/** The pacing numbers that are now constants of their rules (his yes of 22 Dec 2026). */
const RETIRED_NUMBERS: readonly string[] = [
  "askWithinDays",
  "autoAddDaily",
  "cardMaxHoldHours",
  "eventWakeGapMinutes",
  "notNowHoldHours",
  "ownPromiseWaitHours",
  "urgentWithinHours",
  "wakeSettleSeconds",
];

/** One-time drop of `RETIRED_NUMBERS`; the backup keeps their values. */
function dropRetiredNumbers(raw: unknown) {
  if (!(isObject(raw) && isObject(raw.preferences))) return false;
  const before = Object.entries(raw.preferences);
  const kept = before.filter(([k]) => !RETIRED_NUMBERS.includes(k));
  if (kept.length === before.length) return false;
  if (kept.length > 0) raw.preferences = Object.fromEntries(kept);
  else delete raw.preferences;
  return true;
}

/** One-time: "Everything" (`low`) is gone; it becomes "Life decides" (his pick of 22 Dec 2026). */
function convertEverything(raw: unknown) {
  if (
    !(isObject(raw) && isObject(raw.preferences)) ||
    raw.preferences.minInterruptImpact !== "low"
  ) {
    return false;
  }
  raw.preferences.minInterruptImpact = "medium";
  return true;
}

/** One-time drop of `phone.dictation` (his yes of 23 Dec 2026): the phone hears it, and asks when in doubt. */
function dropPhoneDictation(raw: unknown) {
  if (
    !(isObject(raw) && isObject(raw.phone)) ||
    raw.phone.dictation === undefined
  ) {
    return false;
  }
  const { dictation: _, ...kept } = raw.phone;
  if (Object.keys(kept).length > 0) raw.phone = kept;
  else delete raw.phone;
  return true;
}

const convertSettings = (raw: unknown) =>
  // Each runs, whatever the others changed.
  [
    convertRuntimes,
    convertFlash,
    dropRetiredNumbers,
    convertEverything,
    dropPhoneDictation,
  ]
    .map((convert) => convert(raw))
    .includes(true);

const WithDailyTodoLimit = z.object({
  preferences: z.object({ autoAddDaily: z.number().int().min(0).max(20) }),
});
const OLD_DAILY_DEFAULT = 3;

/** The daily limit on automatic to-dos he had set, still in `path` and not its old default; read before it is dropped. */
export function readRetiredDailyTodoLimit(path: string): number | undefined {
  let raw: unknown;
  try {
    raw = rawSettings(path);
  } catch {
    // Corrupt settings stop the migration itself, with its own error.
    return undefined;
  }
  const read = WithDailyTodoLimit.safeParse(raw);
  return read.success &&
    read.data.preferences.autoAddDaily !== OLD_DAILY_DEFAULT
    ? read.data.preferences.autoAddDaily
    : undefined;
}

const rawSettings = (path: string): unknown =>
  existsSync(path) ? JSON.parse(readFileSync(path, "utf-8")) : {};

/** Pure check: whether `path` currently contains legacy settings fields requiring `migrateSettingsFile`. */
export function needsSettingsMigration(path = SETTINGS): boolean {
  if (!existsSync(path)) {
    return false;
  }
  try {
    const copy: unknown = JSON.parse(readFileSync(path, "utf-8"));
    return convertSettings(copy);
  } catch {
    return false;
  }
}

/**
 * Explicit settings owner migration (called by host startup admission and staged restore, never inside `readSettings`).
 * Holds `settings.lock`, refuses checkout writes to Life.app's live state (`isAppState`), validates before writing,
 * and saves a dated backup before replacing `settings.json`.
 */
export function migrateSettingsFile(
  path = SETTINGS,
  stateDir = dirname(path),
  options: { staged?: boolean } = {}
): { changed: boolean; settings: Settings } {
  if (!existsSync(path)) {
    return { changed: false, settings: Settings.parse({}) };
  }
  if (
    isPathInAppState(path) ||
    (options.staged !== true && isAppState(stateDir))
  ) {
    if (needsSettingsMigration(path)) {
      throw new Error(
        "settings.json needs migration: only Life.app converts its own state"
      );
    }
    return { changed: false, settings: readSettings(path) };
  }
  return withSyncLock(join(dirname(path), "settings.lock"), () => {
    const raw = rawSettings(path);
    const changed = convertSettings(raw);
    const parsed = Settings.parse(raw);
    if (changed) {
      copyFileSync(
        path,
        `${path}.before-conversion-${clock().toISOString().replaceAll(/[T:]/g, "-")}-${crypto.randomUUID()}`,
        constants.COPYFILE_EXCL
      );
      writeSettings(path, raw);
    }
    return { changed, settings: parsed };
  });
}

/** Pure settings reader: missing file is every default; unmigrated or corrupt file stops the reader without mutating disk. */
export function readSettings(path = SETTINGS): Settings {
  return Settings.parse(rawSettings(path));
}

/** Whole or not at all: a reader never parses half a file (a bad one stops the watcher and the nightly). */
export function writeSettings(path: string, value: unknown) {
  writeWhole(path, `${JSON.stringify(value, null, 2)}\n`);
}

const readKeptSettings = keptReader(readSettings);
/** This process's settings, read again whenever the file changes. */
export const settings = () => readKeptSettings(SETTINGS);

/** The effective state of a service object; absent connector means on, other absent services mean off. */
export const isServiceOn = (value: unknown, defaultOn: boolean) =>
  value === undefined ? defaultOn : isObject(value) && value.off !== true;
export const SERVICE_DEFAULTS = {
  agentService: false,
  backup: false,
  connector: true,
} as const;
export const isAgentServiceOn = (s: Pick<Settings, "agentService">) =>
  isServiceOn(s.agentService, SERVICE_DEFAULTS.agentService);
/** The start of the current requests-only period, unchanged across pauses and restarts. */
export const requestedWorkSince = (): string | undefined =>
  settings().agentService?.requestedWorkSince;

/** The switch preserves pending owner input while starting automatic work from now. */
export const initiativeSince = (): string | undefined =>
  settings().agentService?.initiative?.since;
export const ownerWorkSince = (): string | undefined =>
  requestedWorkSince() ?? settings().agentService?.initiative?.requestedSince;

export const isBackupOn = (s: Pick<Settings, "backup">) =>
  isServiceOn(s.backup, SERVICE_DEFAULTS.backup);
export const isConnectorOn = (s: Pick<Settings, "connector">) =>
  isServiceOn(s.connector, SERVICE_DEFAULTS.connector);

type SettingsInput = z.input<typeof Settings>;
type SettingsParts = {
  [K in keyof SettingsInput]?: SettingsInput[K] | null;
};

/**
 * Writes some parts, keeping the rest (a part set to null is removed: off): the whole is checked before anything is
 * written. One at a time across processes, the file read again under its lock; `parts` may be made from what it holds
 * then. His own changes go through `changeSetting` (`host/settings/settings-gate.ts`); this is for it, seeds and Life's own
 * state (`scripts/gates/imports.test.ts` pins who calls it). `timeoutMs` 0 tries the lock once (`withSyncLock`).
 */
export function setSettings(
  parts: SettingsParts | ((now: Settings) => SettingsParts),
  timeoutMs?: number
) {
  withSyncLock(
    join(LIFE_STATE_DIR, "settings.lock"),
    () => {
      // Read afresh under the write lock, independently of this process's cache.
      const now = readSettings(SETTINGS);
      const next = Settings.parse(
        Object.fromEntries(
          Object.entries({
            ...now,
            ...(typeof parts === "function" ? parts(now) : parts),
          }).filter(([, v]) => v !== null)
        )
      );
      writeSettings(SETTINGS, next);
    },
    undefined,
    timeoutMs
  );
}

/** His preferences as the file holds them now, defaults filled in, read afresh: his `change_setting` applies without a restart. */
export const readPreferences = (): Required<Preferences> => ({
  ...PREFERENCE_DEFAULTS,
  ...settings().preferences,
});

/** Whether he chose Only what I ask: nothing Life thinks of notifies him by itself, whatever sends it. The one check for every sender but the gate, which weighs each card (`gateVerdictOf`). */
export const isOnlyWhatHeAsks = (): boolean =>
  readPreferences().minInterruptImpact === "asked";

/** When enabled ("Draft my replies"), reply-owed matters get a worker on his default runtime even under requests-only. */
export const isAgentRepliesOn = (): boolean =>
  settings().messaging.agentReplies;

/** Whether his phone may show his computer's screen, and a card offer it: off until he turns it on. */
export const isScreenOnPhone = () => settings().host?.screenOnPhone === true;

/** Whether his phone may unlock this computer with the password it keeps: off until he sets it up there. */
export const isUnlockOn = () => settings().host?.unlockFromPhone === true;

/** His monthly amount as the file holds it now, read afresh: his `change_setting` reaches the agent service without a restart. */
export const readMonthlyUsd = () => settings().budget?.monthlyUsd;

/** Whether his read receipts and his typing go out into `source`'s chats, read afresh: off unless he turned it on. */
export const readMessagingSignals = (source: string) => {
  const { readReceipts, typing } = settings().messaging;
  const of = (by: Partial<Record<string, boolean>>) => by[source] === true;
  return { readReceipts: of(readReceipts), typing: of(typing) };
};

/**
 * The model runner the backfill's steps use, read afresh: `backfillEngine`, else his `engine`. Two names for one runner:
 * the backfill may run on another engine than the night, never on none.
 */
export const readBackfillEngine = (
  { backfillEngine, engine }: Settings = settings()
): Engine | undefined => backfillEngine ?? engine;

const TILDE = /^~(?=\/|$)/;
/** A path from settings, `~/` expanded. */
export const expand = (path: string) => path.replace(TILDE, HOME);
