import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { writeWhole } from "./files";
import {
  AgentRole,
  Engine,
  RuntimeName,
  SourceName,
  WebSearchProviderName,
} from "./names";
import { recordOwnerChange } from "./owner-changes";
import { LIFE_STATE_DIR } from "./paths";
import { CLAUDE_HOME, HOME, isOwnLife } from "./platform";
import {
  PREFERENCE_DEFAULTS,
  PreferenceChange,
  Preferences,
  preferenceChangeLineOf,
  preferencesAfter,
} from "./preferences";

// What makes one install differ from another, in one file: who it serves, where its parts are, what is turned on.
// Secrets are not here: they stay in the environment (`.env` for a checkout, the app passes them to the helper). A
// part left out is off. A test run reads its own (apps/server/src/test-data/state/settings.json), never his.

export const SETTINGS = join(LIFE_STATE_DIR, "settings.json");

/** A turning light of the edge: how strong, how fast and which way it turns, and where its bright part peaks and ends (0–1 of a turn). */
const AuraLight = z
  .object({
    clockwise: z.boolean(),
    end: z.number().min(0.02).max(1),
    /** How much brighter than the state's brightness its bright part is. */
    gain: z.number().min(0).max(5),
    opacity: z.number().min(0).max(1),
    peak: z.number().min(0.01).max(0.99),
    /** One turn at speed 1. */
    seconds: z.number().min(1).max(120),
  })
  .strict()
  .refine((l) => l.peak < l.end, { message: "`peak` comes before `end`" });

/** The edge in one state: how fast its lights turn, how bright it is, its glow's width and blur, how far cream moves toward the colour, how much of the lights and of the pool show. */
const AuraState = z
  .object({
    blur: z.number().min(0).max(40),
    brightness: z.number().min(0).max(1),
    colour: z.number().min(0).max(1),
    glow: z.number().min(0).max(40),
    lights: z.number().min(0).max(1),
    pool: z.number().min(0).max(1),
    speed: z.number().min(0).max(4),
  })
  .strict();

/**
 * The edge's look as he tuned it (the halo settings, his ask of 26 Nov 2026): every value the phone's edge uses
 * (`EdgeView.swift`, whose `AuraSetting.standard` is the look when absent). Kept so a developer can make it the
 * default. Its ranges only keep the phone safe (no blur or width it cannot draw, no turn faster than a second).
 */
export const Aura = z
  .object({
    arc: AuraLight,
    /** One of the aura's ten colours, by its place (`AuraSetting.choices`). */
    colour: z.number().int().min(0).max(9),
    glowOpacity: z.number().min(0).max(1),
    lights: z.tuple([AuraLight, AuraLight]),
    /** The fine border; width 0 is none. */
    line: z
      .object({
        opacity: z.number().min(0).max(1),
        width: z.number().min(0).max(4),
      })
      .strict(),
    /** The pool of light by the field: its radius in points. */
    poolRadius: z.number().min(40).max(600),
    /** The still rings' strength: the calm one, and the working one. */
    rings: z
      .object({
        calm: z.number().min(0).max(1),
        work: z.number().min(0).max(1),
      })
      .strict(),
    states: z
      .object({
        rest: AuraState,
        speaking: AuraState,
        still: AuraState,
        working: AuraState,
      })
      .strict(),
  })
  .strict();

/** A currency's ISO code: THB, EUR. */
export const Currency = z.string().regex(/^[A-Z]{3}$/, "an ISO code: THB, EUR");

/** Who pays when not him: a project or an organization (or person) of his directory, by its ref. */
export const PayerRef = z.string().regex(/^(?:person|project):[\w.-]+$/);

/**
 * The apps he pays with (his yes of 28 Nov 2026): a payment card whose `amount` need is in an entry's currency, for its
 * payer (absent: him), shows that app (`needsShownOf`); an entry with no payer serves any payer with none of its own.
 * Never defaulted.
 */
