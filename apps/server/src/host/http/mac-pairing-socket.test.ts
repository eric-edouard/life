import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { serveMacPairing } from "./mac-pairing-socket";
import { serve } from "./server";

test.skipIf(process.platform === "win32")(
  "only a private pairing socket returns a fresh link on request",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "pair-"));
    let requests = 0;
    const issue = () =>
      Promise.resolve(
        Response.json({ link: `life://pair?code=${++requests}` })
      );
    let stop: (() => void) | undefined;
    try {
      chmodSync(dir, 0o755);
      expect(serveMacPairing(dir, issue)).toBeUndefined();
      chmodSync(dir, 0o700);
      stop = serveMacPairing(dir, issue);
      expect(await read(dir, "other")).toBe("");
      expect(requests).toBe(0);
      expect(await read(dir, "pair")).toBe("life://pair?code=1");
      expect(await read(dir, "pair")).toBe("life://pair?code=2");
    } finally {
      stop?.();
      rmSync(dir, { force: true, recursive: true });
    }
  }
);

const read = (dir: string, command: string) =>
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

test.skipIf(process.platform === "win32")(
  "serve starts the private socket and authorizes the local Mac link route",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "pair-"));
    const gateway = serve({
      localPort: 0,
      pairingDirectory: dir,
      publicPort: 0,
      startBackground: false,
      stateDir: dir,
    });
    try {
      const link = new URL(await read(dir, "pair"));
      expect(link.protocol).toBe("life:");
      expect(link.hostname).toBe("pair");
      expect(link.searchParams.has("macAppProof")).toBe(true);
      expect(link.searchParams.has("phoneProof")).toBe(false);
    } finally {
      gateway?.stop();
      rmSync(dir, { force: true, recursive: true });
    }
  }
);
