import { z } from "zod";

import { clock } from "../../core/clock";
import { isObject } from "../../core/json";
import { PREFERENCE_DEFAULTS } from "../../core/preferences";
import {
  isServiceOn,
  RecordingChoice,
  SERVICE_DEFAULTS,
  Settings,
} from "../../core/settings-schema";
import { FIXED_MAC_STEPS } from "./mac-step-catalog";
import { editorOf } from "./setting-editor";
import ROWS from "./setting-rows.json" with { type: "json" };
import type { SettingSection } from "./setting-sections";
import { SETTING_SECTIONS } from "./setting-sections";

// Every setting he can change, one definition each (`SETTING_DEFINITIONS`): its words, its section, its validator, its
// default and its rules. The screen, Ask Life and `bun life settings` read this list and write through its one writer,
// `changeSetting` (`host/settings/settings-gate.ts`); a key not on it is refused. The words (label, caption, info) are
// written by Gemini (`.claude/rules/one-way.md`) into `setting-rows.json`, one row per setting; a configurable stored
// elsewhere and not a setting is on `NOT_SETTINGS` (`scripts/gates/settings-complete.test.ts`). Pure: core and zod.

/** One change: a setting's key and its new value; `null` puts its default back. */
export const SettingChange = z
  .object({ key: z.string().min(1), value: z.unknown() })
  .strict();
export type SettingChange = z.infer<typeof SettingChange>;

/**
 * How a change is let through (`changeSetting`): `typed`, never on words spoken to Life; `confirm`, only with his "Are
 * you sure?" (the screen's tap, a card's answer, `--yes`); `disable`, `confirm` when turning the service off
 * (`false`/`null`/`"off"`); `leaves`, `typed`, and `confirm` when it widens what leaves the Mac or changes a path Life
 * runs (`isWideningOf`); `developer`, shown under Developer tools.
 */
export type SettingRule =
  | "confirm"
  | "developer"
  | "disable"
  | "leaves"
  | "typed";

/** What the row's "i" says, and Ask Life and `bun life settings get` with it. */
export interface SettingInfo {
  default: string;
  effect: string;
  note?: string;
  title: string;
  what: string;
}

/**
 * A switch over a part of settings.json whose presence is the setting (the agent service, an add-on): `isOn` reads it,
 * `of` gives what is stored for `on` given what is stored now (undefined: the part goes). `keepsEmpty`: the part stays
 * when its last child setting is reset (the agent service on, with nothing else set). `isReset`: he put the default back,
 * rather than choosing off.
 */
export interface Kept {
  isOn: (stored: unknown) => boolean;
  keepsEmpty?: boolean;
  of: (on: boolean, stored: unknown, isReset?: boolean) => unknown;
}

export interface SettingDefinition {
  caption?: string;
  choices?: readonly { label: string; value: unknown }[];
  /** Its value when nothing is stored; `null`: not set. */
  default: unknown;
  /** Unset runs a default Life works out (a provider, a path, a chain), not off: its reset can widen what leaves. */
  hasLiveDefault?: boolean;
  info: SettingInfo;
  /** Drawn elsewhere (the setup steps): it changes like any setting, and no list of settings shows it. */
  isUnlisted?: boolean;
  kept?: Kept;
  /** Its settings.json path; also its screen link, `settings/<key>`. */
  key: string;
  label: string;
  /** The Mac step that sets it up (`wire/settings/mac-step-catalog.ts`): a key or sign-in its value needs, taken only on the Mac. */
  macStep?: string;
  needs?: "pendant";
  rules: readonly SettingRule[];
  section: SettingSection;
  /**
   * Where its value lives: settings.json (`setSettings`), the ledger (`setAutoAdd`), or the voice server (`PUT /switches`
   * by its last key part, `vocabulary` by `PUT /vocabulary`, `RECORDING_CHOICE_KEYS` by `PUT /recording-choice`).
   */
  store: SettingStore;
  /** The word shown with a number he sets, or a list's count: after it ("3 days", "11 sources"), or before it when `isBefore` ("$ 20"). */
  unit?: { isBefore: boolean; word: string };
  /** The one validator of a value he sets; `null` puts the default back. */
  value: z.ZodType;
}

export type SettingStore = "ledger" | "settings" | "voice";

