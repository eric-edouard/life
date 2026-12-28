import { readFileSync } from "node:fs";

import { Command } from "commander";

import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { readLoadedPluginIds } from "../../plugins/loader";
import { listInstalledPlugins } from "../../plugins/plugin-state";
import type { MoveProgressEvent } from "../backups/move";
import {
  discoverMoveSources,
  MoveError,
  moveStatus,
  prepareMove,
  resumeMove,
} from "../backups/move";
import { removeMoveReceipt } from "../backups/move-receipt";
import { restoreFromMove } from "../backups/move-restore";
import type { MovedPlugin } from "../status/move-summary";
import { readMoveSummary } from "../status/move-summary";
import type { ExitSlot } from "./cli-output";
import { addSub, printJson } from "./cli-output";

/** The plugins here; none when their list can't be read, so the rest of a move's list still shows. */
export function readMovedPlugins(dir?: string): MovedPlugin[] {
  const started = readLoadedPluginIds();
  try {
    // One whose manifest can't be read says nothing of its keys: as good as missing.
    return listInstalledPlugins(dir).flatMap(({ enabled, id, permissions }) =>
      id === undefined
        ? []
        : [
            {
              id,
              isOn: enabled,
              isStarted: started.includes(id),
              keys: permissions?.secrets ?? [],
            },
          ]
    );
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "move.plugins" });
    return [];
  }
}

async function readKeyFromStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    if (typeof chunk === "string") {
      chunks.push(Buffer.from(chunk));
    } else if (chunk instanceof Uint8Array) {
      chunks.push(Buffer.from(chunk));
    }
  }
  return Buffer.concat(chunks).toString("utf8").trim();
}

const writeReply = (payload: unknown, compact: boolean): void => {
  if (compact) {
    process.stdout.write(`${JSON.stringify(payload)}\n`);
    return;
  }
  printJson(payload);
};

function handleMoveError(error: unknown, compact = false): number {
  if (error instanceof MoveError) {
    writeReply(
      {
        code: error.code,
        error: error.message,
        ...(error.lease ? { lease: error.lease } : {}),
        ok: false,
      },
      compact
    );
    return 2;
  }
  writeReply(
    {
      code: "restore_failed",
      error: error instanceof Error ? error.message : String(error),
      ok: false,
    },
    compact
  );
  return 1;
}

const writeProgressLine = (event: MoveProgressEvent): void => {
  process.stdout.write(`${JSON.stringify(event)}\n`);
};

export interface MoveCommandOps {
  prepareMove?: typeof prepareMove;
  restoreFromMove?: typeof restoreFromMove;
}

export const buildMoveCommand = (
  slot: ExitSlot,
  ops: MoveCommandOps = {}
): Command => {
  const runPrepare = ops.prepareMove ?? prepareMove;
  const runRestore = ops.restoreFromMove ?? restoreFromMove;
  const cmd = new Command("move").description(
    "Move this Life instance between computers using your encrypted backup"
  );

  addSub(cmd, "discover [folders...]", slot, (folders: string[]) => {
    printJson(discoverMoveSources(folders));
    return 0;
  });

  addSub(cmd, "status", slot, () => {
    printJson(moveStatus());
    return 0;
  });

  addSub(cmd, "summary", slot, async () =>
    printJson(await readMoveSummary(readMovedPlugins()))
  );

  addSub(cmd, "finish", slot, () => {
    removeMoveReceipt();
    return printJson({ ok: true });
  });

  addSub(
    cmd,
    "prepare",
    slot,
    async (opts: { progress?: boolean }) => {
      const compact = opts.progress === true;
      try {
        const result = await runPrepare(
          compact ? { onProgress: writeProgressLine } : {}
        );
        writeReply({ ok: true, ...result }, compact);
        return 0;
      } catch (error) {
        return handleMoveError(error, compact);
      }
    },
    { options: ["--progress"] }
  );

  addSub(cmd, "resume", slot, async () => {
    try {
      const result = await resumeMove();
      printJson({ ok: true, ...result });
      return 0;
    } catch (error) {
      return handleMoveError(error);
    }
  });

  addSub(
    cmd,
    "restore <folder>",
    slot,
    async (
      folder: string,
      opts: {
        keyFile?: string;
        keyStdin?: boolean;
        progress?: boolean;
        takeover?: boolean;
      }
    ) => {
      const compact = opts.progress === true;
      try {
        let key: string | undefined;
        if (typeof opts.keyFile === "string" && opts.keyFile.length > 0) {
          key = readFileSync(opts.keyFile, "utf8").trim();
        } else if (opts.keyStdin === true) {
          key = await readKeyFromStdin();
        }
        const result = await runRestore(
          {
            folder,
            key,
            takeover: opts.takeover === true,
          },
          compact ? { onProgress: writeProgressLine } : {}
        );
        writeReply({ ok: true, ...result }, compact);
        return 0;
      } catch (error) {
        return handleMoveError(error, compact);
      }
    },
    {
      options: ["--key-file <path>", "--key-stdin", "--progress", "--takeover"],
    }
  );

  return cmd;
};
