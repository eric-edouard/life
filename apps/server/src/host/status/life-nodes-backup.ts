import type { OverviewNode } from "../../wire/overview";
import { backupProblemOf } from "../health/backup-status";
import {
  dayWordsOf,
  momentOf,
  overviewNodeOf,
  shortMomentOf,
} from "./overview-words";

const page = (words: string, name: string) => ({
  does: { kind: "page" as const, page: name },
  words,
});

// ── backup ────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface BackupRead {
  /** Absent when its state could not be read. */
  backup?: {
    bytes?: number;
    error?: string;
    isOn: boolean;
    okAt?: string;
    snapshot?: string;
    verifiedAt?: string;
    verifiedHostId?: string;
    verifiedSnapshot?: string;
    verifyError?: string;
  };
  /** Stable id of THIS computer (`readOrCreateHostId`): a backup verified on another computer is never shown as verified here. */
  hostId?: string;
  /** He switched it off and kept its disk: never "choose a disk". */
  isPaused?: boolean;
  now: Date;
}

const sizeOf = (bytes: number) =>
  bytes >= 1e10
    ? `${Math.round(bytes / 1e9)} GB`
    : bytes >= 1e9
      ? `${(bytes / 1e9).toFixed(1)} GB`
      : `${Math.max(1, Math.round(bytes / 1e6))} MB`;

export function backupNodeOf(r: BackupRead): OverviewNode {
  const b = r.backup;
  const settings = page("Backup settings", "backup");
  const isUnverifiedOnThisHost =
    b !== undefined &&
    r.hostId !== undefined &&
    b.okAt !== undefined &&
    b.verifiedHostId !== r.hostId;
  const base = {
    about: "An encrypted copy of your memory, settings and recordings.",
    action: settings,
    facts: [
      ...(b?.okAt === undefined
        ? []
        : [{ label: "Last backup", value: momentOf(b.okAt, r.now) }]),
      ...(isUnverifiedOnThisHost
        ? [{ label: "Verified here", value: "Not yet" }]
        : b?.verifiedAt !== undefined &&
            (r.hostId === undefined || b.verifiedHostId === r.hostId)
          ? [{ label: "Verified here", value: momentOf(b.verifiedAt, r.now) }]
          : []),
      ...(b?.okAt === undefined || b.bytes === undefined || b.bytes === 0
        ? []
        : [{ label: "Size", value: sizeOf(b.bytes) }]),
    ],
    group: 2,
    icon: "drive",
    id: "backup",
    name: "Backup",
  };
  if (r.isPaused === true) {
    return overviewNodeOf({
      ...base,
      health: "off",
      line: "Paused",
      status: "Paused. What’s new is only on this Mac.",
    });
  }
  if (b === undefined) {
    return overviewNodeOf({
      ...base,
      health: "unknown",
      line: "Not checked",
      status: "Life couldn’t check your backup just now.",
    });
  }
  if (!b.isOn) {
    return overviewNodeOf({
      ...base,
      action: page("Choose a disk", "backup"),
      health: "off",
      line: "Off",
      status: "Your memory is only on this Mac.",
    });
  }
  const last = b.okAt === undefined ? "Stopped" : shortMomentOf(b.okAt, r.now);
  const problem = backupProblemOf(b, r.now);
  if (problem === "unchecked") {
    return overviewNodeOf({
      ...base,
      health: "broken",
      line: "Not checked",
      status: "The last backup was made, but checking it failed.",
    });
  }
  if (b.error !== undefined) {
    return overviewNodeOf({
      ...base,
      action:
        problem === "unfinished"
          ? settings
          : page("Choose another disk", "backup"),
      health: "broken",
      line: last,
      status:
        problem === "full"
          ? "The disk for your backup is full. Your memory is safe on this Mac."
          : problem === "gone"
            ? "Life couldn’t find the disk for your backup. Your memory is safe on this Mac."
            : "The last backup didn’t finish. Your memory is safe on this Mac.",
    });
  }
  if (b.okAt === undefined) {
    return overviewNodeOf({
      ...base,
      health: "ok",
      line: "Tonight",
      status: "First backup tonight",
    });
  }
  if (problem === "late") {
    return overviewNodeOf({
      ...base,
      health: "broken",
      line: last,
      status: `The last backup is from ${dayWordsOf(b.okAt, r.now)}.`,
    });
  }
  if (isUnverifiedOnThisHost) {
    return overviewNodeOf({
      ...base,
      health: "unknown",
      line: "Not verified",
      status: "No backup has been verified on this Mac yet.",
    });
  }
  // "Checked" is this very snapshot's: the state keeps its short id, the check its whole one.
  const isChecked =
    b.snapshot !== undefined &&
    b.snapshot !== "" &&
    b.verifiedSnapshot?.startsWith(b.snapshot) === true;
  return overviewNodeOf({
    ...base,
    health: "ok",
    line: last,
    status: isChecked ? "Backed up and checked" : "Backed up. Not checked yet.",
  });
}

// ── helpers (to-do list, payments) ────────────────────────────────────────────────────────────────────────────────────

export interface HelpersRead {
  payments?: {
    helper?: string;
    state: "broken" | "off" | "ok" | "unknown";
    why?: string;
  };
  todoList?: { helper?: string; state: "broken" | "off" | "ok" | "unknown" };
}

/** Nodes for enabled local helpers (`money`, to-do list) only when broken or unchecked: never blames permissions. */
export function helperNodesOf(r: HelpersRead): OverviewNode[] {
  const nodes: OverviewNode[] = [];
  if (
    r.todoList &&
    (r.todoList.state === "broken" || r.todoList.state === "unknown")
  ) {
    const helper = r.todoList.helper;
    nodes.push(
      overviewNodeOf({
        about: "Your to-do list, synced by Life.",
        group: 1,
        health: r.todoList.state,
        icon: "memory",
        id: "todo-list",
        line:
          r.todoList.state === "unknown"
            ? "Not checked"
            : helper !== undefined
              ? `No ${helper}`
              : "Stopped",
        name: "To-do list",
        status:
          r.todoList.state === "unknown"
            ? "Life couldn’t check your to-do list helper just now."
            : helper !== undefined
              ? `The ${helper} helper isn’t working. To-do items wait until it is.`
              : "Your to-do list helper isn’t working.",
      })
    );
  }
  if (
    r.payments &&
    (r.payments.state === "broken" || r.payments.state === "unknown")
  ) {
    const helper = r.payments.helper;
    nodes.push(
      overviewNodeOf({
        about: "Your bank and wallet payments, read locally.",
        group: 1,
        health: r.payments.state,
        icon: "memory",
        id: "payments",
        line:
          r.payments.state === "unknown"
            ? "Not checked"
            : helper !== undefined
              ? `No ${helper}`
              : "Stopped",
        name: "Payments",
        status:
          r.payments.state === "unknown"
            ? "Life couldn’t check your payments helper just now."
            : helper !== undefined
              ? `The ${helper} helper isn’t working. Payments wait until it is.`
              : (r.payments.why ?? "Your payments sync stopped."),
      })
    );
  }
  return nodes;
}