const WORDS = /\s+/;

/**
 * The voice server's settings, by key, as its REST contract takes them (`apps/voice-server/openapi.json`,
 * `Switches`, `Vocabulary`; `scripts/gates/settings-complete.test.ts` keeps them the same).
 */
export const VOICE_VALUES: Record<string, z.ZodType> = {
  openAppAfterMinutes: z.number().int().min(0).max(1440),
  transcription: z.boolean(),
  vocabulary: z
    .array(
      z
        .string()
        .min(1)
        .max(49)
        .regex(/^[^<>{}[\]\\]+$/)
        .refine((s) => s.trim().split(WORDS).length <= 5, "at most 5 words")
    )
    .max(100),
  "voice.ai": z.boolean(),
  "voice.heyLife": z.boolean(),
  "voice.keptAudio": RecordingChoice.shape.audio,
  "voice.keptVoices": RecordingChoice.shape.voices,
};

/** What he keeps of what the pendant hears: one choice of two parts (`PUT /recording-choice`), taken from his paired phone alone. */
export const RECORDING_CHOICE_KEYS: Record<string, "audio" | "voices"> = {
  "voice.keptAudio": "audio",
  "voice.keptVoices": "voices",
};

/** A part whose presence is the switch: `on` is stored when it is turned on. */
const presenceOf = (on: unknown): Kept => ({
  isOn: (stored) => stored !== undefined,
  keepsEmpty: isObject(on),
  of: (isOn, stored) => (isOn ? (stored ?? on) : undefined),
});

/** One service object: pausing keeps every field; enabling removes only its pause marker. */
const objectKept = (defaultOn: boolean, refusal?: string): Kept => ({
  isOn: (stored) => isServiceOn(stored, defaultOn),
  keepsEmpty: true,
  of: (on, stored, isReset) => {
    const { off: _off, ...rest } = isObject(stored) ? stored : {};
    // Never set up: it can't be turned on here, his off is kept as his choice, and a reset forgets that choice.
    if (
      refusal !== undefined &&
      refusal !== "" &&
      Object.keys(rest).length === 0
    ) {
      if (on) {
        throw new Error(`Not done: ${refusal}`);
      }
      return isReset === true ? undefined : { off: true };
    }
    return on ? rest : { ...rest, off: true };
  },
});

/** `t` without its optional, default, prefault and nullable wrappers: the value he sets. */
export const unwrapOf = (t: z.ZodType): z.ZodType => {
  if (
    t instanceof z.ZodOptional ||
    t instanceof z.ZodDefault ||
    t instanceof z.ZodPrefault ||
    t instanceof z.ZodNullable
  ) {
    const inner = t.unwrap();
    return inner instanceof z.ZodType ? unwrapOf(inner) : t;
  }
  if (t instanceof z.ZodPipe) {
    return t.out instanceof z.ZodType ? unwrapOf(t.out) : t;
  }
  return t;
};

/** `t` unwrapped; an object branch of a union, to walk a path into. */
function bareOf(schema: z.ZodType): z.ZodType {
  const t = unwrapOf(schema);
  if (t instanceof z.ZodUnion && !(t instanceof z.ZodDiscriminatedUnion)) {
    const branch = t.options.find(
      (o) => o instanceof z.ZodType && bareOf(o) instanceof z.ZodObject
    );
    return branch instanceof z.ZodType ? branch : t;
  }
  return t;
}

/** The stored schema at `key`, a settings.json path. */
export const storedSchemaAt = (key: string) =>
  key.split(".").reduce<z.ZodType | undefined>((t, part) => {
    const bare = t && bareOf(t);
    if (!(bare instanceof z.ZodObject)) {
      return undefined;
    }
    const field: unknown = bare.shape[part];
    return field instanceof z.ZodType ? field : undefined;
  }, Settings);

const settingSectionSchema = (): z.ZodType<SettingSection> => {
  const first = SETTING_SECTIONS[0];
  const rest = SETTING_SECTIONS.slice(1);
  return z.enum([first.id, ...rest.map((section) => section.id)]);
};

const fixedMacStepSchema = (): z.ZodType<string> =>
  z.enum(FIXED_MAC_STEPS.map((step) => step.id));

