import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import { z } from "zod";

import { pipeOf } from "./browser-pipe";

const TickParams = z.object({ n: z.number() });

function fakeProc() {
  const out = new PassThrough();
  const inp = new PassThrough();
  const emitter = new EventEmitter();
  const proc: Parameters<typeof pipeOf>[0] = {
    on: (event, listener) => emitter.on(event, listener),
    stdio: [null, null, null, out, inp],
  };
  return { inp, out, proc };
}

test("pipeOf handles thousands of NUL-delimited frames in one chunk without stack overflow and reassembles split frames", () => {
  const { inp, proc } = fakeProc();
  const pipe = pipeOf(proc, () => false);
  const seen: number[] = [];
  pipe.listen("Test.tick", (params) => {
    seen.push(TickParams.parse(params).n);
  });

  const count = 5000;
  const payload = Array.from({ length: count }, (_, n) =>
    JSON.stringify({ method: "Test.tick", params: { n } })
  ).join("\0");
  // Include a split trailing frame across chunks after a large frame.
  const tail = JSON.stringify({ method: "Test.tick", params: { n: count } });
  const splitAt = Math.floor(tail.length / 2);
  inp.write(Buffer.from(`${payload}\0${tail.slice(0, splitAt)}`, "utf8"));
  expect(seen).toHaveLength(count);
  expect(seen[0]).toBe(0);
  expect(seen[count - 1]).toBe(count - 1);

  inp.write(Buffer.from(`${tail.slice(splitAt)}\0`, "utf8"));
  expect(seen).toHaveLength(count + 1);
  expect(seen[count]).toBe(count);
});
