import type { Database } from "bun:sqlite";
import { statSync } from "node:fs";
import { isAbsolute } from "node:path";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import {
  askFilePathOf,
  isAskFileId,
  isKeptFileOwnedBy,
  readReviewFileType,
} from "../../agent-service-reads/ask-files";
import { readAssignmentPower } from "../../agent-service-reads/assignment-power";
import { sha256Of } from "../../core/hash";
import { isOwnLife } from "../../core/platform";
import { notDone } from "../../core/refused";
import { storeAskFile } from "../../host/owner-requests/ask-file-writes";
import type {
  ReviewFileInput,
  StoredReviewFile,
} from "../../memory/asks/needs";
import { reviewFileNameOf } from "../../memory/asks/needs";
import { recordKeptFileOwner } from "../store/agent-service-writes";

// Authorizes and binds private review/proof files (images and PDFs) when a full-power turn submits or revises a card.
// Never available to `reads` turns, second Lives, or paired connector agents.

interface ReviewFileCaller {
  agent: string;
  assignment?: string;
  isMain?: boolean;
}

type ResolvedOne =
  | { file: StoredReviewFile; ok: true }
  | { ok: false; why: string };

async function resolveFromPath(
  db: Database,
  input: ReviewFileInput,
  caller: ReviewFileCaller
): Promise<ResolvedOne> {
  const path = input.path ?? "";
  if (!isAbsolute(path)) {
    return {
      ok: false,
      why: `\`path\` must be an absolute path on this computer (got "${path}")`,
    };
  }
  const stat = statSync(path, { throwIfNoEntry: false });
  if (stat?.isFile() !== true) {
    return { ok: false, why: `file not found or not a regular file: ${path}` };
  }
  const mime = readReviewFileType(path);
  if (mime === undefined) {
    return {
      ok: false,
      why: `unsupported file type (only PNG, JPEG, WebP, HEIC, GIF or PDF): ${path}`,
    };
  }
  const kept = await storeAskFile(Bun.file(path).stream());
  if ("refused" in kept) {
    return { ok: false, why: `could not keep file (${kept.refused}): ${path}` };
  }
  recordKeptFileOwner(db, kept.id, {
    agent: caller.agent,
    assignment: caller.assignment,
  });
  return {
    file: {
      ...(input.changed === undefined ? {} : { changed: input.changed }),
      id: kept.id,
      ...(input.label === undefined ? {} : { label: input.label }),
      mime,
      name: reviewFileNameOf(input.name, path, mime),
      ...(input.optionId === undefined ? {} : { optionId: input.optionId }),
      sha256: kept.id.slice("file_".length),
      size: kept.size,
    },
    ok: true,
  };
}

async function resolveFromKeptId(
  db: Database,
  input: ReviewFileInput,
  caller: ReviewFileCaller
): Promise<ResolvedOne> {
  const id = input.file ?? "";
  if (!isAskFileId(id)) {
    return { ok: false, why: `invalid kept file id: ${id}` };
  }
  if (!isKeptFileOwnedBy(db, id, caller)) {
    return {
      ok: false,
      why: `not authorized for ${id}: a pasted file hash grants no access; keep or attach your own file`,
    };
  }
  const path = askFilePathOf(id);
  const stat = statSync(path, { throwIfNoEntry: false });
  if (stat?.isFile() !== true || stat.size === 0) {
    return {
      ok: false,
      why: `kept file ${id} is missing from private storage`,
    };
  }
  const mime = readReviewFileType(path);
  if (mime === undefined) {
    return {
      ok: false,
      why: `kept file ${id} is not an allowed image or PDF`,
    };
  }
  const actualSha = await sha256Of(path);
  const expectedSha = id.slice("file_".length);
  if (actualSha !== expectedSha) {
    return {
      ok: false,
      why: `kept file ${id} bytes changed on disk; keep the latest file again`,
    };
  }
  return {
    file: {
      ...(input.changed === undefined ? {} : { changed: input.changed }),
      id,
      ...(input.label === undefined ? {} : { label: input.label }),
      mime,
      name: reviewFileNameOf(input.name, undefined, mime),
      ...(input.optionId === undefined ? {} : { optionId: input.optionId }),
      sha256: expectedSha,
      size: stat.size,
    },
    ok: true,
  };
}

/**
 * Authorizes and resolves all `inputs` for a worker or main-session turn, returning stamped `StoredReviewFile` entries.
 * Fails closed with a clear per-file report identifying both failures and any files that resolved cleanly.
 */
export async function resolveReviewFilesForTurn(
  db: Database,
  inputs: readonly ReviewFileInput[],
  caller: ReviewFileCaller,
  assignmentForPower?: AssignmentRow
): Promise<StoredReviewFile[]> {
  if (!isOwnLife()) {
    throw notDone(
      "`reviewFiles` is only available on the owner's own Life computer."
    );
  }
  if (
    assignmentForPower !== undefined &&
    (await readAssignmentPower(db, assignmentForPower)) !== "full"
  ) {
    throw notDone(
      "this task's power is read-only, so it cannot attach local or private `reviewFiles`."
    );
  }
  const attached: { index: number; name: string }[] = [];
  const failures: string[] = [];
  const stored: StoredReviewFile[] = [];
  for (const [i, input] of inputs.entries()) {
    // biome-ignore lint/performance/noAwaitInLoops: bounded <= 12 files, sequential for deterministic ownership writes.
    const res =
      input.path !== undefined
        ? await resolveFromPath(db, input, caller)
        : await resolveFromKeptId(db, input, caller);
    if (res.ok) {
      stored.push(res.file);
      attached.push({ index: i + 1, name: res.file.name });
    } else {
      const label = input.name ?? input.file ?? input.path ?? `#${i + 1}`;
      failures.push(`#${i + 1} (${label}): ${res.why}`);
    }
  }
  if (failures.length > 0) {
    const okNote =
      attached.length > 0
        ? ` Ready: ${attached.map((a) => `#${a.index} ${a.name}`).join(", ")}.`
        : "";
    throw notDone(
      `reviewFiles failed (${failures.length} of ${inputs.length}): ${failures.join("; ")}.${okNote}`
    );
  }
  return stored;
}