/** A row of `setting-rows.json`: a definition as written, its words verbatim; a switch's part named by its kind. */
const Row = z
  .object({
    caption: z.string().min(1).optional(),
    choices: z
      .array(
        z.object({ label: z.string().min(1), value: z.unknown() }).strict()
      )
      .optional(),
    default: z.unknown().optional(),
    hasLiveDefault: z.literal(true).optional(),
    info: z
      .object({
        default: z.string().min(1),
        effect: z.string().min(1),
        note: z.string().min(1).optional(),
        title: z.string().min(1),
        what: z.string().min(1),
      })
      .strict(),
    isUnlisted: z.literal(true).optional(),
    kept: z
      .union([
        z
          .object({
            object: z.enum(["agentService", "backup", "connector"]),
            whenSetUp: z.string().min(1).optional(),
          })
          .strict(),
        z.object({ presence: z.unknown() }).strict(),
        z.object({ since: z.literal(true) }).strict(),
        z.object({ consent: z.literal(true) }).strict(),
      ])
      .optional(),
    key: z.string().min(1),
    label: z.string().min(1),
    macStep: fixedMacStepSchema().optional(),
    needs: z.literal("pendant").optional(),
    rules: z
      .array(z.enum(["confirm", "developer", "disable", "leaves", "typed"]))
      .default([]),
    section: settingSectionSchema(),
    store: z.enum(["ledger", "settings", "voice"]).default("settings"),
    unit: z
      .object({ isBefore: z.boolean(), word: z.string().min(1) })
      .strict()
      .optional(),
  })
  .strict();

const keptOf = (kept: z.infer<typeof Row>["kept"]): Kept | undefined => {
  if (kept === undefined) {
    return undefined;
  }
  if ("object" in kept) {
    return objectKept(SERVICE_DEFAULTS[kept.object], kept.whenSetUp);
  }
  if ("since" in kept) {
    return {
      isOn: (stored: unknown): boolean => stored !== undefined,
      of: (isOn: boolean, stored: unknown): unknown =>
        isOn ? (stored ?? clock().toISOString()) : undefined,
    };
  }
  if ("consent" in kept) {
    // Re-enabling creates a new reporting period. Preserve existing IDs on repeated saves.
    return {
      isOn: (stored) => Array.isArray(stored),
      of: (on, stored) =>
        on
          ? Array.isArray(stored)
            ? stored
            : [crypto.randomUUID(), clock().getTime()]
          : false,
    };
  }
  return presenceOf(kept.presence);
};

/**
 * A row made whole: its validator from the stored shape (a switch's: a boolean), its default from what absent reads (a
 * preference's: `PREFERENCE_DEFAULTS`; else the schema's own default, `core/settings.ts`).
 */
const isPreferenceKey = (
  key: string
): key is keyof typeof PREFERENCE_DEFAULTS =>
  Object.hasOwn(PREFERENCE_DEFAULTS, key);

function definitionOf(raw: unknown): SettingDefinition {
  const { kept: keptRow, ...row } = Row.parse(raw);
  const kept = keptOf(keptRow);
  const stored =
    row.store === "settings" ? storedSchemaAt(row.key) : VOICE_VALUES[row.key];
  if (row.store !== "ledger" && !stored) {
    throw new Error(`no ${row.store} key ${row.key}`);
  }
  const [parent, child] = row.key.split(".");
  const preference =
    parent === "preferences" && child !== undefined && isPreferenceKey(child)
      ? PREFERENCE_DEFAULTS[child]
      : undefined;
  return {
    ...row,
    ...(kept && { kept }),
    default:
      row.default ??
      preference ??
      stored?.safeParse(undefined).data ??
      (kept ? kept.isOn(undefined) : null),
    value: kept || !stored ? z.boolean() : unwrapOf(stored),
  };
}

/** Every setting, in the screen's order, from `setting-rows.json`. */
export const SETTING_DEFINITIONS: readonly SettingDefinition[] =
  ROWS.map(definitionOf);

/** Its definition, if `key` is a setting. */
export const settingDefinitionOf = (key: string) =>
  SETTING_DEFINITIONS.find((d) => d.key === key);

/** What settings.json holds at `key`. Pure. */
export const storedAt = (settings: unknown, key: string) =>
  key
    .split(".")
    .reduce<unknown>(
      (v, part) => (isObject(v) ? v[part] : undefined),
      settings
    );

