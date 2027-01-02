import { z } from "zod";

import { readFullDiskAccessFor } from "../core/file-access";
import { permissionsHelperPath } from "../core/platform";
import { allowlistEnv, exec, TimedOut } from "../core/proc";
import {
  findListUuid,
  findNumericIdByUuid,
  findSectionUuid,
  readDeletedByUuids,
  readItems,
  readListSharing,
  readLists,
  readReminderInfo,
  readSections,
  REMINDERS_STORE,
  resolveReminderUuid,
  withRemindersDb,
} from "./apple-reminders-store";
import type { Change, TodoItem, TodoListBackend } from "./contract";
import { UnconfirmedAdd } from "./contract";

// The Apple Reminders backend: reads Apple Reminders' local SQLite store directly (`apple-reminders-store.ts`)
// and performs EventKit + private ReminderKit writes through Life.app's bundled `life-eventkit reminders`
// helper (inheriting Life.app's TCC identity). Only `backend.ts` uses it.

const HELPER_ENV_KEYS = ["HOME", "LANG", "LC_ALL", "PATH", "TMPDIR", "USER"];

const RecurrenceSpecSchema = z.object({
  count: z.number().int().positive().optional(),
  daysOfMonth: z.array(z.number().int()).optional(),
  daysOfWeek: z.array(z.number().int()).optional(),
  end: z.string().optional(),
  frequency: z.enum(["daily", "monthly", "weekly", "yearly"]),
  interval: z.number().int().positive().optional(),
  weekNumbers: z.array(z.number().int()).optional(),
});

export type RecurrenceSpec = z.infer<typeof RecurrenceSpecSchema>;

const WEEKDAYS = new Map<string, number>([
  ["fri", 6],
  ["friday", 6],
  ["mon", 2],
  ["monday", 2],
  ["sat", 7],
  ["saturday", 7],
  ["sun", 1],
  ["sunday", 1],
  ["thu", 5],
  ["thursday", 5],
  ["tue", 3],
  ["tuesday", 3],
  ["wed", 4],
  ["wednesday", 4],
]);

const ORDINALS = new Map<string, number>([
  ["1st", 1],
  ["2nd", 2],
  ["3rd", 3],
  ["4th", 4],
  ["5th", 5],
  ["first", 1],
  ["fourth", 4],
  ["last", -1],
  ["second", 2],
  ["third", 3],
]);

function isFrequency(s: unknown): s is RecurrenceSpec["frequency"] {
  return s === "daily" || s === "weekly" || s === "monthly" || s === "yearly";
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Parses Life's recurrence syntax ("daily", "weekly mon,wed", "monthly 6", "monthly last-fri", "daily x2", or JSON). */
export function parseRecurrence(
  raw: string
): RecurrenceSpec | "clear" | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  const lower = trimmed.toLowerCase();
  if (lower === "clear" || lower === "none" || lower === "never") {
    return "clear";
  }
  if (trimmed.startsWith("{")) {
    const parsed = RecurrenceSpecSchema.safeParse(JSON.parse(trimmed));
    if (parsed.success) {
      return parsed.data;
    }
    throw new Error(`Invalid recurrence JSON: ${raw}`);
  }
  const tokens = lower.split(/\s+/);
  const freq = tokens[0];
  if (!isFrequency(freq)) {
    throw new Error(`Invalid recurrence frequency: ${raw}`);
  }
  const spec: RecurrenceSpec = { frequency: freq, interval: 1 };
  for (const token of tokens.slice(1)) {
    if (/^x\d{1,3}$/.test(token)) {
      const interval = Number(token.slice(1));
      if (interval < 1) {
        throw new Error(`Invalid recurrence interval: ${raw}`);
      }
      spec.interval = interval;
      continue;
    }
    const parts = token.split(",");
    if (freq === "weekly" && parts.every((p) => WEEKDAYS.has(p))) {
      spec.daysOfWeek = parts.map((p) => WEEKDAYS.get(p) ?? 1);
      continue;
    }
    if (freq === "monthly" && parts.every((p) => /^-?\d{1,2}$/.test(p))) {
      spec.daysOfMonth = parts.map(Number);
      continue;
    }
    if (freq === "monthly" && parts.every((p) => p.includes("-"))) {
      const days: number[] = [];
      const weeks: number[] = [];
      for (const p of parts) {
        const [ord, wd] = p.split("-");
        const weekNum = ord !== undefined ? ORDINALS.get(ord) : undefined;
        const dayNum = wd !== undefined ? WEEKDAYS.get(wd) : undefined;
        if (weekNum === undefined || dayNum === undefined) {
          throw new Error(`Invalid monthly recurrence: ${raw}`);
        }
        weeks.push(weekNum);
        days.push(dayNum);
      }
      spec.daysOfWeek = days;
      spec.weekNumbers = weeks;
      continue;
    }
    throw new Error(`Invalid recurrence token "${token}" in "${raw}"`);
  }
  return spec;
}

