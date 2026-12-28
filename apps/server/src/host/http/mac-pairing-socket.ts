import { lstatSync, mkdirSync, unlinkSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

import { z } from "zod";

const reply = z.object({ link: z.string().startsWith("life://pair?") });

/** The sandboxed app can reach this socket alone. The local key stays in the host, and no caller
 * supplies a URL, method or headers. Access to the socket requires the owner's private directory. */
export function serveMacPairing(
  directory: string,
  issue: () => Promise<Response>
) {
  mkdirSync(directory, { mode: 0o700, recursive: true });
  const dir = lstatSync(directory);
  if (
    !dir.isDirectory() ||
    dir.uid !== process.getuid?.() ||
    dir.mode % 0o100 !== 0
  ) {
    return undefined;
  }
  const path = join(directory, "mac.sock");
  if (lstatSync(path, { throwIfNoEntry: false })?.isSocket() === true) {
    unlinkSync(path);
  }
  const server = createServer((socket) => {
    socket.on("error", () => {
      socket.destroy();
    });
    socket.setTimeout(5000, () => {
      socket.destroy();
    });
    socket.once("data", (bytes: Buffer) => {
      if (!bytes.equals(Buffer.from("pair"))) {
        socket.destroy();
        return;
      }
      issue()
        .then(async (response) => {
          if (!response.ok) {
            socket.destroy();
            return;
          }
          const { link } = reply.parse(await response.json());
          socket.end(link);
        })
        .catch(() => {
          socket.destroy();
        });
    });
  });
  server.on("error", () => {
    server.close();
  });
  server.listen(path);
  return () => {
    server.close();
  };
}