/** A setting's value as he reads it from what settings.json holds. Pure. */
export function settingValueOf(def: SettingDefinition, settings: unknown) {
  if (def.key === "engine" && storedAt(settings, "aiDeferred") === true)
    return null;
  const stored = storedAt(settings, def.key);
  if (def.kept) {
    return def.kept.isOn(stored);
  }
  return stored ?? def.default;
}

const withInitiative = (
  service: Record<string, unknown>,
  next: unknown
): Record<string, unknown> => {
  const { requestedWorkSince, initiative: _, ...rest } = service;
  if (next !== undefined) {
    return { ...rest, requestedWorkSince: next };
  }
  if (typeof requestedWorkSince !== "string") {
    return service;
  }
  return {
    ...rest,
    initiative: {
      requestedSince: requestedWorkSince,
      since: clock().toISOString(),
    },
  };
};

/**
 * `settings` with `value` set at `def`'s key (`null`: its default, the key removed); a parent left empty goes, unless it
 * is a switch that keeps it (`keepsEmpty`). Pure; the caller parses the whole.
 */
export function settingsWithOf(
  settings: Record<string, unknown>,
  def: SettingDefinition,
  value: unknown
) {
  let stored: unknown =
    value === null
      ? def.key === "phone.siri"
        ? false
        : undefined
      : def.key === "agentAccess" && value === "full"
        ? undefined
        : value;
  if (def.kept) {
    const on = value === null ? def.default === true : value === true;
    stored = def.kept.of(on, storedAt(settings, def.key), value === null);
  }
  const put = (
    at: Record<string, unknown>,
    parts: string[],
    path: string
  ): Record<string, unknown> => {
    const [part, ...rest] = parts;
    if (part === undefined) {
      throw new Error("Not done: a setting needs a key.");
    }
    const here = path === "" ? part : `${path}.${part}`;
    const parent = rest.length > 0 ? settingDefinitionOf(here) : undefined;
    const atPart: unknown = at[part];
    if (parent?.kept && !parent.kept.isOn(atPart)) {
      throw new Error(
        `Not done: \`${here}\` is off; turn \`${here}\` on first.`
      );
    }
    const next =
      rest.length === 0
        ? stored
        : put(isObject(atPart) ? atPart : {}, rest, here);
    const keepsEmpty = settingDefinitionOf(here)?.kept?.keepsEmpty === true;
    const isGone =
      next === undefined ||
      (rest.length > 0 &&
        isObject(next) &&
        Object.keys(next).length === 0 &&
        !keepsEmpty);
    const { [part]: _, ...others } = at;
    if (here === "agentService.requestedWorkSince") {
      return withInitiative(at, next);
    }
    return isGone ? others : { ...others, [part]: next };
  };
  return put(settings, def.key.split("."), "");
}

// Choices ranked by how much leaves the Mac, the narrowest (also the default) at 0: only a move up widens.
const LEAVING_RANKS: Record<string, Record<string, number>> = {
  "voice.heyLifeTranscriber": { local: 0, mai: 1 },
};

/**
 * Whether a change of a `leaves` setting widens what leaves the Mac or changes a path Life runs, so it needs his
 * confirm: anything but turning it off or narrowing a list (or moving a ranked choice, `LEAVING_RANKS`, to a narrower
 * tier). Pure.
 */
export function isWideningOf(before: unknown, after: unknown, key?: string) {
  if (key === "agentService.scopes") {
    return isScopesWideningOf(before, after);
  }
  const ranks = key === undefined ? undefined : LEAVING_RANKS[key];
  if (ranks) {
    const rank = (v: unknown) =>
      (typeof v === "string" ? ranks[v] : undefined) ?? 0;
    return rank(after) > rank(before);
  }
  if (after === null || after === undefined || after === false) {
    return false;
  }
  if (Array.isArray(after) && Array.isArray(before)) {
    return after.some((v) => !before.includes(v));
  }
  return JSON.stringify(after) !== JSON.stringify(before);
}

/** One scope's choice as stored (`agentService.scopes`), read loosely: the gate parsed it already. */
type ScopeChoice = { allowed?: string[]; selection?: unknown } | undefined;