const PRIORITY_VALUE: Record<string, number> = {
  high: 1,
  low: 9,
  medium: 5,
  none: 0,
};

/** Whether a list is plainly nobody else's: the auto-add permission never adds to a shared one (that would be a send). Fails closed. */
export const unshared = (list: { sharees?: unknown[]; shared?: boolean }) =>
  list.shared === false && list.sharees?.length === 0;

/** How long a list's own sorter takes to place a new reminder (read-after-write lags about 2 s). */
const SORTER_MS = 3000;

/** A timed reminder alerts at its time, as one made in Reminders does: EventKit adds no alarm by itself. */
export const alarmAt = (due?: string | null) =>
  due?.includes(":") === true ? due : undefined;

const REMINDER_ID =
  /^(?:\d+|[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12})$/;

/** Validates a Reminders id (SQLite numeric id or ReminderKit UUID). */
export const validReminderId = (id: string) => {
  if (!REMINDER_ID.test(id)) {
    throw new Error(`${id} is not a Reminders id`);
  }
  return id;
};

/** Builds the public EventKit command payload for `create` or `update`. */
export function buildEventKitFields(
  c: Partial<Change>,
  hasAlarms = false
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  if (c.title !== undefined) {
    payload.title = c.title;
  }
  if (c.list !== undefined) {
    payload.list = c.list;
  }
  if (c.notes !== undefined) {
    payload.notes = c.notes ?? "";
  }
  if (c.due === null) {
    payload.clearDue = true;
  } else if (c.due !== undefined) {
    payload.due = c.due;
    payload.allDay = !c.due.includes(":");
  }
  const alarm = !hasAlarms ? alarmAt(c.due) : undefined;
  if (alarm !== undefined) {
    payload.alarm = alarm;
  }
  if (c.priority !== undefined) {
    payload.priority = PRIORITY_VALUE[c.priority] ?? 0;
  }
  if (c.recurrence !== undefined) {
    const rec = parseRecurrence(c.recurrence);
    if (rec === "clear") {
      payload.clearRecurrence = true;
    } else if (rec !== undefined) {
      payload.recurrence = rec;
    }
  }
  return payload;
}

function parseJsonObject(s: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(s);
    if (typeof parsed !== "object" || parsed === null) {
      return {};
    }
    return Object.fromEntries(Object.entries(parsed));
  } catch {
    return {};
  }
}

/** Calls `life-eventkit reminders` with JSON on stdin, inheriting Life.app's Reminders TCC grant. */
export async function runRemindersHelper(
  action: string,
  fields: Record<string, unknown> = {},
  timeout?: number
): Promise<Record<string, unknown>> {
  const helper = permissionsHelperPath();
  if (helper === undefined || helper.length === 0) {
    throw new Error("Reminders helper unavailable outside Life.app");
  }
  const r = await exec([helper, "reminders"], {
    env: allowlistEnv(HELPER_ENV_KEYS),
    stdin: JSON.stringify({ action, ...fields }),
    timeout,
  });
  const out = parseJsonObject(r.stdout);
  if (r.code === 0 && out.status !== "error") {
    return out;
  }
  const stderrDetail = r.stderr.trim().slice(-300);
  const msg = typeof out.message === "string" ? out.message : undefined;
  const detail = r.timedOut
    ? "no answer within a minute"
    : (msg ?? (stderrDetail.length > 0 ? stderrDetail : "failed"));
  throw new (r.timedOut ? TimedOut : Error)(`reminders ${action}: ${detail}`);
}

