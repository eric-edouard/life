import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";

import {
  ASK_FILES_DIR,
  askFilePathOf,
} from "../../agent-service-reads/ask-files";
import { sha256Hasher, sha256Of } from "../../core/hash";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { token, verify } from "../../test-data/connector/mcp-test-harness";
import { askFileRoutes } from "./ask-files-routes";
import { admittedPort } from "./auth";
import type { PipeStream } from "./mac-link";
import { pipe } from "./mac-link";
import { createPromotableGateway } from "./minimal-gateway";
import { publicPortRoutes } from "./server";

// Files of any size over a real loopback listener, as the tunnel and the Mac link reach it. Made-up bytes throughout.

const MB = 1024 * 1024;
let gateway: ReturnType<typeof createPromotableGateway>;
let his: string;
beforeAll(async () => {
  his = `Bearer ${await token({ agent: undefined })}`;
  gateway = createPromotableGateway(
    admittedPort(askFileRoutes(), verify),
    0,
    1
  );
});
afterAll(() => {
  gateway.stop();
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
});

const headOf = (path: string, length: number, bearer: string) =>
  `POST ${path} HTTP/1.0\r\nHost: life\r\nConnection: close\r\nAuthorization: ${bearer}\r\nContent-Length: ${length}\r\n\r\n`;

/** A phone's stream over the link: the head, then `size` made-up bytes; what it took, its answer and how it ended. */
function phoneOf(
  head: string,
  size: number,
  { gapMs = 0, lostAt = Number.POSITIVE_INFINITY } = {}
) {
  const piece = Array.from({ length: 64 * 1024 }, (_, i) => i % 251);
  const answer: Buffer[] = [];
  const ends: string[] = [];
  const end = (how: string) => {
    ends.push(how);
    return Promise.resolve();
  };
  const phone = { sent: 0 };
  let isHeadSent = false;
  const stream: PipeStream = {
    recv: {
      read: async () => {
        if (!isHeadSent) {
          isHeadSent = true;
          return [...Buffer.from(head)];
        }
        if (phone.sent >= lostAt) {
          throw new Error("the phone went away");
        }
        await Bun.sleep(gapMs);
        const next = piece.slice(0, Math.min(piece.length, size - phone.sent));
        phone.sent += next.length;
        return next;
      },
      stop: () => end("stop"),
    },
    send: {
      finish: () => end("finish"),
      reset: () => end("reset"),
      writeAll: (bytes) => {
        answer.push(Buffer.from(bytes));
        return Promise.resolve();
      },
    },
  };
  return {
    answer: () => Buffer.concat(answer).toString(),
    ends,
    phone,
    stream,
  };
}
const parts = () =>
  existsSync(ASK_FILES_DIR)
    ? readdirSync(ASK_FILES_DIR).filter((name) => name.endsWith(".part"))
    : [];

/** An upload of `mb` MB from a phone in a process of its own, so only the Mac's memory is measured: its answer. */
const sendFromPhone = async (mb: number) =>
  await new Response(
    Bun.spawn(
      [
        process.execPath,
        "-e",
        `const socket = require("node:net").connect(${gateway.port}, "127.0.0.1");
        socket.on("data", (chunk) => process.stdout.write(chunk));
        const closed = new Promise((resolve) => socket.on("close", resolve));
        socket.write(process.env.HEAD);
        for (let i = 0; i < ${mb}; i += 1) {
          await new Promise((resolve) => socket.write(Buffer.alloc(${MB}, i), resolve));
        }
        await closed;`,
      ],
      { env: { ...process.env, HEAD: headOf("/files", mb * MB, his) } }
    ).stdout
  ).text();

test("200 MB, over Bun's own cap, is kept whole by its hash never held whole", async () => {
  const size = 200 * MB;
  const hasher = sha256Hasher();
  for (let i = 0; i < 200; i += 1) {
    hasher.update(Buffer.alloc(MB, i));
  }
  // Bun's first megabytes cost it some for good, whatever the size: not this file's.
  await sendFromPhone(20);
  Bun.gc(true);
  const before = process.memoryUsage().rss;
  let grown = 0;
  const watch = setInterval(() => {
    grown = Math.max(grown, process.memoryUsage().rss - before);
  }, 5);
  const answer = await sendFromPhone(200);
  clearInterval(watch);
  const id = `file_${hasher.digest("hex")}`;
  expect(answer).toStartWith("HTTP/1.1 200 OK");
  expect(answer).toEndWith(JSON.stringify({ id, size }));
  expect(`file_${await sha256Of(askFilePathOf(id))}`).toBe(id);
  // 25 to 65 MB as the garbage collector goes, whatever the size; held whole, it would be 200.
  expect(grown).toBeLessThan(size / 2);
  rmSync(askFilePathOf(id));
}, 60_000);

test("an upload longer than the listener's idle limit lands over the link", async () => {
  const { answer, ends, stream } = phoneOf(
    headOf("/files", 5 * 64 * 1024, his),
    5 * 64 * 1024,
    { gapMs: 700 }
  );
  await pipe(stream, gateway.port);
  expect(answer()).toStartWith("HTTP/1.1 200 OK");
  expect(ends).toEqual(["finish", "stop"]);
}, 20_000);

test("a refusal sent before the body is whole reaches the phone's side whole, and the body is no longer read", async () => {
  const { answer, ends, phone, stream } = phoneOf(
    headOf("/files", 100 * MB, "Bearer expired"),
    100 * MB
  );
  await pipe(stream, gateway.port);
  expect(answer()).toStartWith("HTTP/1.1 401");
  expect(answer()).toEndWith("unauthorized");
  expect(ends).toEqual(["finish", "stop"]);
  expect(phone.sent).toBeLessThan(100 * MB);
}, 20_000);

test("a phone lost mid-body resets the stream and leaves no part", async () => {
  const { answer, ends, stream } = phoneOf(
    headOf("/files", 5 * MB, his),
    5 * MB,
    {
      lostAt: MB,
    }
  );
  await pipe(stream, gateway.port);
  expect(answer()).toBe("");
  expect(ends.toSorted()).toEqual(["reset", "stop"]);
  for (let tries = 0; parts().length > 0 && tries < 100; tries += 1) {
    await Bun.sleep(20);
  }
  expect(parts()).toEqual([]);
});

test("every other route still refuses its own limit, with a length and chunked", async () => {
  const full = createPromotableGateway(publicPortRoutes(undefined), 0);
  try {
    const url = `http://127.0.0.1:${full.port}/auth/oauth2/register`;
    const big = "x".repeat(300 * 1024);
    const sized = await fetch(url, { body: big, method: "POST" });
    const chunked = await fetch(url, {
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(big));
          controller.close();
        },
      }),
      method: "POST",
    });
    const small = await fetch(url, { body: "{}", method: "POST" });
    expect([sized.status, chunked.status]).toEqual([413, 413]);
    expect(small.status).not.toBe(413);
  } finally {
    full.stop();
  }
});
