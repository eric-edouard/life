import { isAbsolute } from "node:path";

import { z } from "zod";

import { AGENT_DRIVER_IDS } from "./agent-providers";
import { AgentRole } from "./agent-role";
import { Engine } from "./engine";
import {
  InstanceId,
  SelectedModel,
  SelectionOption,
  SettingSelection,
} from "./model-selection";
import { KindSounds } from "./notification-sound";
import { Preferences } from "./preferences";
import { Reporting } from "./reporting-consent";
import { SourceName } from "./source-name";

// Pure settings schemas and helpers shared by wire/ and core/settings.ts without pulling core-io.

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
 * Default notification level for group chats with no per-chat override (`messaging.groupNotifications`).
 * shortcut: `"mentions"` deferred until `ChatMessage` and source readers populate incoming `mentionsMe`.
 */
export const GroupNotifications = z.enum(["all", "quiet", "off"]);
export type GroupNotifications = z.infer<typeof GroupNotifications>;

/**
 * His chat signals and message notification controls per network (a source's name): whether his read receipts
 * (`readReceipts`) and his typing (`typing`) go out from Messaging (`host/messaging/chat-acts.ts`), whether incoming
 * messages notify (`messageNotifications`), and the default level for group chats (`groupNotifications`). Each key's
 * default is here, never in a reader: no network, so a network left out is off.
 */
export const MessagingSignals = z
  .object({
    agentReplies: z.boolean().default(false),
    groupNotifications: GroupNotifications.default("all"),
    messageNotifications: z.partialRecord(SourceName, z.boolean()).default({}),
    readReceipts: z.partialRecord(SourceName, z.boolean()).default({}),
    typing: z.partialRecord(SourceName, z.boolean()).default({}),
  })
  .strict();
export type MessagingSignals = z.infer<typeof MessagingSignals>;

/** What he keeps of what the pendant hears, as `GET /recording-choice` gives it (`apps/voice-server/openapi.json`). */
export const RecordingChoice = z
  .object({
    at: z.iso.datetime(),
    audio: z.enum(["audio_and_words", "words"]),
    revision: z.number().int().positive(),
    voices: z.enum(["everyone", "my_conversations"]),
  })
  .strict();
export type RecordingChoice = z.infer<typeof RecordingChoice>;

/** Explicit transcription mode stored in settings (`voice.transcriber`). */
export const VoiceTranscriber = z.enum(["local", "hybrid", "mai"]);
export type VoiceTranscriber = z.infer<typeof VoiceTranscriber>;
/** The languages a live voice can be held to; "Automatic": the one it hears. */
export const LIVE_VOICE_LANGUAGES = [
  "Automatic",
  "English (US)",
  "English (UK)",
  "French",
  "Spanish",
  "German",
  "Italian",
  "Portuguese (Brazil)",
  "Dutch",
  "Japanese",
  "Korean",
  "Mandarin Chinese",
  "Hindi",
  "Arabic",
  "Russian",
  "Turkish",
  "Polish",
  "Swedish",
  "Thai",
  "Vietnamese",
] as const;
export const LIVE_VOICE_SPEEDS = [
  "Slower",
  "Normal",
  "Faster",
  "Fastest",
] as const;

/** How he set one provider's live voice; each absent part reads its default (`liveVoiceChoicesOf`). */
export const LiveVoiceChoices = z
  .object({
    language: z.enum(LIVE_VOICE_LANGUAGES).optional(),
    softTicks: z.boolean().optional(),
    speed: z.enum(LIVE_VOICE_SPEEDS).optional(),
    voice: z
      .string()
      .regex(/^[A-Za-z0-9._-]{1,120}$/)
      .optional(),
  })
  .strict();
export type LiveVoiceChoices = z.infer<typeof LiveVoiceChoices>;

/** Whether his choice needs speech installed on this computer: alone, or beside the cloud's. */
export const usesLocalSpeech = (
  transcriber: VoiceTranscriber | undefined
): boolean => transcriber === "local" || transcriber === "hybrid";

/** Only for recognizing saved choices during the one-time Flash conversion. */
export const OPENROUTER_MODEL_PATTERN =
  /^(?:~deepseek\/deepseek-(?:flash|pro)-latest|deepseek\/deepseek-v4(?:\.\d+)?-(?:flash|pro)(?:-\d{4})?)$/u;

