import { describe, expect, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LIFE_STATE_DIR } from "../../core/paths";
import { locked } from "../store/memory-lock";
import {
  convertInstructionsAtStart,
  convertInstructionsToV2,
} from "./convert-instructions-v2";
import {
  INSTRUCTIONS,
  OwnerInstruction,
  readInstructions,
} from "./instructions";

// The one-time v1 → v2 conversion, on a made-up file: a quiet friend, a shop he stays out of, an exact alert, a style
// line, his words alone, and one already v2. Removed with its converter once run on his data.

const at = "2026-11-18T10:00:00.000Z";
const V1 = [
  {
    at,
    effect: "quiet",
    id: "ins_00000000000a",
    said: "Keep Kit quiet",
    schemaVersion: 1,
    scope: "person:kit",
    text: "Keep Kit quiet",
  },
  {
    at,
    effect: "out",
    id: "ins_00000000000b",
    said: "Stay out of the bakery",
    schemaVersion: 1,
    scope: "project:bakery",
    text: "The bakery is mine",
  },
  {
    alert: {
      delivery: "push",
      filter: { channels: ["mail"], person: "person:kit" },
    },
    at,
    effect: "alert",
    id: "ins_00000000000c",
    said: "Tell me at once when Kit mails",
    schemaVersion: 1,
    scope: "all",
    text: "Alert on mail from Kit",
  },
  {
    at,
    effect: "style",
    id: "ins_00000000000d",
    replaces: "ins_00000000000b",
    said: "Be brief",
    schemaVersion: 1,
    scope: "all",
    text: "Short replies",
    until: "2026-12-30T00:00:00.000Z",
    via: "tap",
  },
  {
    at,
    id: "ins_00000000000e",
    said: "Mind the garden",
    schemaVersion: 1,
    scope: "all",
    text: "Mind the garden",
  },
];
const V2 = {
  at,
  id: "ins_00000000000f",
  said: "Be gentle with Ana",
  schemaVersion: 2,
  scope: "Ana's chats",
  text: "Be gentle with Ana",
};
const CONVERTED = V1.length;

const textOf = (lines: object[]) =>
  lines.map((l) => `${JSON.stringify(l)}\n`).join("");

