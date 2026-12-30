import { describe, expect, test } from "bun:test";

import { MOVE_STAGES } from "../../wire/settings/mac-step-catalog";
import { MoveError } from "../backups/move";
import { buildMoveCommand } from "../commands/move-command";
import { isSetupCommand } from "./setup-server";
import {
  createMoveActions,
  effectiveMoveMode,
  isMoveSourceActiveElsewhere,
  movePageHtml,
  parseMoveJson,
  parseMoveProgressLine,
  stageListHtml,
} from "./setup/setup-move.js";

const makeStorage = () => {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    removeItem: (k: string) => map.delete(k),
    setItem: (k: string, v: string) => map.set(k, v),
  };
};

describe("Windows Move UI controls & real progress (C2)", () => {
  test("isSetupCommand allows --progress on move prepare and move restore", () => {
    expect(isSetupCommand(["move", "prepare", "--progress"])).toBe(true);
    expect(
      isSetupCommand([
        "move",
        "restore",
        "C:\\Users\\test\\OneDrive",
        "--key-stdin",
        "--progress",
      ])
    ).toBe(true);
    expect(
      isSetupCommand([
        "move",
        "restore",
        "C:\\Users\\test\\OneDrive",
        "--key-stdin",
        "--progress",
        "--takeover",
      ])
    ).toBe(true);
    expect(isSetupCommand(["move", "restore", "C:\\x", "--progress"])).toBe(
      false
    );
    expect(isSetupCommand(["move", "prepare", "--progress", "--extra"])).toBe(
      false
    );
  });

  test("parseMoveProgressLine and parseMoveJson cleanly separate NDJSON progress from final reply", () => {
    const p1 = JSON.stringify({
      label: "Waiting for memory to finish saving",
      phase: "waiting_lock",
      stage: 0,
      type: "progress",
    });
    const reply = JSON.stringify({
      lifeFiles: 12,
      ok: true,
      voiceRestored: true,
    });
    expect(parseMoveProgressLine(p1)).toEqual({
      label: "Waiting for memory to finish saving",
      phase: "waiting_lock",
      stage: 0,
    });
    expect(parseMoveProgressLine(reply)).toBeNull();
    expect(parseMoveJson(`${p1}\n${reply}\n`)).toEqual({
      lifeFiles: 12,
      ok: true,
      voiceRestored: true,
    });
  });

  test("movePageHtml distinguishes parked vs active elsewhere and shows park instructions", () => {
    const htmlActive = movePageHtml({
      app: { started: false },
      moveFolder: "C:\\OneDrive",
      moveMode: "arrive",
      moveSources: [
        {
          activeHost: {
            hostId: "h1",
            platform: "macos",
            state: "active",
            updatedAt: "2026-12-26T10:00:00Z",
          },
          folder: "C:\\OneDrive",
          hasConfig: true,
          name: "OneDrive",
          repository: "C:\\OneDrive\\Life backup\\restic",
        },
      ],
    });
    expect(htmlActive).toContain("Still running on another computer");
    expect(htmlActive).toContain("Move to another computer");
    expect(htmlActive).toContain("Prepare to move");
    expect(htmlActive).toContain("Check again");

    const htmlParked = movePageHtml({
      app: { started: false },
      moveFolder: "C:\\OneDrive",
      moveMode: "arrive",
      moveSources: [
        {
          activeHost: {
            hostId: "h1",
            platform: "macos",
            state: "parked",
            updatedAt: "2026-12-26T10:05:00Z",
          },
          folder: "C:\\OneDrive",
          hasConfig: true,
          name: "OneDrive",
          repository: "C:\\OneDrive\\Life backup\\restic",
        },
      ],
    });
    expect(htmlParked).toContain("Ready to move (parked)");
    expect(htmlParked).not.toContain("data-move-active-elsewhere");
  });

  test("restore streams real progress, then lists what is left as Life reads it, and Finish later keeps the move open", async () => {
    const asked: string[] = [];
    let finished = 0;
    const summary = {
      brought: "Memory, messages and recordings came with it.",
      lines: [
        { id: "google", name: "Google", state: "done", step: "sources" },
        {
          act: "Link",
          id: "network:whatsapp",
          name: "WhatsApp",
          state: "todo",
          step: "messaging",
        },
        { act: "Pair", id: "apps", name: "Paired apps", state: "failed" },
        { id: "one_password", name: "1Password", state: "todo" },
        { id: "plugins", name: "Plugins", state: "todo" },
      ],
    };
    (globalThis as Record<string, unknown>).sessionStorage = makeStorage();
    const stagesSeen: number[] = [];
    const S: Record<string, unknown> = {
      app: { started: false },
      current: "move",
      explicitStep: "move",
      moveFolder: "C:\\OneDrive",
      moveKey: "key-123",
      moveMode: "arrive",
      moveSources: [],
    };
    /** What Life answers instead of the list. */
    let reply: string | undefined;
    const actions = createMoveActions({
      S,
      command: (args, _input, onLine) => {
        if (args[1] === "discover")
          return Promise.resolve({
            code: 0,
            out: JSON.stringify(S.moveSources),
          });
        asked.push(args.slice(0, 2).join(" "));
        if (args[1] === "summary") {
          return Promise.resolve({
            code: reply === "" ? 1 : 0,
            out: reply ?? JSON.stringify(summary),
          });
        }
        if (args[1] === "finish") {
          return Promise.resolve({ code: 0, out: '{"ok":true}' });
        }
        expect(args).toEqual([
          "move",
          "restore",
          "C:\\OneDrive",
          "--key-stdin",
          "--progress",
        ]);
        const p0 = JSON.stringify({
          label: "Unlocking your backup",
          phase: "verifying",
          stage: 0,
          type: "progress",
        });
        const p1 = JSON.stringify({
          label: "Unpacking memory and archive",
          phase: "unpacking_life",
          stage: 1,
          type: "progress",
        });
        const p2 = JSON.stringify({
          label: "Restoring voice recordings",
          phase: "importing_voice",
          stage: 2,
          type: "progress",
        });
        const final = JSON.stringify({
          lifeFiles: 19,
          ok: true,
          voiceRestored: true,
        });
        onLine?.(p0);
        stagesSeen.push(Number(S.moveStage));
        onLine?.(p1);
        stagesSeen.push(Number(S.moveStage));
        onLine?.(p2);
        stagesSeen.push(Number(S.moveStage));
        onLine?.(final);
        return Promise.resolve({
          code: 0,
          out: [p0, p1, p2, final].join("\n"),
        });
      },
      draw: () => undefined,
      finish: () => {
        finished += 1;
      },
      readApp: () => Promise.resolve(),
      readState: () => Promise.resolve(),
      shownStep: () => String(S.current),
    });

    const local = {
      activeHost: {
        hostId: "this-computer",
        platform: "win32",
        state: "active",
        updatedAt: "2026-12-25T17:00:00Z",
      },
      folder: S.moveFolder,
      hasConfig: true,
      isActiveHere: true,
      name: "Cloud",
      repository: "repo",
    };
    S.moveSources = [local];
    S.moveErrorCode = "active_elsewhere";
    S.moveError = "Previous warning";
    await actions.discover(undefined, { silent: true });
    expect(S.moveErrorCode).toBe("");
    expect(S.moveError).toBe("");
    expect(isMoveSourceActiveElsewhere(S)).toBe(false);
    expect(movePageHtml(S)).toContain("On this PC");
    expect(movePageHtml(S)).not.toContain("data-move-takeover");
    expect(movePageHtml(S)).not.toContain("Still running on another computer");
    await actions.restore(false);
    expect(stagesSeen).toEqual([0, 1, 2]);
    expect(S.moveMode).toBe("restored");
    await Bun.sleep(0);
    const html = movePageHtml(S);
    expect(html).toContain("Your Life is here");
    expect(html).toContain(
      "Memory, messages and recordings came with it. Five things to reconnect."
    );
    expect(html).toContain('data-move-line="messaging"');
    expect(html).toContain("It didn’t come over");
    expect(html).toContain("In Settings on your phone");
    expect(html).toContain("Add their keys again in Terminal");
    expect(html).toContain("Finish later");

    await actions.continueAfterRestore();
    expect(finished).toBe(1);
    expect(asked).not.toContain("move finish");

    // A read that fails or makes no sense never ends the move, and there is always a way out.
    S.moveSummary = null;
    for (const out of ["", "not json"]) {
      reply = out;
      actions.showList();
      await Bun.sleep(0);
      expect(movePageHtml(S)).toContain("Checking what is left");
      expect(movePageHtml(S)).toContain("Finish later");
    }
    // Life kept nothing of it: it can't tell, so it isn't done.
    reply = "null";
    actions.showList();
    await Bun.sleep(0);
    expect(movePageHtml(S)).toContain("Life can’t tell yet");
    expect(movePageHtml(S)).toContain("Finish later");
    reply = undefined;

    // What Life can't be sure of doesn't hold "Done" back, and isn't called reconnected.
    reply = JSON.stringify({
      brought: "Memory came with it.",
      lines: [
        { id: "google", name: "Google", state: "done" },
        {
          id: "others",
          isOptional: true,
          name: "1Password and plugins",
          state: "unknown",
        },
      ],
    });
    actions.showList();
    await Bun.sleep(0);
    expect(movePageHtml(S)).toContain("What’s left is up to you.");
    expect(movePageHtml(S)).toContain("If you used them");
    expect(movePageHtml(S)).toContain(">Done</button>");
    reply = undefined;

    // Everything works: the same button ends the move.
    summary.lines = summary.lines.map((line) => ({ ...line, state: "done" }));
    actions.showList();
    await Bun.sleep(0);
    expect(movePageHtml(S)).toContain("Everything is reconnected.");
    expect(movePageHtml(S)).toContain(">Done</button>");
    await actions.continueAfterRestore();
    expect(asked).toContain("move finish");
    expect(finished).toBe(2);
    actions.stop();
  });

  test("parked retry uses only this PC’s configured active backup and respects a cleared folder", async () => {
    const repository = "C:\\Custom\\restic";
    const source = {
      activeHost: {
        hostId: "computer",
        platform: "win32",
        state: "active",
        updatedAt: "2026-12-29T00:00:00Z",
      },
      folder: "C:\\Custom",
      name: "Custom",
      repository,
      hasConfig: true,
      isActiveHere: true,
    };
    const S: Record<string, unknown> = {
      app: { started: true, moveParked: true },
      current: "move",
      settings: { backup: { repository } },
      moveSources: [source],
    };
    expect(movePageHtml(S)).toContain(
      'class="chip" data-move-open="arrive" data-move-folder="C:\\Custom"'
    );
    for (const other of [
      { repository: "elsewhere" },
      { isActiveHere: false },
      { activeHost: null },
    ]) {
      expect(
        movePageHtml({ ...S, moveSources: [{ ...source, ...other }] })
      ).not.toContain("data-move-folder=");
    }
    const asked: string[][] = [];
    const actions = createMoveActions({
      S,
      command: (args) => {
        asked.push(args);
        return Promise.resolve({ code: 0, out: JSON.stringify([source]) });
      },
      draw: () => undefined,
      finish: () => undefined,
      readApp: () => Promise.resolve(),
      readState: () => Promise.resolve(),
    });
    S.moveMode = "arrive";
    actions.leaveArrive();
    expect(asked).toEqual([["move", "discover", repository]]);
    S.moveMode = "arrive";
    await Promise.resolve();
    await actions.discover();
    expect(S.moveFolder).toBe(source.folder);
    S.moveKey = "synthetic";
    const foreign = { ...source, isActiveHere: false };
    for (const blank of ["", "   "]) {
      S.moveFolder = blank;
      await actions.discover();
      expect(S.moveFolder).toBe(blank);
      const html = movePageHtml({ ...S, moveSources: [foreign] });
      expect(html).not.toContain('class="opt on"');
      expect(html).not.toContain("data-move-active-elsewhere");
      expect(html).toContain("data-move-restore disabled");
    }
  });

  test("leaveArrive returns to Welcome on fresh PC and Resting on parked PC", () => {
    (globalThis as Record<string, unknown>).sessionStorage = makeStorage();
    const S: Record<string, unknown> = {
      app: { moveParked: false, started: false },
      current: "move",
      explicitStep: "move",
      moveError: "Some error",
      moveMode: "arrive",
    };
    const actions = createMoveActions({
      S,
      command: () => Promise.resolve({ code: 0, out: "[]" }),
      draw: () => undefined,
      finish: () => undefined,
      readApp: () => Promise.resolve(),
      readState: () => Promise.resolve(),
    });
    actions.leaveArrive();
    expect(S.current).toBe("computer");
    expect(S.moveMode).toBeUndefined();
    expect(S.moveError).toBe("");

    S.app = { moveParked: true, started: true };
    S.moveMode = "arrive";
    actions.leaveArrive();
    expect(S.moveMode).toBe("resting");
    expect(isMoveSourceActiveElsewhere(S)).toBe(false);

    // Busy guard: leaveArrive must be a no-op while restoring or discovering.
    S.app = { moveParked: false, started: false };
    S.moveMode = "arrive";
    S.moveBusy = "restoring";
    S.current = "move";
    actions.leaveArrive();
    expect(S.current).toBe("move");
    expect(S.moveMode).toBe("arrive");
  });

  test("effectiveMoveMode resolves arrive on fresh deep-link and discover guards against concurrent stacking", async () => {
    (globalThis as Record<string, unknown>).sessionStorage = makeStorage();
    expect(effectiveMoveMode({ app: { started: false } })).toBe("arrive");
    expect(effectiveMoveMode({ app: { started: true } })).toBe("leave");
    expect(
      effectiveMoveMode({ app: { moveParked: true, started: true } })
    ).toBe("resting");

    let calls = 0;
    let releaseFirst: (() => void) | undefined;
    const S: Record<string, unknown> = {
      app: { started: false },
      current: "move",
      explicitStep: "move",
      moveFolder: "C:\\OneDrive",
      moveSources: [],
    };
    const actions = createMoveActions({
      S,
      command: () => {
        calls += 1;
        return new Promise((resolve) => {
          releaseFirst = () => {
            resolve({ code: 0, out: "[]" });
          };
        });
      },
      draw: () => undefined,
      finish: () => undefined,
      readApp: () => Promise.resolve(),
      readState: () => Promise.resolve(),
      shownStep: () => "move",
    });

    const p1 = actions.discover("C:\\OneDrive", { silent: true });
    const p2 = actions.discover("C:\\OneDrive", { silent: true });
    expect(calls).toBe(1);
    if (releaseFirst !== undefined) {
      releaseFirst();
    }
    await Promise.all([p1, p2]);
    actions.stop();
  });

  test("buildMoveCommand --progress emits compact single-line NDJSON for both success and error", async () => {
    const captureStdout = async (
      fn: () => Promise<unknown>
    ): Promise<string> => {
      let out = "";
      const origWrite = process.stdout.write.bind(process.stdout);
      process.stdout.write = (chunk: string | Uint8Array) => {
        out +=
          typeof chunk === "string"
            ? chunk
            : Buffer.from(chunk).toString("utf8");
        return true;
      };
      try {
        await fn();
      } finally {
        process.stdout.write = origWrite;
      }
      return out;
    };

    const okSlot = { code: 0 };
    const okCmd = buildMoveCommand(okSlot, {
      prepareMove: (deps) => {
        deps?.onProgress?.({
          label: "Saving memory and archive",
          phase: "backup_life",
          stage: 1,
          type: "progress",
        });
        return Promise.resolve({
          hostId: "host-1",
          lifeSnapshotId: "snap-1",
          parkedAt: "2026-12-26T12:00:00.000Z",
          repository: "/tmp/repo",
          voiceSnapshotId: null,
        });
      },
    });
    const okOut = await captureStdout(() =>
      okCmd.parseAsync(["node", "move", "prepare", "--progress"])
    );
    expect(okSlot.code).toBe(0);
    const okLines = okOut.trim().split("\n");
    expect(okLines).toHaveLength(2);
    for (const line of okLines) {
      expect(() => {
        JSON.parse(line);
      }).not.toThrow();
    }
    expect(parseMoveProgressLine(okLines[0] ?? "")).toEqual({
      label: "Saving memory and archive",
      phase: "backup_life",
      stage: 1,
    });
    expect(parseMoveJson(okOut)).toMatchObject({
      hostId: "host-1",
      lifeSnapshotId: "snap-1",
      ok: true,
    });

    const errSlot = { code: 0 };
    const errCmd = buildMoveCommand(errSlot, {
      restoreFromMove: (_opts, deps) => {
        deps?.onProgress?.({
          label: "Unlocking your backup",
          phase: "verifying",
          stage: 0,
          type: "progress",
        });
        return Promise.reject(
          new MoveError("active_elsewhere", "Running on another computer")
        );
      },
    });
    const errOut = await captureStdout(() =>
      errCmd.parseAsync(["node", "move", "restore", "/tmp/repo", "--progress"])
    );
    expect(errSlot.code).toBe(2);
    const errLines = errOut.trim().split("\n");
    expect(errLines).toHaveLength(2);
    for (const line of errLines) {
      expect(() => {
        JSON.parse(line);
      }).not.toThrow();
    }
    expect(parseMoveJson(errOut)).toEqual({
      code: "active_elsewhere",
      error: "Running on another computer",
      ok: false,
    });
  });

  test("move stage labels come from MOVE_STAGES, include added server stages, and show streamed label when missing or unknown", () => {
    const leaveHtml = movePageHtml({
      app: { started: true },
      moveBusy: "preparing",
      moveMode: "leave",
      moveStage: 3,
      settings: { backup: { repository: "C:\\OneDrive\\restic" } },
    });
    for (const label of MOVE_STAGES.leave) {
      expect(leaveHtml).toContain(label);
    }

    const arriveHtml = movePageHtml({
      app: { started: false },
      moveBusy: "restoring",
      moveMode: "arrive",
      moveStage: 3,
    });
    for (const label of MOVE_STAGES.arrive) {
      expect(arriveHtml).toContain(label);
    }

    // A stage added on the server reaches the Windows page with no client change.
    const extendedHtml = movePageHtml(
      {
        app: { started: false },
        moveBusy: "restoring",
        moveMode: "arrive",
        moveStage: 4,
      },
      {
        arrive: [...MOVE_STAGES.arrive, "Verifying restored search index"],
        leave: MOVE_STAGES.leave,
      }
    );
    expect(extendedHtml).toContain("Verifying restored search index");
    expect(extendedHtml).toContain('class="move-stage now"');

    // Missing labels fall back to the streamed detail label, never a blank or fake list.
    const missingHtml = movePageHtml(
      {
        app: { started: false },
        moveBusy: "restoring",
        moveMode: "arrive",
        moveStage: 1,
        moveStageDetail: "Unpacking memory and archive",
      },
      {}
    );
    expect(missingHtml).toContain("Unpacking memory and archive");
    expect(missingHtml).not.toContain("Unlocking your backup");
    expect(stageListHtml(undefined, 0, undefined)).toBe("");

    // An unknown stage index beyond the list still renders its streamed label.
    const unknownStageHtml = stageListHtml(
      MOVE_STAGES.leave,
      9,
      "Compacting snapshot"
    );
    expect(unknownStageHtml).toContain("Compacting snapshot");
    expect(unknownStageHtml).toContain('class="move-stage now"');
  });
});
