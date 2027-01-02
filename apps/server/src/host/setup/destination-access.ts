import { gogJson, GoogleAccessRefused } from "../../core/gog";
import { isTodoListAvailable } from "../../core/outputs";
import type { Settings } from "../../core/settings";
import { isMailAddress } from "../../sources/shared/normalize";
import { readListAccess } from "../../todo-list/backend";
import type { ListAccess } from "../../todo-list/contract";
import { FIXED_MAC_STEPS } from "../../wire/settings/mac-step-catalog";
import { hostPlatformFor } from "../platform/host-platform";
import { readRemindersPermission } from "../platform/mac-access";

export type DestinationAccessState =
  | ListAccess
  | GoogleAccessRefused["reason"]
  | "off"
  | "unsupported"
  | "reminders_missing"
  | "reminders_denied"
  | "reminders_restricted"
  | "calendar_editor"
  | "calendar_read_only";

/** The settings window, Life's answers and agents show this in the row's caption. A read of every setting checks no
 * destination, so there it stays unverified. Only the typed state selects a setup step. */
export function destinationCaptionOf(
  state: DestinationAccessState = "unknown"
) {
  switch (state) {
    case "readable":
      return "Lists readable.";
    case "no_list":
      return "No list found.";
    case "calendar_editor":
      return "Calendar allows edits.";
    case "calendar_read_only":
      return "No edit access.";
    case "google_sign_in":
    case "google_scope":
    case "full_disk_access":
    case "reminders_denied":
    case "reminders_restricted":
      return "Access denied. Check permissions.";
    case "reminders_missing":
      return "Access not allowed yet.";
    case "off":
    case "unsupported":
    case "unknown":
    default:
      return "Access unverified.";
  }
}

const canSignIn = (account: string) =>
  account.length <= 320 && isMailAddress(account);

async function readCalendarAccess(
  destination: Settings["appointmentsCalendar"]
): Promise<DestinationAccessState> {
  if (!destination) return "off";
  const { account, calendar } = destination;
  if (!canSignIn(account) || !calendar.trim()) return "unknown";
  const result = await gogJson<{
    calendars?: { id: string; primary?: boolean; accessRole?: string }[];
  }>(
    "calendar",
    account,
    ["calendars", "--max=100", "--readonly"],
    undefined,
    2000
  );
  const match = result.calendars?.find((c) =>
    calendar === "primary" ? c.primary === true : c.id === calendar
  );
  if (typeof match?.id !== "string" || !match.id) return "unknown";
  switch (match.accessRole) {
    case "writer":
    case "owner":
      return "calendar_editor";
    case "reader":
    case "freeBusyReader":
      return "calendar_read_only";
    case undefined:
    default:
      return "unknown";
  }
}

async function readTodoAccess(
  list: Settings["todoList"],
  windows: boolean
): Promise<DestinationAccessState> {
  if (!list) return "off";
  if (!isTodoListAvailable(list, windows)) return "unsupported";
  if (list.backend === "google" && !canSignIn(list.account)) return "unknown";
  const access = await readListAccess(list);
  if (list.backend !== "reminders" || access !== "readable") return access;
  // SQLite proved a list exists. EventKit can still refuse edits.
  switch (await readRemindersPermission()) {
    case "refused":
      return "reminders_denied";
    case "missing":
      return "reminders_missing";
    case "restricted":
      return "reminders_restricted";
    case "done":
      return "readable";
    case undefined:
    default:
      return "unknown";
  }
}

/** Only an explicit key asks for a fresh read of that destination. No write probe. */
export async function readDestinationAccess(
  key: string | undefined,
  current: Settings,
  windows: boolean
) {
  if (key !== "todoList" && key !== "appointmentsCalendar") return undefined;
  let state: DestinationAccessState;
  try {
    state =
      key === "todoList"
        ? await readTodoAccess(current.todoList, windows)
        : await readCalendarAccess(current.appointmentsCalendar);
  } catch (error) {
    state = error instanceof GoogleAccessRefused ? error.reason : "unknown";
  }
  const permission =
    state === "full_disk_access"
      ? "full_disk_access"
      : state === "reminders_missing" || state === "reminders_denied"
        ? "reminders"
        : undefined;
  if (permission !== undefined) {
    const step = FIXED_MAC_STEPS.find((s) => s.permission === permission);
    if (step && hostPlatformFor(windows).setupPage(step.page ?? ""))
      return { state, openStep: step.id };
  }
  return { state };
}