export const PayWith = z
  .array(
    z
      .object({
        // The `app` need's own two fields (`memory/needs.ts`), which core cannot import.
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
 * go out from Messaging (chat acts, `host/chat-acts.ts`). Set from his phone alone (`change_setting`'s `messaging`, Face
 * ID there to turn one on); a network left out is off.
 */
export const MessagingSignals = z
  .object({
    readReceipts: z.partialRecord(SourceName, z.boolean()).optional(),
    typing: z.partialRecord(SourceName, z.boolean()).optional(),
  })
  .strict();
export type MessagingSignals = z.infer<typeof MessagingSignals>;

export const Settings = z
  .object({
    /** Who mails him his agents' reports: the night judges them; the arrival reader skips them, message by message. */
    agentReportSenders: z.array(z.email()).default([]),
    /** His calendar (Google's, through `gog` as `account`) that Life keeps its appointments in, marked unconfirmed (`host/appointments-calendar.ts`); the voice naming also reads its events of a recording's day (`memory/naming-day.ts`). */
    appointmentsCalendar: z
      .object({ account: z.string(), calendar: z.string() })
      .strict()
      .optional(),
    /** The edge's look he saved from the halo settings (`change_setting`); absent, the phone's default. */
    aura: Aura.optional(),
    /** The model runner for imports and historical model backfills; absent, his `engine` (`readBackfillEngine`). */
    backfillEngine: Engine.optional(),
    /**
     * The local day (`YYYY-MM-DD`) the backfill reads his history from: absent means no backfill. His pick of a range in
     * setup is the approval; the month's amount and the quota's reserve bound it (`host/backfill.ts`).
     */
    backfillFrom: z.iso.date().optional(),
    /**
     * The daily restic snapshot (`backup.ts`): its repository, and `password`, the shell command an older setting stored
     * that prints it (a command needs a `sh`: the Mac only). Left out, restic reads Life's key file itself
     * (`SECRETS.backupKey`). Without the setting there is no backup.
     */
    backup: z
      .object({ password: z.string().optional(), repository: z.string() })
      .strict()
      .optional(),
    /**
     * What Life may spend in a month, in billed dollars (his subscriptions don't count), changed by his word
     * (`change_setting`, his yes of 25 Nov 2026). Asked once before it is passed (a fix ask); past it, background work
     * slows, recording and answering never stop; one piece of work stops at 2% of it (`spendingStopOf`, `host/spending.ts`).
     * Absent means no amount: no stop.
     */
    budget: z.object({ monthlyUsd: z.number().positive() }).strict().optional(),
    /**
     * The connector (/mcp), its sign-in (Life's own issuer, `oauth.ts`) and the Mac link: on unless `false`. Absent, its
     * origin is this Mac's loopback (`connector`, `host/http/http.ts`).
     */
    connector: z
      .union([
        z.literal(false),
        z
          .object({
            /** Its public address (a tunnel's), where clients off this Mac reach /mcp. */
            origin: z.url(),
          })
          .strict(),
      ])
      .optional(),
    /**
     * The Mac writes a description of each photo taken from this local day on (`host/describe-photos.ts`); a local
     * model, no image leaves it. Without it, none.
     */
    describePhotos: z.object({ from: z.iso.date() }).strict().optional(),
    /**
     * The desk (`apps/server/src/desk/`): Life starts and wakes his registered agents. Absent means off: the app starts
     * no desk helper and no desk code runs. `runtimes`: per runtime, the model (and effort) a registered agent runs
     * with when it names none; none given, the runtime's own default. `defaultRuntime`: a start that names none; left
     * out, pi (`BUILT_IN_RUNTIME`: every install has it, so nothing asks for Claude or Codex).
     * `roleRuntimes`: per standing role (`AgentRole`), the runtime its agent starts on when the start names none; a role
     * left out, and every worker, takes `defaultRuntime` (the owner's word of 22 Nov 2026). A runtime named here
     * that can't run falls to pi (`desk/runtimes/runtime-fallback.ts`).
     * `agentPostRepos`: the GitHub repos (`owner/name`) where an agent of his own Life may comment, open an issue or review
     * by itself, each post ending with `AGENT_POST_SIGNATURE` (`desk/runtimes/send-guard.ts`); absent means none.
     * `agentsRepo`: his agents' git repo (an absolute path): each assignment's notes file, under `assignments/`, and each
     * agent's home, committed by the desk after each turn; absent, the notes files live under the desk's own folders and
     * nothing is committed.
     * `claudeApp`: the Claude app (an absolute path to its `.app`) his "Continue on your Mac" opens a Claude agent's session in; left out,
     * `/Applications/Claude.app`. Two Claude apps share one bundle id, so it is named by path (22 Nov 2026).
     * `claudeLogin`: the Claude Code login his own agents' Claude sessions run on (`CLAUDE_CONFIG_DIR`, as T3's provider
     * instances point theirs), and the account it must be signed in as: on another, or signed out, no Claude session
     * starts (`readClaudeBlock`). Left out, Claude Code's default login (`~/.claude`).
     * `webSearch`: the providers `web_search` asks, in order, for an agent of his own Life on pi (`web-search/`); one
     * whose key his environment lacks is skipped. Left out, Life's chain (`WEB_SEARCH_CHAIN`, the owner's word of 22 Nov
     * 2026).
     * `t3Seat`: his own T3 Code install as the seat of a matter's coding step (plan step 7, #2040; `desk/t3/t3-thread.ts`):
     * the T3 provider instance, model and model options its threads run on. Left out, no T3 code runs: pi codes in
     * its own worktree (`desk/t3/coding-worktree.ts`).
     * `lifeWork`: on the Life of the one who builds it (his word of 5 Dec 2026), his two T3 threads working on Life's
     * code, by id: a bug he reports or a feature he asks of Life in Ask Life goes to `ui` when only its look or screens
     * change, else to `core` (`desk/t3/life-work.ts`). Left out, the main session hands a bug to the caretaker.
     * `asksAnsweredBy`: the paired agent (`bun life pair <name>`) that answers Ask Life instead of the main session
     * (`desk/main-session/main-session-outside.ts`; his T3 trial, his yes of 4 Dec 2026): his asks reach it as `ask.received`, its
     * answer comes back by `answer_ask`. Left out, the main session answers.
     */
    desk: z
      .object({
        agentPostRepos: z
          .array(z.string().regex(/^[\w.-]+\/[\w.-]+$/))
          .optional(),
        agentsRepo: z
          .string()
          .refine(isAbsolute, "an absolute path")
          .optional(),
        asksAnsweredBy: z.string().min(1).optional(),
        claudeApp: z.string().refine(isAbsolute, "an absolute path").optional(),
        claudeLogin: z
          .object({
            configDir: z.string().refine(isAbsolute, "an absolute path"),
            email: z.email(),
          })
          .strict()
          .optional(),
        defaultRuntime: RuntimeName.optional(),
        lifeWork: z
          .object({ core: z.string().min(1), ui: z.string().min(1) })
          .strict()
          .optional(),
        roleRuntimes: z.partialRecord(AgentRole, RuntimeName).optional(),
        runtimes: z
          .partialRecord(
            RuntimeName,
            z
              .object({
                effort: z.string().min(1).optional(),
                model: z.string().min(1).optional(),
              })
              .strict()
          )
          .default({}),
        t3Seat: z
          .object({
            model: z.string().min(1),
            options: z.record(z.string(), z.string()).optional(),
            provider: z.string().min(1),
          })
          .strict()
          .optional(),
        webSearch: z.array(WebSearchProviderName).min(1).optional(),
      })
      .strict()
      .optional(),
    /** What he calls each device Screen Time reads, by its Biome id (`sources/screen.ts`); one left out shows its platform. */
    deviceNames: z.record(z.string().min(1), z.string().min(1)).optional(),
    /** The model runner the memory steps use: chosen at `init` (`bun life init --engine`); absent, claude (`readEngine`). */
    engine: Engine.optional(),
    /** GitHub's historical read allowlist (owner/name): only these archived repositories remain readable. */
    githubRepos: z
      .array(z.string().regex(/^[\w.-]+\/[\w.-]+$/))
      .min(1)
      .max(5)
      .optional(),
    /** The chat with Life's retired bot (a chat key): its messages were Life's output, never facts. */
    lifeChat: z.string().optional(),
    /** Life's own mail: its sender and the owner's address, the only recipient. Without it nothing is mailed. */
    mail: z.object({ from: z.email(), to: z.email() }).strict().optional(),
    /**
     * The language his memory is written in (asked at the first run beside his name): every prompt's `{{language}}`
     * (`models/prompt-parts.ts`). Quotes stay as said; topic tags stay English. Absent: English, as before the key.
     */
    memoryLanguage: z.string().min(1).default("English"),
    /** His chat signals per network (`MessagingSignals`): absent, every one off. */
    messaging: MessagingSignals.optional(),
    /** The calendar the episodes are projected on (`host/past-calendar.ts`): a Google one through `gog` as `account`, or without one an Apple one through the app's EventKit tool. */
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
        /** The Views and Health sections of pages (`memory/page-format.ts`). */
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
        /** The Between us section of the pages of people close to him (`memory/page-format.ts`). */
        relationships: z.object({}).strict().optional(),
      })
      .strict()
      .optional(),
    /** His preferences (`core/preferences.ts`): only those he changed; the rest are `PREFERENCE_DEFAULTS` (`readPreferences`). */
    preferences: Preferences.optional(),
    /** The folder holding his code repos, `~/` allowed: where a coding step's worktree starts from, in the repo its project names (`readRepoFolder`); never read into memory. */
    reposFolder: z.string().optional(),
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
     * Life's update check (`host/windows/update.ts` on Windows, Sparkle in Life.app): on unless `false`. A Windows install
     * Velopack made reads the release's feed at start and every six hours and applies what it finds once no nightly runs.
     */
    updateChecks: z.boolean().optional(),
    /**
     * Voice's processes on this Mac (`host/voice.ts`): `speakers`, speaker recognition, on unless false; `backups`, the
     * server's daily restic snapshot into Life's backup repository (the `backup` setting), off unless true; `url`,
     * optional override for the voice server's loopback address (absent: `VOICE_URL`).
     */
    voice: z
      .object({
        backups: z.boolean().optional(),
        speakers: z.boolean().optional(),
        url: z.url().optional(),
      })
      .strict()
      .optional(),
    /**
     * Shows a stored voice guess as "probably <name>" when a conversation's words are opened (`fetch`, `memory/voice-guesses.ts`),
     * for sure and likely guesses only, and nowhere else. Absent means off. His yes, with the score's numbers.
     */
    voiceGuessesShown: z.literal(true).optional(),
    /**
     * The voice naming (`memory/voice-naming.ts`): each night guesses who the voices nobody named are, for the parts of
     * long conversations recorded in person, at most 40 calls. A guess is only stored, shown nowhere, and acts on nothing.
     * Needs a voice server with `GET /speakers/voices`. Absent means off: no call is made; what is stored is read all the same.
     */
    voiceNaming: z.literal(true).optional(),
  })
  .strict();
export type Settings = z.infer<typeof Settings>;

/**
 * The keys Life no longer reads, dropped at the read so an older file still parses and its next write loses them: the
 * hand-out's pace, `desk.handOut` (4 Dec 2026: the desk on is the hand-out on), and the connection and conflict reads'
 * add-on, `personal.relationshipReads` (6 Dec 2026: both reads deleted).
 */
/** A JSON object: not null, not an array. */
export const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
/** `v` without `key` when it is an object; anything else as it was, for the schema to refuse. */
const withoutKeyOf = (v: unknown, key: string) => {
  if (!isObject(v)) {
    return v;
  }
  const { [key]: _retired, ...rest } = v;
  return rest;
};
const withoutRetiredOf = (raw: unknown) =>
  isObject(raw)
    ? {
        ...raw,
        ...("desk" in raw && { desk: withoutKeyOf(raw.desk, "handOut") }),
        ...("personal" in raw && {
          personal: withoutKeyOf(raw.personal, "relationshipReads"),
        }),
      }
    : raw;

/** The settings in `path`; a missing file is every default, a corrupt one throws (never a silent switch of engine). */
export function readSettings(path = SETTINGS): Settings {
  const raw = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  return Settings.parse(withoutRetiredOf(raw));
}

/** The paired agent answering Ask Life (`desk.asksAnsweredBy`, his T3 trial), read afresh; never on a second Life's. */
export const asksAnswererOf = (isOwn = isOwnLife()) =>
  isOwn ? readSettings().desk?.asksAnsweredBy : undefined;

/** Whole or not at all: a reader never parses half a file (a bad one stops the watcher and the nightly). */
export function writeSettings(path: string, value: unknown) {
  writeWhole(path, `${JSON.stringify(value, null, 2)}\n`);
}

let read: Settings | undefined;
/** This process's settings, read once. */
export const settings = () => {
  read ??= readSettings();
  return read;
};

/** The Claude Code folder his own agents' Claude sessions live in (`desk.claudeLogin`), else Claude Code's default. */
export const deskClaudeHome = () =>
  settings().desk?.claudeLogin?.configDir ?? CLAUDE_HOME;

/** For a process that outlives settings changes made by other processes (the Windows host): the next `settings()` reads the file again. */
export const rereadSettings = () => {
  read = undefined;
};

/** Writes some parts, keeping the rest (a part set to null is removed: off): the whole is checked before anything is written. */
export function setSettings(
  parts: {
    [K in keyof Settings]?: Settings[K] | null;
  }
) {
  const next = Settings.parse(
    Object.fromEntries(
      Object.entries({ ...readSettings(), ...parts }).filter(
        ([, v]) => v !== null
      )
    )
  );
  writeSettings(SETTINGS, next);
  read = next;
}

/** His preferences as the file holds them now, defaults filled in, read afresh: his `change_setting` applies without a restart. */
export const readPreferences = (): Required<Preferences> => ({
  ...PREFERENCE_DEFAULTS,
  ...readSettings().preferences,
});

/** His monthly amount as the file holds it now, read afresh: his `change_setting` reaches the desk without a restart. */
export const readMonthlyUsd = () => readSettings().budget?.monthlyUsd;

/** Whether his read receipts and his typing go out into `source`'s chats, read afresh: off unless he turned it on. */
export const readMessagingSignals = (source: string) => {
  const m = readSettings().messaging;
  const of = (by?: Partial<Record<string, boolean>>) => by?.[source] === true;
  return { readReceipts: of(m?.readReceipts), typing: of(m?.typing) };
};

/**
 * The model runner the backfill's steps use, read afresh: `backfillEngine`, else his `engine`. Two names for one runner:
 * the backfill may run on another engine than the night, never on none.
 */
export const readBackfillEngine = (
  { backfillEngine, engine }: Settings = readSettings()
): Engine | undefined => backfillEngine ?? engine;

/** What his word may change through `change_setting`: the monthly amount (question 22), in billed dollars, the edge's look (`Aura`), the apps he pays with (`PayWith`, the whole list), the day the backfill reads from (his pick, its approval; `null` stops it), his preferences (`PreferenceChange`, a key at a time; `null` its default), and his chat signals (`MessagingSignals`, the networks named; his phone's alone). Never a safety rule. */
export const SettingChange = z
  .object({
    aura: Aura.optional(),
    backfillFrom: z.iso.date().nullable().optional(),
    messaging: MessagingSignals.optional(),
    monthlyUsd: z.number().positive().max(100_000).optional(),
    payWith: PayWith.optional(),
    preferences: PreferenceChange.optional(),
  })
  .strict();

/** His chat signals after `change`: the networks it names changed, the rest kept. */
const signalsAfter = (
  before: MessagingSignals | undefined,
  change: MessagingSignals
): MessagingSignals => ({
  readReceipts: { ...before?.readReceipts, ...change.readReceipts },
  typing: { ...before?.typing, ...change.typing },
});

/** One owner change per network a chat signals change names. */
function recordSignalChanges(
  change: MessagingSignals | undefined,
  allowedBy: string
) {
  for (const [signal, by] of Object.entries(change ?? {})) {
    for (const [source, isOn] of Object.entries(by ?? {})) {
      recordOwnerChange({
        act: "setting",
        allowedBy,
        ref: `messaging.${signal}.${source}`,
        what: `${signal === "typing" ? "typing" : "read receipts"} ${isOn ? "on" : "off"} for ${source}`,
      });
    }
  }
}

/**
 * His `change_setting`: writes what it names, and keeps each change with what allowed it (`allowedBy`: his words, his
 * app's tap or his answer to a card; the owner changes); the settings it changes as they now stand.
 */
export function changeSetting(
  change: z.infer<typeof SettingChange>,
  allowedBy: string
) {
  const { aura, backfillFrom, messaging, monthlyUsd, payWith, preferences } =
    change;
  if (Object.values(change).every((v) => v === undefined)) {
    throw new Error(
      "Not done: name `monthlyUsd`, `aura`, `payWith`, `backfillFrom`, `preferences` or `messaging`."
    );
  }
  const before = readSettings().preferences;
  const signals = readSettings().messaging;
  setSettings({
    ...(aura !== undefined && { aura }),
    ...(backfillFrom !== undefined && { backfillFrom }),
    ...(messaging !== undefined && {
      messaging: signalsAfter(signals, messaging),
    }),
    ...(monthlyUsd !== undefined && { budget: { monthlyUsd } }),
    ...(payWith !== undefined && {
      payments: { ...readSettings().payments, payWith },
    }),
    ...(preferences !== undefined && {
      preferences: preferencesAfter(before, preferences),
    }),
  });
  for (const [key, value] of Object.entries(preferences ?? {})) {
    if (value !== undefined) {
      recordOwnerChange({
        act: "setting",
        allowedBy,
        ref: `preferences.${key}`,
        what: preferenceChangeLineOf(key as keyof Preferences, value, before),
      });
    }
  }
  recordSignalChanges(messaging, allowedBy);
  for (const [ref, value] of Object.entries(change)) {
    if (value !== undefined && ref !== "preferences" && ref !== "messaging") {
      recordOwnerChange({
        act: "setting",
        allowedBy,
        ref,
        what: `${ref} set to ${JSON.stringify(value)}`,
      });
    }
  }
  return {
    aura: settings().aura,
    backfillFrom: settings().backfillFrom ?? null,
    budget: settings().budget,
    messaging: settings().messaging ?? {},
    payWith: settings().payments?.payWith,
    preferences: { ...PREFERENCE_DEFAULTS, ...settings().preferences },
  };
}

const TILDE = /^~(?=\/|$)/;
/** A path from settings, `~/` expanded. */
export const expand = (path: string) => path.replace(TILDE, HOME);
