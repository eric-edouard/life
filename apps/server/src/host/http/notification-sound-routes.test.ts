import { expect, test } from "bun:test";

import { keepSound } from "../../core/notification-sounds";
import { token, verify } from "../../test-data/connector/mcp-test-harness";
import { admittedPort } from "./auth";
import { notificationSoundRoutes } from "./notification-sound-routes";

const app = admittedPort(notificationSoundRoutes(), verify);
const read = async (id: string, extra?: Parameters<typeof token>[0]) =>
  await app.fetch(
    new Request(`http://localhost/notification-sounds/${id}`, {
      headers:
        extra === undefined
          ? {}
          : { authorization: `Bearer ${await token(extra)}` },
    })
  );
const PHONE = { agent: undefined, phone: true };

test("his phone and Mac app get a sound's bytes, and may keep them", async () => {
  const id = await keepSound("Chime", { canReadFiles: false });
  for (const app of [PHONE, { agent: undefined, macApp: true }]) {
    const answer = await read(id, app);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toBe("audio/wav");
    expect(answer.headers.get("x-content-type-options")).toBe("nosniff");
    expect(answer.headers.get("cache-control")).toContain("immutable");
    const bytes = Buffer.from(await answer.arrayBuffer());
    expect(bytes.toString("latin1", 0, 4)).toBe("RIFF");
  }
});

test("no other token gets one, and only a sound's id names a file", async () => {
  const id = await keepSound("Chime", { canReadFiles: false });
  expect((await read(id)).status).toBe(401);
  expect((await read(id, { agent: "scout" })).status).toBe(403);
  expect((await read(id, { agent: undefined })).status).toBe(403);
  for (const other of [
    "snd_0000000000000000",
    "default",
    "index.json",
    "..%2Fsettings.json",
    `${id}.wav`,
  ]) {
    expect((await read(other, PHONE)).status).toBe(404);
  }
});
