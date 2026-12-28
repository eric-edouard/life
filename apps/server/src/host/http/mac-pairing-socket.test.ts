import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { serveMacPairing } from "./mac-pairing-socket";

test.skipIf(process.platform === "win32")(
  "only a private pairing socket returns a fresh link on request",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "pair-"));
    let requests = 0;
    const issue = () =>
      Promise.resolve(
        Response.json({ link: `life://pair?code=${++requests}` })
      );
    const read = (command: string) =>
      new Promise<string>((resolve, reject) => {
        const socket = createConnection(join(dir, "mac.sock"), () => {
          socket.write(command);
        });
        let value = "";
        socket.setTimeout(2000, () => {
          socket.destroy(new Error("timeout"));
        });
        socket.on("data", (chunk) => {
          value += String(chunk);
        });
        socket.on("error", reject);
        socket.on("close", () => resolve(value));
      });
    let stop: (() => void) | undefined;
    try {
      chmodSync(dir, 0o755);
      expect(serveMacPairing(dir, issue)).toBeUndefined();
      chmodSync(dir, 0o700);
      stop = serveMacPairing(dir, issue);
      expect(await read("other")).toBe("");
      expect(requests).toBe(0);
      expect(await read("pair")).toBe("life://pair?code=1");
      expect(await read("pair")).toBe("life://pair?code=2");
    } finally {
      stop?.();
      rmSync(dir, { force: true, recursive: true });
    }
  }
);