async function waitForNumericId(uuid: string): Promise<number | undefined> {
  for (let i = 0; i < 15; i += 1) {
    try {
      const pk = withRemindersDb((db) => findNumericIdByUuid(db, uuid));
      if (pk !== undefined) {
        return pk;
      }
    } catch {
      // Transient store lock or unavailable store; keep polling briefly, then fall back to UUID.
    }
    await Bun.sleep(150);
  }
  return undefined;
}

async function applyPrivateFields(
  uuid: string,
  listTitle: string | undefined,
  c: Partial<Change>
): Promise<string | undefined> {
  const errors: string[] = [];
  const sectionName = c.section;
  if (sectionName !== undefined && sectionName.length > 0) {
    try {
      const targetList =
        listTitle ??
        withRemindersDb((db) => resolveReminderUuid(db, uuid).list);
      const sectionUuid =
        targetList !== undefined && targetList.length > 0
          ? withRemindersDb((db) =>
              findSectionUuid(db, targetList, sectionName)
            )
          : undefined;
      if (sectionUuid === undefined || sectionUuid.length === 0) {
        errors.push(`section "${sectionName}" not found`);
      } else {
        await runRemindersHelper("assign_section", {
          id: uuid,
          sectionId: sectionUuid,
        });
      }
    } catch (e) {
      errors.push(`section: ${errorText(e)}`);
    }
  }
  if (c.urgent === true) {
    try {
      await runRemindersHelper("set_urgent", {
        id: uuid,
        urgent: true,
      });
    } catch (e) {
      errors.push(`urgent: ${errorText(e)}`);
    }
  }
  if (c.prompt !== undefined && c.prompt.length > 0) {
    try {
      await runRemindersHelper("add_url_attachments", {
        id: uuid,
        urls: [`https://claude.ai/new?q=${encodeURIComponent(c.prompt)}`],
      });
    } catch (e) {
      errors.push(`link: ${errorText(e)}`);
    }
  }
  if (c.subtasks !== undefined && c.subtasks.length > 0) {
    try {
      const res = await runRemindersHelper("add_subtasks", {
        id: uuid,
        subtasks: c.subtasks.map((s) => ({ title: s.title })),
      });
      const created: unknown[] = Array.isArray(res.subtasks)
        ? res.subtasks
        : [];
      for (let i = 0; i < c.subtasks.length; i += 1) {
        const spec = c.subtasks[i];
        const entry = created[i];
        const subId =
          typeof entry === "object" &&
          entry !== null &&
          "id" in entry &&
          typeof entry.id === "string"
            ? entry.id
            : undefined;
        if (
          spec?.due !== undefined &&
          spec.due.length > 0 &&
          subId !== undefined &&
          subId.length > 0
        ) {
          await runRemindersHelper("update", {
            id: subId,
            ...buildEventKitFields({ due: spec.due }),
          });
        }
      }
    } catch (e) {
      errors.push(`subtasks: ${errorText(e)}`);
    }
  }
  return errors.length > 0 ? `partial: ${errors.join("; ")}` : undefined;
}

function collectDeletedUuids(items: unknown[], out: string[] = []): string[] {
  for (const item of items) {
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const oid = (item as { objectID?: { uuid?: unknown } }).objectID;
    if (typeof oid?.uuid === "string" && oid.uuid.length > 0) {
      out.push(oid.uuid);
    }
    const subs = (item as { subtasks?: unknown[] }).subtasks;
    if (Array.isArray(subs)) {
      collectDeletedUuids(subs, out);
    }
  }
  return out;
}