/** OpenRouter host-selection preference: balanced fp8, cheapest, or fastest. */
export const OpenRouterSpeed = z.enum(["balanced", "cheapest", "fastest"]);
export type OpenRouterSpeed = z.infer<typeof OpenRouterSpeed>;

/** Access mode for new managed Life agent work (`agentAccess`): absent (`full`), `ask`, or `isolated`. */
export const AgentAccess = z.enum(["full", "ask", "isolated"]);
export type AgentAccess = z.infer<typeof AgentAccess>;

const notificationWords = z.string().trim().min(1).max(240).optional();
const notificationFields = z
  .strictObject({
    body: notificationWords,
    title: notificationWords,
  })
  .optional();

export const Settings = z
  .object({
    /** Access mode for new managed Life agent work: absent means Full Access; `"ask"` asks before commands, file changes or app actions; `"isolated"` only by direct owner tap in Settings. */
    agentAccess: AgentAccess.optional(),
    /** Who mails him his agents' reports: the night judges them; the arrival reader skips them, message by message. */
    agentReportSenders: z.array(z.email()).default([]),
    /** His calendar (Google's, through `gog` as `account`) that Life keeps its appointments in, marked unconfirmed (`host/outputs/appointments-calendar.ts`); the voice naming also reads its events of a recording's day (`memory/people/naming-day.ts`). */
    appointmentsCalendar: z
      .object({ account: z.string(), calendar: z.string() })
      .strict()
      .optional(),
    /** The model runner for imports and historical model backfills; absent, his `engine` (`readBackfillEngine`). */
    backfillEngine: Engine.optional(),
    /** Who draws the portraits on people's pages; absent, his `engine` (`readPortraitEngine`). */
    portraitEngine: Engine.optional(),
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
     * The connector (/mcp), its sign-in (Life's own issuer, `oauth.ts`) and the Mac link: on unless `off` is true. Absent, its
     * origin is this computer's loopback (`connector`, `host/http/http.ts`).
     */
    connector: z
      .object({ off: z.boolean().optional(), origin: z.url().optional() })
      .strict()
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
        /** Compact Codex thread context asynchronously beside active turns (default true) and, between asks, the main session's Claude (patches 0011 and 0018). */
        backgroundCompaction: z.boolean().optional(),
        /** Hold an OS sleep inhibitor while any agent turn is running (default true). */
        keepAwake: z.boolean().optional(),
        /** Predict the owner's next follow-up in Ask Life's composer (default true). */
        promptSuggestions: z.boolean().optional(),
        defaultSelection: SettingSelection.optional(),
        // A setup pick grants this default (Claude, ChatGPT/Codex, or OpenRouter via Pi).
        setupProvider: z.enum([...AGENT_DRIVER_IDS, "none"]).optional(),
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
    /** Only explicit Set up later on a new computer. Blocks provider use until the first engine choice. */
    aiDeferred: z.literal(true).optional(),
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
        /** Let Life sign in to a site without asking, using the connected 1Password vault (`host/site-sign-in/sign-in-by-his-word.ts`); off unless `true`. Changed only by his paired phone or Mac app, never by `change_setting` or any agent. */
        autoSignIn: z.boolean().optional(),
        /** Keep the host awake, lid closed included (`host/platform/never-sleep.ts`); on unless `false`. */
        neverSleep: z.boolean().optional(),
        /** On Mac, use only idle prevention even when a closed-lid grant remains installed. */
        pluggedInOnly: z.boolean().optional(),
        /** His computer's screen on his phone, to click and type there (`host/http/computer-screen.ts`); off unless `true`. */
        screenOnPhone: z.boolean().optional(),
        /** Unlock this Mac from his iPhone with Face ID (`host/platform/unlock-mac.ts`); off unless `true`. */
        unlockFromPhone: z.boolean().optional(),
      })
      .strict()
      .optional(),
    /** The chat with Life's retired bot (a chat key): its messages were Life's output, never facts. */
    lifeChat: z.string().optional(),
    /**
     * The owner's Google account that mails the nightly report to its own address (`mailNightlyReport`). Absent,
     * nothing is mailed. Only his tap turns it on (`changeSetting`).
     */
    nightlyReportAccount: z.email().optional(),
    /** The sender of the reports Life mailed before 28 Dec 2026: read to know them as Life's own, never to send. */
    pastReportSender: z.email().optional(),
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
    /** OpenRouter model and host-routing preferences for memory and interactive `pi` sessions; absent uses defaults. */
    openrouter: z
      .object({
        model: z
          .string()
          .regex(/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:-]*$/iu)
          .optional(),
        mayKeepCopy: z.array(z.string()).optional(),
        speed: OpenRouterSpeed.optional(),
      })
      .strict()
      .optional(),
    /** The calendar the episodes are projected on (`host/outputs/past-calendar.ts`): a Google one through `gog` as `account`, or without one an Apple one through the app's EventKit tool. */
    pastCalendar: z
      .object({ account: z.string().optional(), calendar: z.string() })
      .strict()
      .optional(),
    /** The apps the owner pays with, independent of transaction reads. */
    payments: z
      .object({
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
        /** What each kind of notification plays; a chat's, a card's or a reminder's own sound comes first. */
        notificationSounds: KindSounds.optional(),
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
        /** Siri may ask Life and show his people (`ask_life` with `siri`); off unless true: what it hears passes through Apple. */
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
     * His to-do list, input and output (`apps/server/src/todo-list/`), and its one backend: his Apple Reminders or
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
     * Whether the update on offer is downloaded and checked before he chooses to install it: off unless `true`, and only
     * while `updateChecks` is on. Installing always waits for his choice, on his phone or at the computer.
     */
    updateDownloads: z.boolean().optional(),
    /**
     * Where Photos + local photo descriptions come from: `"local"` (absent, default: this computer's Photos library)
     * or `"satellite"` (pushed from a paired secondary computer; skips local Photos access and local Qwen runs).
     */
    photos: z
      .object({
        source: z.enum(["local", "satellite"]).optional(),
      })
      .strict()
      .optional(),
    /**
     * The words of his computer's screen (`host/processes/remember-screen.ts`). `remembersWords`: off unless `true`, and off
     * no helper runs. `excludedApps`: the apps he leaves out, by bundle id or name, beside the ones Life always does
     * (`sources/screen/screen-words.ts`). `source`: `"local"` (absent, default) or `"satellite"` (pushed from a paired
     * secondary computer; skips local `life-screen words` on this host).
     */
    screen: z
      .object({
        excludedApps: z.array(z.string().trim().min(1)).optional(),
        remembersWords: z.boolean().optional(),
        source: z.enum(["local", "satellite"]).optional(),
      })
      .strict()
      .optional(),
    /**
     * The live voice he talks with (`host/http/live-voice/`): whose it is, and how he set each. Absent `provider`: the first
     * with a key. The keys themselves are `SECRETS.liveVoiceKeys`.
     */
    liveVoice: z
      .object({
        gemini: LiveVoiceChoices.optional(),
        openai: LiveVoiceChoices.optional(),
        provider: z.enum(["openai", "gemini", "off"]).optional(),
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
         * Life's copy of what he keeps of what the pendant hears, as the voice server last took it (`voice.keptVoices`,
         * `voice.keptAudio`). The voice server is started with it (`LIFE_RECORDING_CHOICE`), so an older archive put back
         * follows it before it takes any recording. Absent: he never chose, and everything is kept.
         */
        recordingChoice: RecordingChoice.optional(),
        /** Owner consented to downloading local speech models from Hugging Face and GitHub on this Mac (`voice.speechModelsConsent`). */
        speechModelsConsent: z.boolean().optional(),
        pressInstruction: z.string().trim().min(1).max(8000).optional(),
        speakers: z.boolean().optional(),
        /**
         * His explicit transcription mode (`voice.transcriber`): `local` (on this computer only), `hybrid` (six local
         * languages locally, identified other-language turns via Microsoft MAI on OpenRouter/Azure ZDR on a capable Mac),
         * or `mai` (whole recordings via MAI on OpenRouter/Azure ZDR, explicit cloud-only choice).
         */
        transcriber: VoiceTranscriber.optional(),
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

/** The effective state of a service object; absent connector means on, other absent services mean off. */
export const isServiceOn = (value: unknown, defaultOn: boolean) =>
  value === undefined ? defaultOn : isObject(value) && value.off !== true;
export const SERVICE_DEFAULTS = {
  agentService: false,
  backup: false,
  connector: true,
} as const;