/** Runs `check` on a made-up data folder holding `lines`, removed after. */
const withFile = async (
  lines: object[],
  check: (f: { backupDir: string; file: string; text: string }) => Promise<void>
) => {
  const dir = await mkdtemp(join(tmpdir(), "life-convert-instructions-"));
  try {
    await mkdir(join(dir, "memory"));
    const file = join(dir, "memory", "instructions.jsonl");
    const text = textOf(lines);
    await writeFile(file, text);
    await check({ backupDir: join(dir, "backup"), file, text });
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
};

/** The made-up file converted: the run's result and its lines as read back. */
const convertedOf = async (lines: object[]) => {
  let result: unknown;
  let read: OwnerInstruction[] = [];
  await withFile(lines, async ({ backupDir, file }) => {
    result = await convertInstructionsToV2({ backupDir, commit: false, file });
    read = (await readFile(file, "utf-8"))
      .trim()
      .split("\n")
      .map((l) => OwnerInstruction.parse(JSON.parse(l)));
  });
  return { lines: read, result };
};

describe("convertInstructionsToV2: the v1 → v2 conversion", () => {
  test("case instructions-v2-conversion: line for line, in order, a v2 line kept as it was", async () => {
    const { lines, result } = await convertedOf([...V1, V2]);
    expect(result).toMatchObject({ changed: CONVERTED, lines: CONVERTED + 1 });
    expect(lines.map((l) => l.id)).toStrictEqual([
      ...V1.map((l) => l.id),
      V2.id,
    ]);
    expect(lines.at(-1)).toStrictEqual(OwnerInstruction.parse(V2));
  });

  test("a code effect keeps its subject key as `about`, an exact alert its spec", async () => {
    const [quiet, , alert] = (await convertedOf(V1)).lines;
    expect(quiet).toMatchObject({
      effect: { about: "person:kit", kind: "quiet" },
      scope: "person:kit",
      text: "Keep Kit quiet",
    });
    expect(alert?.effect).toStrictEqual({
      about: "all",
      kind: "alert",
      spec: {
        delivery: "push",
        filter: { channels: ["mail"], person: "person:kit" },
      },
    });
    expect(alert?.scope).toBe("everything");
  });

  test("any other effect becomes words before the line's text, the rest kept", async () => {
    const [, out, , style, words] = (await convertedOf(V1)).lines;
    expect(out?.effect).toBeUndefined();
    expect(out).toMatchObject({
      said: "Stay out of the bakery",
      scope: "project:bakery",
      text: "Stop handling these matters: stay out of them. The bakery is mine",
    });
    expect(style).toMatchObject({
      replaces: "ins_00000000000b",
      text: "How to talk: Short replies",
      until: "2026-12-30T00:00:00.000Z",
      via: "tap",
    });
    expect(words).toMatchObject({
      scope: "everything",
      text: "Mind the garden",
    });
    expect(words?.effect).toBeUndefined();
  });
});

describe("convertInstructionsToV2: its backup", () => {
  test("the backup is the file as it was, byte for byte", async () => {
    await withFile([...V1, V2], async ({ backupDir, file, text }) => {
      await convertInstructionsToV2({ backupDir, commit: false, file });
      const backups = await readdir(backupDir);
      expect(backups).toHaveLength(1);
      expect(await readFile(join(backupDir, backups[0] ?? ""), "utf-8")).toBe(
        text
      );
    });
  });
});

describe("convertInstructionsToV2: a second run", () => {
  test("a second run changes nothing and keeps no second backup; a dry run writes nothing", async () => {
    await withFile(V1, async ({ backupDir, file, text }) => {
      expect(
        await convertInstructionsToV2({ backupDir, dryRun: true, file })
      ).toMatchObject({ changed: CONVERTED, dryRun: true });
      expect(await readFile(file, "utf-8")).toBe(text);
      await convertInstructionsToV2({ backupDir, commit: false, file });
      const once = await readFile(file, "utf-8");
      expect(
        await convertInstructionsToV2({ backupDir, commit: false, file })
      ).toMatchObject({ changed: 0 });
      expect(await readFile(file, "utf-8")).toBe(once);
      expect(await readdir(backupDir)).toHaveLength(1);
    });
  });
});

describe("convertInstructionsToV2: an unreadable line", () => {
  test("a line it can't read stops the run before anything is written", async () => {
    const teleport = {
      at,
      effect: "teleport",
      id: "ins_00000000001a",
      said: "Beam me up",
      schemaVersion: 1,
      scope: "all",
      text: "Beam me up",
    };
    await withFile([...V1, teleport], async ({ backupDir, file, text }) => {
      await expect(
        convertInstructionsToV2({ backupDir, commit: false, file })
      ).rejects.toThrow("unknown effect teleport");
      expect(await readFile(file, "utf-8")).toBe(text);
    });
  });
});

describe("convertInstructionsToV2: before it runs", () => {
  test("before the conversion runs, a v1 line is skipped by the readers, never a failed read", async () => {
    await writeFile(INSTRUCTIONS, textOf([V1[0] ?? {}, V2]));
    try {
      expect(readInstructions().map((i) => i.id)).toStrictEqual([V2.id]);
    } finally {
      await rm(INSTRUCTIONS, { force: true });
    }
  });
});

describe("convertInstructionsAtStart: Life's start", () => {
  test("case instructions-converted-at-start: three starts at once convert once, waiting for a run that holds the lock", async () => {
    await withFile([...V1, V2], async ({ backupDir, file }) => {
      const o = { backupDir, commit: false, file };
      let letGo: () => void = () => undefined;
      const night = locked(
        () =>
          new Promise<void>((done) => {
            letGo = done;
          })
      );
      const waiting = Promise.withResolvers<void>();
      const pause = async (): Promise<void> => {
        waiting.resolve();
        await night;
      };
      const starts = Promise.all([
        convertInstructionsAtStart(o, pause),
        convertInstructionsAtStart(o, pause),
        convertInstructionsAtStart(o, pause),
      ]);
      await waiting.promise;
      expect(await readFile(file, "utf-8")).toContain('"schemaVersion":1');
      letGo();
      await night;
      await starts;
      expect(await readFile(file, "utf-8")).not.toContain('"schemaVersion":1');
      expect(await readdir(backupDir)).toHaveLength(1);
    });
  });

  test("a line it can't read refuses the start and writes nothing", async () => {
    const unread = { ...V1[0], effect: "teleport" };
    await withFile([unread], async ({ backupDir, file, text }) => {
      await expect(
        convertInstructionsAtStart({ backupDir, commit: false, file })
      ).rejects.toThrow("unknown effect teleport");
      expect(await readFile(file, "utf-8")).toBe(text);
    });
  });

  test("nothing to convert: a start reads on without the lock", async () => {
    await withFile([V2], async ({ backupDir, file, text }) => {
      await locked(() =>
        convertInstructionsAtStart({ backupDir, commit: false, file })
      );
      expect(await readFile(file, "utf-8")).toBe(text);
    });
  });

  test("holds instructions.lock across compare-and-write so a concurrent append is never lost", async () => {
    await withFile(V1, async ({ backupDir, file, text }) => {
      const lockPath = join(LIFE_STATE_DIR, "instructions.lock");
      const appended = `${JSON.stringify(V2)}\n`;
      const script = `
        const { withSyncLock } = await import(${JSON.stringify(join(import.meta.dir, "../../core/lock.ts"))});
        const { appendFileSync, readdirSync, readFileSync } = await import("node:fs");
        withSyncLock(${JSON.stringify(lockPath)}, () => {
          console.log("locked");
          const deadline = Date.now() + 5000;
          while (Date.now() < deadline) {
            try {
              if (readdirSync(${JSON.stringify(backupDir)}).length > 0) break;
            } catch {}
            Bun.sleepSync(5);
          }
          Bun.sleepSync(30);
          if (readFileSync(${JSON.stringify(file)}, "utf8") !== ${JSON.stringify(text)}) {
            throw new Error("converter overwrote file while instructions.lock was held");
          }
          appendFileSync(${JSON.stringify(file)}, ${JSON.stringify(appended)});
        });
      `;
      const holder = Bun.spawn([process.execPath, "-e", script], {
        stderr: "pipe",
        stdin: "ignore",
        stdout: "pipe",
      });
      const reader = holder.stdout.getReader();
      try {
        expect(new TextDecoder().decode((await reader.read()).value)).toContain(
          "locked"
        );
        const result = await convertInstructionsToV2({
          backupDir,
          commit: false,
          file,
        });
        expect(result).toBeNull();
        expect(await holder.exited).toBe(0);
        expect(await readFile(file, "utf-8")).toBe(text + appended);
      } finally {
        reader.releaseLock();
        holder.kill();
      }
    });
  });
});
