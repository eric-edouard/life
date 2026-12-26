import { describe, expect, test } from "bun:test";

import { isSetupCommand } from "./setup-server";
import {
  createMoveActions,
  isMoveSourceActiveElsewhere,
  movePageHtml,
  parseMoveJson,
  parseMoveProgressLine,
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

  test("restore streams real progress stages, renders post-restore summary, and continueAfterRestore advances", async () => {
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
    const actions = createMoveActions({
      S,
      command: (args, _input, onLine) => {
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
      nextStepAfterRestore: () => "ai",
      readApp: () => Promise.resolve(),
      readState: () => Promise.resolve(),
      shownStep: () => String(S.current),
    });

    await actions.restore(false);
    expect(stagesSeen).toEqual([0, 1, 2]);
    expect(S.moveMode).toBe("restored");
    const summaryHtml = movePageHtml(S);
    expect(summaryHtml).toContain("Carried over");
    expect(summaryHtml).toContain("Still to reconnect on this PC");
    expect(summaryHtml).toContain("data-move-continue");

    actions.continueAfterRestore();
    expect(S.moveMode).toBeUndefined();
    expect(S.current).toBe("ai");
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
      nextStepAfterRestore: () => "ai",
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
  });
});
