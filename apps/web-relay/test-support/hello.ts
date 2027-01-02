import { once } from "node:events";
import { createServer } from "node:net";
import { connect } from "node:tls";

/** A real ClientHello, as Bun's TLS writes it for `servername`. */
export async function helloFor(servername?: string): Promise<Buffer> {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error("Expected TCP server address");
  }
  const got = new Promise<Buffer>((resolve) => {
    server.once("connection", (socket) => {
      socket.once("data", (chunk: Buffer) => {
        socket.destroy();
        resolve(chunk);
      });
    });
  });
  const client = connect({
    host: "127.0.0.1",
    port: address.port,
    servername,
  });
  client.on("error", () => undefined);
  const hello = await got;
  client.destroy();
  server.close();
  return hello;
}