export const reminders: TodoListBackend = {
  async add(c) {
    const r = await runRemindersHelper("create", buildEventKitFields(c));
    if (typeof r.id !== "string" || r.id.length === 0) {
      throw new UnconfirmedAdd("reminders add: no reminder id in its answer");
    }
    const uuid = r.id;
    const numericId = await waitForNumericId(uuid);
    const id = numericId !== undefined ? String(numericId) : uuid;
    let error = await applyPrivateFields(uuid, c.list, c);
    if (c.section !== undefined && c.section.length > 0) {
      // A list that auto-categorizes re-sorts a new reminder a moment after it exists: put it back once done.
      await Bun.sleep(SORTER_MS);
      const retryErr = await applyPrivateFields(uuid, c.list, {
        section: c.section,
      });
      if (retryErr !== undefined) {
        error ??= retryErr;
      }
    }
    return { deepLinkId: uuid, error, id };
  },
  can: new Set([
    "alarms",
    "links",
    "listMoves",
    "priority",
    "recurrence",
    "sections",
    "subtasks",
    "subtasksOnEdit",
    "urgent",
  ]),
  caption: (windows) =>
    windows
      ? "Apple Reminders is unavailable on Windows."
      : "Apple Reminders accepts dates and timed alarms.",
  async deleted(): Promise<TodoItem[]> {
    const r = await runRemindersHelper("recently_deleted");
    const raw = Array.isArray(r.reminders) ? r.reminders : [];
    const uuids = collectDeletedUuids(raw);
    return withRemindersDb((db) => readDeletedByUuids(db, uuids));
  },
  async done(id) {
    const checked = validReminderId(id);
    const { uuid } = withRemindersDb((db) => resolveReminderUuid(db, checked));
    return await runRemindersHelper("done", { id: uuid });
  },
  async edit(id, f, before = {}) {
    const checked = validReminderId(id);
    const resolved = withRemindersDb((db) => resolveReminderUuid(db, checked));
    const fields = buildEventKitFields(f, Boolean(before.alarms));
    let targetUuid = resolved.uuid;
    let targetId = checked;
    if (Object.keys(fields).length > 0) {
      const updated = await runRemindersHelper("update", {
        id: targetUuid,
        ...fields,
      });
      if (typeof updated.id === "string" && updated.id.length > 0) {
        const movedUuid = updated.id !== targetUuid;
        targetUuid = updated.id;
        if (movedUuid || (f.list !== undefined && f.list.length > 0)) {
          const pk = await waitForNumericId(targetUuid);
          if (pk !== undefined) {
            targetId = String(pk);
          } else if (movedUuid) {
            targetId = targetUuid;
          }
        }
      }
    }
    const listTitle = f.list ?? resolved.list;
    const error = await applyPrivateFields(targetUuid, listTitle, f);
    return { error, id: targetId };
  },
  info(id) {
    const checked = validReminderId(id);
    return Promise.resolve(
      withRemindersDb((db) => readReminderInfo(db, checked))
    );
  },
  items(l, completed) {
    return Promise.resolve(
      withRemindersDb((db) => readItems(db, l.id, completed))
    );
  },
  label: "Reminders",
  lists() {
    return Promise.resolve(
      withRemindersDb((db) =>
        readLists(db).map((l) => ({ id: l.id, title: l.title }))
      )
    );
  },
  prefix: "reminder",
  async readAccess() {
    const disk = readFullDiskAccessFor(REMINDERS_STORE.dir);
    if (disk === null) return "unknown";
    if (!disk) return "full_disk_access";
    return (await reminders.lists(2000)).length > 0 ? "readable" : "no_list";
  },
  readLagMs: 2000,
  async remove(id) {
    const checked = validReminderId(id);
    const { uuid } = withRemindersDb((db) => resolveReminderUuid(db, checked));
    return await runRemindersHelper("delete", { id: uuid });
  },
  async restore(id, list) {
    const checked = validReminderId(id);
    const { uuid } = withRemindersDb((db) =>
      resolveReminderUuid(db, checked, true)
    );
    const listUuid = withRemindersDb((db) => findListUuid(db, list));
    if (listUuid === undefined || listUuid.length === 0) {
      throw new Error(
        list !== undefined && list.length > 0
          ? `Reminders: list "${list}" not found`
          : "Reminders: no list found"
      );
    }
    return await runRemindersHelper("restore_reminder", {
      listId: listUuid,
      reminderId: uuid,
    });
  },
  sections() {
    return Promise.resolve(withRemindersDb((db) => readSections(db)));
  },
  shared(name) {
    const sharing = withRemindersDb((db) => readListSharing(db, name));
    return Promise.resolve(!sharing || !unshared(sharing));
  },
  async undone(id) {
    const checked = validReminderId(id);
    const { uuid } = withRemindersDb((db) => resolveReminderUuid(db, checked));
    return await runRemindersHelper("undone", { id: uuid });
  },
  watched: REMINDERS_STORE,
};
