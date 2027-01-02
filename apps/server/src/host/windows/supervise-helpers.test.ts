import { describe, expect, it, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";

import {
  COMPUTER_HANDOFFS,
  readComputerHandoff,
} from "../../memory/asks/computer-handoff";
import {
  clearComputerHandoffs,
  putComputerHandoff,
} from "../platform/computer-handoffs";
import { removeRunKey } from "./launch-at-login";
import {
  lifeUrlOf,
  trayHandoffWritesOf,
  trayStepOf,
  trayWriterOf,
} from "./supervise";
import { answerWithin } from "./supervisor-loop";

test("removeRunKey treats an already-absent value as removed across Windows locales while preserving genuine errors", () => {
  // Localized non-English delete failure when the value is genuinely absent from the Run key.
  const absent = removeRunKey((verb) =>
    verb === "delete"
      ? {
          code: 1,
          ok: false,
          stderr:
            "ERREUR : le système n'a pas trouvé la clé ou la valeur de Registre spécifiée.",
        }
      : {
          code: 0,
          ok: true,
          stderr: "",
          stdout:
            '\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\r\n    OtherApp    REG_SZ    "C:\\Program Files\\Other\\other.exe"\r\n',
        }
  );
  expect(absent).toEqual({ code: 0, ok: true, stderr: "" });

  // Value still present after delete failure must stay an error.
  const stillPresent = removeRunKey((verb) =>
    verb === "delete"
      ? {
          code: 1,
          ok: false,
          stderr: "ERROR: Access is denied.",
        }
      : {
          code: 0,
          ok: true,
          stderr: "",
          stdout:
            '\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\r\n    Life    REG_SZ    "C:\\Users\\demo\\AppData\\Local\\Life\\life.exe"\r\n',
        }
  );
  expect(stillPresent).toEqual({
    code: 1,
    ok: false,
    stderr: "ERROR: Access is denied.",
  });

  // Unreadable key must stay an error.
  const accessDenied = removeRunKey(() => ({
    code: 1,
    ok: false,
    stderr: "ERROR: Access is denied.",
  }));
  expect(accessDenied).toEqual({
    code: 1,
    ok: false,
    stderr: "ERROR: Access is denied.",
  });
});

describe("trayStepOf", () => {
  const done = {
    isBackupKeyUnsaved: false,
    needsSpeechRecheck: false,
    phonePaired: true,
    started: true,
  };
  it("Open Life shows the window, and setup while something there is his to do first", () => {
    const urlOf = (
      state: Partial<typeof done> & {
        setupCursor?:
          | "computer"
          | "ai"
          | "sources"
          | "messaging"
          | "far"
          | "backup"
          | "pair"
          | "done"
          | null;
      }
    ) => lifeUrlOf("http://127.0.0.1:1/#key", () => ({ ...done, ...state }));
    expect(urlOf({})).toBe("http://127.0.0.1:1/overview#key");
    // Previously started install with no cursor preserves prior behavior.
    expect(urlOf({ phonePaired: false, setupCursor: null })).toBe(
      "http://127.0.0.1:1/overview#key"
    );
    // Pair later ("done" cursor) opens Overview.
    expect(urlOf({ phonePaired: false, setupCursor: "done" })).toBe(
      "http://127.0.0.1:1/overview#key"
    );
    // Unfinished first-run cursor opens setup without an explicit step parameter.
    expect(urlOf({ phonePaired: false, setupCursor: "sources" })).toBe(
      "http://127.0.0.1:1/#key"
    );
    // Paired install ignores stale cursor except pending recovery.
    expect(urlOf({ phonePaired: true, setupCursor: "sources" })).toBe(
      "http://127.0.0.1:1/overview#key"
    );
    expect(urlOf({ isBackupKeyUnsaved: true })).toBe("http://127.0.0.1:1/#key");
    expect(
      urlOf({ phonePaired: false, setupCursor: "sources", started: false })
    ).toBe("http://127.0.0.1:1/#key");
    expect(
      lifeUrlOf("http://127.0.0.1:1/#key", () => {
        throw new Error("settings");
      })
    ).toBe("http://127.0.0.1:1/#key");
  });

  it("Set up Life opens automatic resume without a step parameter, and langs for speech recheck", () => {
    const stepOf = (
      state: Partial<typeof done> & {
        setupCursor?: "sources" | "done" | null;
      }
    ) => trayStepOf("set-up-life", () => ({ ...done, ...state }));
    expect(stepOf({ phonePaired: false, started: false })).toBeUndefined();
    expect(stepOf({ phonePaired: false })).toBeUndefined();
    expect(
      stepOf({ phonePaired: false, setupCursor: "sources" })
    ).toBeUndefined();
    expect(stepOf({ phonePaired: false, setupCursor: "done" })).toBeUndefined();
    expect(
      stepOf({ isBackupKeyUnsaved: true, phonePaired: false })
    ).toBeUndefined();
    expect(stepOf({ needsSpeechRecheck: true })).toBe("langs");
    expect(stepOf({})).toBeUndefined();
    expect(
      trayStepOf("set-up-life", () => {
        throw new Error("unreadable settings");
      })
    ).toBeUndefined();
  });

  it("windows-tray-pair: pairing always targets its own page, even before start", () => {
    expect(trayStepOf("pair-an-app")).toBe("pair");
    expect(trayStepOf("agent-accounts")).toBe("agents");
    expect(trayStepOf("connect-google")).toBe("sources");
    expect(trayStepOf("teach-your-voice")).toBe("voice");
  });
});

describe("answerWithin", () => {
  test("answers the read when it comes in time", async () => {
    expect(await answerWithin(Promise.resolve(1), 1000, () => 2)).toBe(1);
  });

  test("falls back when the read never answers", async () => {
    expect(
      await answerWithin(
        new Promise<number>(() => {
          // Intentionally never settles.
        }),
        5,
        () => 2
      )
    ).toBe(2);
  });
});

test("the tray's handoff ack and dismiss never wait on a lock another live process holds; both land on the next poll", () => {
  const lock = `${COMPUTER_HANDOFFS}.lock`;
  const ids = ["fix:test/ack", "fix:test/dismiss"];
  for (const id of ids) {
    putComputerHandoff({ action: { kind: "none" }, id, title: id });
  }
  const other = Bun.spawn([
    process.execPath,
    "-e",
    "setTimeout(() => {}, 60_000)",
  ]);
  let refreshed = 0;
  const writes = trayHandoffWritesOf(() => {
    refreshed += 1;
  });
  try {
    writeFileSync(lock, `${other.pid}\nholder\nowner`);
    const started = performance.now();
    writes.ack(["fix:test/ack"]);
    writes.dismiss("fix:test/dismiss");
    expect(performance.now() - started).toBeLessThan(1000);
    expect(readComputerHandoff("fix:test/ack")?.acknowledgedAt).toBeNull();
    expect(readComputerHandoff("fix:test/dismiss")).toBeDefined();

    rmSync(lock, { force: true });
    writes.flush();
    expect(readComputerHandoff("fix:test/ack")?.acknowledgedAt).not.toBeNull();
    expect(readComputerHandoff("fix:test/dismiss")).toBeUndefined();
    expect(refreshed).toBe(1);
  } finally {
    other.kill();
    rmSync(lock, { force: true });
    clearComputerHandoffs(ids);
  }
});

// Regression case: windows-tray-gone. A tray that died took the whole supervisor down with an unhandled EPIPE.
test("a tray that died loses its menu and never ends Life; a closed one is told nothing", async () => {
  const broken = new Error("EPIPE: broken pipe, write");
  const failures: (() => unknown)[] = [
    () => {
      throw broken;
    },
    () => Promise.reject(broken),
  ];
  for (const fail of failures) {
    const gone: unknown[] = [];
    let writes = 0;
    const writer = trayWriterOf(
      () => {
        writes += 1;
        return fail();
      },
      (error) => {
        gone.push(error);
      }
    );
    await writer.send("menu");
    await writer.send("menu");
    expect(gone).toStrictEqual([broken]);
    expect(writes).toBe(1);
  }

  const lines: string[] = [];
  const quitting = trayWriterOf(
    (line) => lines.push(line),
    () => {
      throw new Error("not gone, closed");
    }
  );
  await quitting.send("menu");
  quitting.close();
  await quitting.send("late");
  expect(lines).toStrictEqual(["menu"]);
});