/**
 * Whether a change of his agent choices per scope widens what leaves the Mac: a scope's `selection` new or changed, or
 * an `allowed` list removed or given an instance it lacked. A new `allowed` list, a narrower one, or a selection
 * removed (back to the defaults he chose) does not. Pure.
 */
function scopeChoiceOf(value: unknown): ScopeChoice {
  return isObject(value) ? value : undefined;
}

function scopesOf(value: unknown): Record<string, ScopeChoice> {
  if (!isObject(value)) {
    return {};
  }
  const scopes: Record<string, ScopeChoice> = {};
  for (const [key, choice] of Object.entries(value)) {
    scopes[key] = scopeChoiceOf(choice);
  }
  return scopes;
}

function isScopesWideningOf(before: unknown, after: unknown) {
  const was = scopesOf(before);
  const is = scopesOf(after);
  return [...new Set([...Object.keys(was), ...Object.keys(is)])].some((k) => {
    const [b, a] = [was[k], is[k]];
    const isNewSelection =
      a?.selection !== undefined &&
      JSON.stringify(a.selection) !== JSON.stringify(b?.selection);
    const isLooser =
      b?.allowed !== undefined &&
      (a?.allowed === undefined ||
        a.allowed.some((i) => b.allowed?.includes(i) !== true));
    return isNewSelection || isLooser;
  });
}

const isDisabledValue = (v: unknown) =>
  v === null || v === undefined || v === false || v === "off";

/**
 * The rules a change of `def` from `before` to `value` (`null`: its reset) must pass: `disable` adds `confirm` when
 * turning a live service off; `leaves` reads as `typed`, plus `confirm` when it widens, a reset of a set
 * `hasLiveDefault` setting included. Pure.
 */
export function changeRulesOf(
  def: SettingDefinition,
  before: unknown,
  value: unknown
) {
  const rules = new Set(def.rules);
  const after = value === null ? def.default : value;
  if (
    rules.has("disable") &&
    !isDisabledValue(before) &&
    isDisabledValue(after)
  ) {
    rules.add("confirm");
  }
  if (rules.has("leaves")) {
    rules.add("typed");
    const isLiveReset =
      value === null && def.hasLiveDefault === true && before !== null;
    if (isLiveReset || isWideningOf(before, value ?? def.default, def.key)) {
      rules.add("confirm");
    }
  }
  return rules;
}

/**
 * How the screen draws a setting, from its definition alone (no key in the app): `pills` over its choices, a `switch`,
 * a `stepper` (whole numbers) or `number` within bounds, `text`, a `date`, a `list` of free values, `multi` (some of
 * `options`, in order, each shown by its choice's label), or its own `page` for a value with parts. Pure.
 */
/** A live voice, picked by ear from its provider's list. */
const LIVE_VOICE_KEY = /^liveVoice\.(?:openai|gemini)\.voice$/;

export function controlOf(def: SettingDefinition) {
  const v = def.value;
  if (LIVE_VOICE_KEY.test(def.key)) {
    return { kind: "voice" } as const;
  }
  if (v instanceof z.ZodArray && v.element instanceof z.ZodEnum) {
    return { kind: "multi", options: v.element.options } as const;
  }
  if (
    v instanceof z.ZodArray &&
    v.element instanceof z.ZodString &&
    def.choices &&
    def.choices.length > 0
  ) {
    return {
      kind: "multi",
      options: def.choices.map((c) => String(c.value)),
    } as const;
  }
  if (def.choices) {
    return { kind: "pills" } as const;
  }
  if (v instanceof z.ZodBoolean) {
    return { kind: "switch" } as const;
  }
  if (v instanceof z.ZodNumber) {
    const isWhole = v.format === "safeint";
    return {
      kind: isWhole ? "stepper" : "number",
      max: v.maxValue ?? undefined,
      min: v.minValue ?? undefined,
    } as const;
  }
  if (v instanceof z.ZodStringFormat) {
    return { kind: v.format === "date" ? "date" : "text" } as const;
  }
  if (v instanceof z.ZodString) {
    return { kind: "text" } as const;
  }
  if (v instanceof z.ZodArray) {
    const item = v.element;
    if (item instanceof z.ZodString || item instanceof z.ZodStringFormat) {
      return { kind: "list" } as const;
    }
  }
  return { editor: editorOf(v), kind: "page" } as const;
}
