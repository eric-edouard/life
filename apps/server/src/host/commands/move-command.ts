import { readFileSync } from "node:fs";

import { Command } from "commander";

import type { MoveProgressEvent } from "../backups/move";
import {
  discoverMoveSources,
  MoveError,
  moveStatus,
  prepareMove,
  resumeMove,
} from "../backups/move";
import { restoreFromMove } from "../backups/move-restore";
import type { ExitSlot } from "./cli-output";
import { addSub, printJson } from "./cli-output";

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

function handleMoveError(error: unknown): number {
  if (error instanceof MoveError) {
    printJson({
      code: error.code,
      error: error.message,
      ...(error.lease ? { lease: error.lease } : {}),
      ok: false,
    });
    return 2;
  }
  printJson({
    code: "restore_failed",
    error: error instanceof Error ? error.message : String(error),
    ok: false,
  });
  return 1;
}

const writeProgressLine = (event: MoveProgressEvent): void => {
  process.stdout.write(`${JSON.stringify(event)}\n`);
};

export const buildMoveCommand = (slot: ExitSlot): Command => {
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

  addSub(
    cmd,
    "prepare",
    slot,
    async (opts: { progress?: boolean }) => {
      try {
        const result = await prepareMove(
          opts.progress === true ? { onProgress: writeProgressLine } : {}
        );
        printJson({ ok: true, ...result });
        return 0;
      } catch (error) {
        return handleMoveError(error);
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
      try {
        let key: string | undefined;
        if (typeof opts.keyFile === "string" && opts.keyFile.length > 0) {
          key = readFileSync(opts.keyFile, "utf8").trim();
        } else if (opts.keyStdin === true) {
          key = await readKeyFromStdin();
        }
        const result = await restoreFromMove(
          {
            folder,
            key,
            takeover: opts.takeover === true,
          },
          opts.progress === true ? { onProgress: writeProgressLine } : {}
        );
        printJson({ ok: true, ...result });
        return 0;
      } catch (error) {
        return handleMoveError(error);
      }
    },
    {
      options: ["--key-file <path>", "--key-stdin", "--progress", "--takeover"],
    }
  );

  return cmd;
};
