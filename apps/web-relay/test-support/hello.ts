import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createServer } from "node:net";
import { connect } from "node:tls";

/** A real ClientHello, as Bun's TLS writes it for `servername`. */
export async function helloFor(servername?: string) {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const got = once(server, "connection").then(async ([socket]) => {
    const [chunk] = await once(socket, "data");
    socket.destroy();
    return chunk as Buffer;
  });
  const client = connect({
    host: "127.0.0.1",
    port: (server.address() as AddressInfo).port,
    servername,
  });
  client.on("error", () => undefined);
  const hello = await got;
  client.destroy();
  server.close();
  return hello;
}
