import { describe, expect, it, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";

import {
  COMPUTER_HANDOFFS,
  readComputerHandoff,
} from "../../memory/asks/computer-handoff";
import {
  clearComputerHandoffs,
  putComputerHandoff,
} from "../setup/computer-handoffs";
import { removeRunKey } from "./launch-at-login";
import { trayHandoffWritesOf, trayStepOf } from "./supervise";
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
  it("windows-tray-pair: setup resumes and pairing always targets its own page, even before start", () => {
    expect(trayStepOf("set-up-life")).toBeUndefined();
    expect(trayStepOf("pair-an-app")).toBe("pair");
    expect(trayStepOf("agent-accounts")).toBe("agents");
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
    expect(performance.now() - started).toBeLessThan(100);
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
