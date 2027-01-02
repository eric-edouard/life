import { z } from "zod";

import { isObject } from "../../core/json";
import { Settings } from "../../core/settings-schema";
import type { SettingChange } from "./setting-definitions";

// The automation level: one name for how much Life does without being asked, made of four settings and never stored. Its
// words are his approved design's (`plan/2026-12-22-visual-settings.md`). Pure.

/** The change's key: `change_setting` takes it alone, with a level or the `undo` an earlier change of it returned. */
export const AUTOMATION_LEVEL = "automationLevel";

/** The four settings a level is, in the order they are written: agents run before anything under them changes. */
const AUTOMATION_PARTS = [
  "agentService",
  "agentService.requestedWorkSince",
  "messaging.agentReplies",
  "autoAdd",
] as const;
export type AutomationPart = (typeof AUTOMATION_PARTS)[number];
export type AutomationParts = Record<AutomationPart, boolean>;

/** What a fresh install starts on, and what a reset (`null`) sets. */
export const DEFAULT_AUTOMATION_LEVEL = "ask";

export const AUTOMATION_LEVELS = [
  {
    id: "wait",
    label: "Only when asked",
    parts: {
      agentService: true,
      "agentService.requestedWorkSince": true,
      autoAdd: false,
      "messaging.agentReplies": false,
    },
  },
  {
    id: "ask",
    label: "Asks first",
    parts: {
      agentService: true,
      "agentService.requestedWorkSince": false,
      autoAdd: false,
      "messaging.agentReplies": true,
    },
  },
  {
    id: "small",
    label: "Does small tasks",
    parts: {
      agentService: true,
      "agentService.requestedWorkSince": false,
      autoAdd: true,
      "messaging.agentReplies": true,
    },
  },
] as const satisfies readonly {
  id: string;
  label: string;
  parts: AutomationParts;
}[];

/** The fields of `agentService` a level touches, as they were stored; the rest of it is never its to restore. */
const AgentServiceBefore = Settings.shape.agentService
  .unwrap()
  .pick({ initiative: true, off: true, requestedWorkSince: true });

const LevelId = z.enum(AUTOMATION_LEVELS.map((l) => l.id));

/**
 * What puts back the change to `level`: each part it changed as it was, `agentService` as stored (`null`: never set).
 * It holds only while `level` stands: a part changed since is his newer choice.
 */
export const AutomationUndo = z
  .object({
    agentService: AgentServiceBefore.nullable().optional(),
    autoAdd: z.boolean().optional(),
    level: LevelId,
    "messaging.agentReplies": z.boolean().optional(),
  })
  .strict();
export type AutomationUndo = z.infer<typeof AutomationUndo>;

/** What `automationLevel` takes: a level, or an earlier change's `undo`. */
export const AutomationLevelValue = z.union([
  LevelId,
  z.object({ undo: AutomationUndo }).strict(),
]);

/** The parts of `target` that `now` doesn't have, as changes. Without a to-do app auto-add can only go off: turning it on is left out. */
const partChangesOf = (
  target: Partial<AutomationParts>,
  now: AutomationParts,
  hasTodoApp: boolean
): SettingChange[] =>
  AUTOMATION_PARTS.filter(
    (p) =>
      target[p] !== undefined &&
      target[p] !== now[p] &&
      (p !== "autoAdd" || hasTodoApp || !target[p])
  ).map((key) => ({ key, value: target[key] }));

const levelPartsOf = (id: string): AutomationParts | undefined =>
  AUTOMATION_LEVELS.find((l) => l.id === id)?.parts;

/** The parts of level `id` that `now` doesn't have, as changes. */
export const levelChangesOf = (
  id: string,
  now: AutomationParts,
  hasTodoApp: boolean
): SettingChange[] => partChangesOf(levelPartsOf(id) ?? {}, now, hasTodoApp);

/** The level `now` is, or `custom` when it is none of them. */
export const automationLevelOf = (now: AutomationParts, hasTodoApp: boolean) =>
  AUTOMATION_LEVELS.find(
    (l) => levelChangesOf(l.id, now, hasTodoApp).length === 0
  )?.id ?? "custom";

/** What undoes `changes`, made to `stored` to reach `level`, whose auto-add read `autoAdd`. */
export function automationUndoOf(
  level: AutomationUndo["level"],
  changes: readonly SettingChange[],
  stored: Pick<Settings, "agentService" | "messaging">,
  autoAdd: boolean
): AutomationUndo {
  const keys = new Set(changes.map((c) => c.key));
  const { initiative, off, requestedWorkSince } = stored.agentService ?? {};
  return {
    ...((keys.has("agentService") ||
      keys.has("agentService.requestedWorkSince")) && {
      agentService: stored.agentService
        ? {
            ...(initiative && { initiative }),
            ...(off !== undefined && { off }),
            ...(requestedWorkSince !== undefined && { requestedWorkSince }),
          }
        : null,
    }),
    ...(keys.has("autoAdd") && { autoAdd }),
    level,
    ...(keys.has("messaging.agentReplies") && {
      "messaging.agentReplies": stored.messaging.agentReplies,
    }),
  };
}

/** The parts `undo` moves from `now`, as changes. */
export function undoChangesOf(
  undo: AutomationUndo,
  now: AutomationParts,
  hasTodoApp: boolean
): SettingChange[] {
  // Never set is off.
  const { off, requestedWorkSince } = undo.agentService ?? { off: true };
  const was: Partial<AutomationParts> = {
    ...(undo.agentService !== undefined && {
      agentService: off !== true,
      "agentService.requestedWorkSince": requestedWorkSince !== undefined,
    }),
    ...(undo.autoAdd !== undefined && { autoAdd: undo.autoAdd }),
    ...(undo["messaging.agentReplies"] !== undefined && {
      "messaging.agentReplies": undo["messaging.agentReplies"],
    }),
  };
  return partChangesOf(was, now, hasTodoApp);
}

/**
 * `service` with the fields a level touches as `undo` kept them: the setter for the switch would start a new
 * `initiative` instead. What was never set is off again, and gone unless something else was chosen since.
 */
export function agentServiceRestoredOf(
  service: unknown,
  was: NonNullable<AutomationUndo["agentService"]> | null
) {
  const {
    initiative: _i,
    off: _o,
    requestedWorkSince: _r,
    ...rest
  } = isObject(service) ? service : {};
  if (was) {
    return { ...rest, ...was };
  }
  return Object.keys(rest).length > 0 ? { ...rest, off: true } : undefined;
}
