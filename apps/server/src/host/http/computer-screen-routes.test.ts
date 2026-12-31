import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { Hono } from "hono";
import { z } from "zod";

import type { ComputerScreenDeps } from "../connector/computer-screen";
import { createComputerScreen } from "../connector/computer-screen";
import type { PipeStream } from "../connector/mac-link";
import { pipe } from "../connector/mac-link";
import {
  CLIPBOARD_MAX_BYTES,
  clipboardPreviewOf,
  parseClipboardReadOutput,
} from "../platform/screen-windows";
import type { Admitted } from "./auth";
import { computerScreenRoutes } from "./computer-screen-routes";
import { createPromotableGateway } from "./minimal-gateway";

// His computer on his phone, over the real `pipe` and a real listener, with a made-up `life-screen`: it writes what it
// is told to a file, shows two pictures, and leaves as its first line says.

const secondsIn = (path: string, limit: RegExp) => {
  const found = limit.exec(
    readFileSync(join(import.meta.dir, "../../../../..", path), "utf8")
  )?.[1];
  if (found === undefined) {
    throw new Error(`${path} no longer says its limit as ${limit}`);
  }
  return Number(found);
};
/** How long the real helpers wait for a word before they end a view themselves: the shorter of the two. */
const HELPER_SILENCE_MS =
  1000 *
  Math.min(
    secondsIn(
      "apps/windows-screen/src/view.rs",
      /LONGEST_SILENCE: f64 = ([\d.]+)/u
    ),
    secondsIn(
      "apps/mac/Sources/LifeScreen/ScreenView.swift",
      /longestSilence = ([\d.]+)/u
    )
  );

const HELPER = `
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
const [log, verb] = process.argv.slice(2);
const say = (line) => appendFileSync(log, line + "\\n");
const writeAtomic = (path, value) => { writeFileSync(path + ".tmp", value); renameSync(path + ".tmp", path); };
const frame = (kind, content) => {
  const head = Buffer.alloc(5);
  head.writeUInt32BE(content.length + 1);
  head[4] = kind;
  process.stdout.write(Buffer.concat([head, content]));
};
const picture = (seq, bytes = 8) => {
  const content = Buffer.alloc(4 + bytes);
  content.writeUInt32BE(seq);
  frame(seq === 1 ? 3 : 4, content);
};
process.stdout.on("error", () => undefined);
if (verb === "release") { say("release"); process.exit(0); }
if (verb === "still") { say("still"); frame(7, Buffer.from("a small picture")); process.exit(0); }
if (verb === "clipboard-read") {
  if (existsSync(log + ".clip.hang")) { setInterval(() => undefined, 1000); }
  else {
    const raw = existsSync(log + ".clip") ? readFileSync(log + ".clip", "utf8") : '{"kind":"empty"}';
    process.stdout.write(raw);
    process.exit(0);
  }
}
if (verb === "clipboard-write") {
  const chunks = [];
  for await (const c of process.stdin) { chunks.push(c); }
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text || Buffer.byteLength(text, "utf8") > 65536) { process.exit(2); }
  writeFileSync(log + ".clip", JSON.stringify({ kind: "text", text }));
  process.exit(0);
}
const clock = () => (existsSync(log + ".now") ? Number(readFileSync(log + ".now", "utf8")) : 0);
let heard = clock();
say("start");
const silence = setInterval(() => {
  const now = clock();
  if (now - heard > ${HELPER_SILENCE_MS}) {
    frame(5, Buffer.from('{"why":"closed"}'));
    clearInterval(silence);
  }
  writeAtomic(log + ".seen", String(now));
}, 5);
silence.unref();
while (existsSync(log + ".late")) { await Bun.sleep(5); }
picture(1);
let rest = "";
for await (const chunk of process.stdin) {
  rest += chunk;
  const lines = rest.split("\\n");
  rest = lines.pop();
  for (const line of lines) {
    heard = clock();
    say(line);
    const { display } = JSON.parse(line);
    if (display === 66) { frame(5, Buffer.from('{"why":"stopped"}')); }
    if (display === 77) { process.exit(3); }
    if (display === 88) { process.stdout.write(Buffer.from([0xff, 0xff, 0xff, 0xff, 1])); }
    if (display === 99) { for (let i = 2; i < 12; i += 1) { picture(i, 1_000_000); } }
  }
}
say("let go");
`;

const PHONE = { clientId: "phone", extra: { phone: true } };

type Extra = Record<string, unknown>;

const Who = z.object({
  clientId: z.string(),
  expiresAt: z.number().optional(),
  extra: z.record(z.string(), z.unknown()).optional(),
});
const End = z.object({ why: z.string() });

/** The end of `got`'s head, then its whole frames. */
const framesIn = (got: Buffer) => {
  const [head = ""] = got.toString("latin1").split("\r\n\r\n", 1);
  const found: { content: Buffer; kind: number }[] = [];
  let from = head.length + 4;
  while (got.length >= from + 5) {
    const size = got.readUInt32BE(from);
    found.push({
      content: got.subarray(from + 5, from + 4 + size),
      kind: got[from + 4] ?? 0,
    });
    from += 4 + size;
  }
  return found;
};

/** The routes behind a made-up admission on a real listener, and a phone reaching them through the real `pipe`. */
function rig(change: Partial<ComputerScreenDeps> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "life-screen-"));
  const log = join(dir, "log");
  const helper = join(dir, "life-screen.mjs");
  writeFileSync(log, "");
  writeFileSync(helper, HELPER);
  const at = { now: 0 };
  let check = () => undefined as void;
  const recorded: string[] = [];
  let clipRaw = '{"kind":"empty"}';
  let clipHang = false;
  let clipReads = 0;
  let clipWrites = 0;
  /** Whether the phone reaches the computer with nothing in between, as the link says it now. */
  const link = { isDirect: false };
  const screen = createComputerScreen({
    command: () => [process.execPath, helper, log],
    every: (_, run) => {
      check = run;
      return () => {
        check = () => undefined;
      };
    },
    isLocked: () => Promise.resolve(false),
    isOn: () => true,
    isPaired: () => true,
    now: () => at.now,
    readClipboard: async (_command, timeoutMs) => {
      clipReads += 1;
      if (clipHang) {
        await Bun.sleep(timeoutMs);
        return "failed";
      }
      return parseClipboardReadOutput({ code: 0, stdout: clipRaw });
    },
    record: (what: string) => {
      recorded.push(what);
    },
    streamLockPath: join(dir, "screen-stream.lock"),
    writeClipboard: async (_command, text, timeoutMs) => {
      clipWrites += 1;
      if (clipHang) {
        await Bun.sleep(timeoutMs);
        return "failed";
      }
      if (text.length === 0) {
        return "empty";
      }
      if (Buffer.byteLength(text, "utf8") > CLIPBOARD_MAX_BYTES) {
        return "too-large";
      }
      clipRaw = JSON.stringify({
        kind: "text",
        preview: clipboardPreviewOf(text),
        text,
      });
      return "ok";
    },
    ...change,
  });
  const routes = new Hono<Admitted>()
    .use((c, next) => {
      const who = Who.parse(JSON.parse(c.req.header("x-who") ?? ""));
      c.set("auth", { scopes: [], token: "t", ...who });
      return next();
    })
    .route("/", computerScreenRoutes(screen));
  const gateway = createPromotableGateway(new Hono().route("/", routes), 0);
  const port = gateway.port ?? 0;
  open.push(gateway);

  /** One exchange over the Mac link: its status, headers and frames as they come, and how its stream ended. */
  const exchange = (
    method: string,
    path: string,
    who: Extra = PHONE,
    body?: unknown
  ) => {
    const payload = body === undefined ? "" : JSON.stringify(body);
    const request = Buffer.from(
      `${method} ${path} HTTP/1.0\r\nHost: life\r\nConnection: close\r\nX-Who: ${JSON.stringify(who)}\r\nContent-Length: ${Buffer.byteLength(payload)}\r\n\r\n${payload}`
    );
    const answer = new PassThrough({ highWaterMark: 64 * 1024 * 1024 });
    let isSent = false;
    let isLost = false;
    const ends: string[] = [];
    const stream: PipeStream = {
      recv: {
        read: () => {
          const piece = isSent ? [] : [...request];
          isSent = true;
          return Promise.resolve(piece);
        },
        stop: () => Promise.resolve(),
      },
      send: {
        finish: () => {
          ends.push("finish");
          answer.end();
          return Promise.resolve();
        },
        reset: () => {
          ends.push("reset");
          answer.end();
          return Promise.resolve();
        },
        writeAll: (bytes) => {
          if (isLost) {
            return Promise.reject(new Error("the phone is gone"));
          }
          answer.write(Buffer.from(bytes));
          return Promise.resolve();
        },
      },
    };
    const done = pipe(stream, port, undefined, () => link.isDirect, false);
    return {
      done,
      ends,
      lose: () => {
        isLost = true;
      },
      reader: answer[Symbol.asyncIterator](),
    };
  };
  /** One still: its status and what it says. */
  const still = async (who: Extra = PHONE) => {
    const sent = exchange("GET", "/computer-screen/still", who);
    let all = "";
    for await (const chunk of { [Symbol.asyncIterator]: () => sent.reader }) {
      all += String(chunk);
    }
    const [head = "", body = ""] = all.split("\r\n\r\n");
    return {
      body,
      head: head.toLowerCase(),
      status: Number(all.split(" ")[1]),
    };
  };
  const post = async (batch: Extra, who: Extra = PHONE) => {
    const sent = exchange("POST", "/computer-screen/input", who, batch);
    let all = "";
    for await (const chunk of { [Symbol.asyncIterator]: () => sent.reader }) {
      all += String(chunk);
    }
    return Number(all.split(" ")[1]);
  };
  const readClip = async (viewId: string, who: Extra = PHONE) => {
    const sent = exchange(
      "GET",
      `/computer-screen/clipboard?view=${encodeURIComponent(viewId)}`,
      who
    );
    let all = "";
    for await (const chunk of { [Symbol.asyncIterator]: () => sent.reader }) {
      all += String(chunk);
    }
    const [, body = ""] = all.split("\r\n\r\n");
    return { body, status: Number(all.split(" ")[1]) };
  };
  const writeClip = async (payload: Extra, who: Extra = PHONE) => {
    const sent = exchange("POST", "/computer-screen/clipboard", who, payload);
    let all = "";
    for await (const chunk of { [Symbol.asyncIterator]: () => sent.reader }) {
      all += String(chunk);
    }
    const [, body = ""] = all.split("\r\n\r\n");
    return { body, status: Number(all.split(" ")[1]) };
  };
  /** A view opened, once its first picture came. */
  const view = async (who: Extra = PHONE) => {
    const opened = exchange("GET", "/computer-screen", who);
    const got: Buffer[] = [];
    const more = async () => {
      const next: IteratorResult<unknown> = await opened.reader.next();
      if (next.value instanceof Buffer) {
        got.push(next.value);
      }
      return next.done !== true;
    };
    const frames = () => framesIn(Buffer.concat(got));
    while (frames().length === 0 && (await more())) {
      // The first frame is on its way.
    }
    const id =
      /x-life-view: (\S+)/iu.exec(Buffer.concat(got).toString("latin1"))?.[1] ??
      "";
    return {
      ...opened,
      fillsCard: /x-life-fills-card: 1/iu.test(
        Buffer.concat(got).toString("latin1")
      ),
      id,
      /** The view's last word, once its stream ended. */
      why: async () => {
        while (await more()) {
          // Read to its end.
        }
        const last = frames().at(-1);
        return last?.kind === 5
          ? End.parse(JSON.parse(last.content.toString())).why
          : undefined;
      },
    };
  };
  return {
    at,
    exchange,
    helper: () => readFileSync(log, "utf8").trim().split("\n"),
    /** The clock moves on, and the helper acts on it before the host does. */
    isNow: async (now: number) => {
      at.now = now;
      writeFileSync(`${log}.now.tmp`, String(now));
      renameSync(`${log}.now.tmp`, `${log}.now`);
      while (
        !existsSync(`${log}.seen`) ||
        readFileSync(`${log}.seen`, "utf8") !== String(now)
      ) {
        await Bun.sleep(5);
      }
      // What it said then is on its way to the host.
      await Bun.sleep(20);
      check();
    },
    /** Its helper holds its first picture back, until `false`. */
    link,
    isLate: (is: boolean) =>
      is ? writeFileSync(`${log}.late`, "") : rmSync(`${log}.late`),
    clipCalls: () => ({ reads: clipReads, writes: clipWrites }),
    port,
    post,
    readClip,
    recorded,
    screen,
    setClip: (raw: string) => {
      clipRaw = raw;
    },
    setClipHang: (hang: boolean) => {
      clipHang = hang;
    },
    still,
    tick: () => check(),
    view,
    writeClip,
  };
}

const open: { stop: () => void }[] = [];
afterEach(() => {
  for (const gateway of open.splice(0)) {
    gateway.stop();
  }
});

/** Waits for the helper of the view that just ended: a new view starts only once it is gone. */
const helperGone = async (r: ReturnType<typeof rig>) => {
  const next = r.screen.open({ clientId: "after" });
  next.close("closed");
  await next.gone;
};

test("computer-screen-callers: an agent, another paired app, and his phone's own token off the Mac link reach no route", async () => {
  const r = rig();
  const callers = [
    { clientId: "agent", extra: { agent: "coder" } },
    { clientId: "agent", extra: { agent: "coder", phone: true } },
    { clientId: "app", extra: {} },
    { clientId: "app" },
  ];
  for (const who of callers) {
    for (const [method, path] of [
      ["GET", "/computer-screen"],
      ["GET", "/computer-screen/still"],
      ["GET", "/computer-screen/clipboard?view=v1"],
      ["POST", "/computer-screen/card"],
      ["POST", "/computer-screen/input"],
      ["POST", "/computer-screen/clipboard"],
    ] as const) {
      const sent = r.exchange(method, path, who, {});
      const first: IteratorResult<unknown> = await sent.reader.next();
      expect(String(first.value)).toStartWith("HTTP/1.1 403");
    }
  }
  // The tunnel, or anyone on this computer, holding his phone's own token.
  const headers = { "x-who": JSON.stringify(PHONE) };
  const url = `http://127.0.0.1:${r.port}/computer-screen`;
  expect((await fetch(url, { headers })).status).toBe(403);
  expect((await fetch(`${url}/still`, { headers })).status).toBe(403);
  expect((await fetch(`${url}/clipboard?view=v1`, { headers })).status).toBe(
    403
  );
  expect(
    (await fetch(`${url}/input`, { body: "{}", headers, method: "POST" }))
      .status
  ).toBe(403);
  expect(
    (await fetch(`${url}/card`, { body: "{}", headers, method: "POST" })).status
  ).toBe(403);
  expect(
    (await fetch(`${url}/clipboard`, { body: "{}", headers, method: "POST" }))
      .status
  ).toBe(403);
  expect(r.helper()).toEqual([""]);
});

test("computer-screen-batches: numbered batches act once and in order, for the open view alone", async () => {
  const r = rig();
  const view = await r.view();
  const click = {
    button: "left",
    clicks: 1,
    isDown: true,
    kind: "button",
    x: 0.5,
    y: 0.25,
  };
  expect(await r.post({ batch: 2, inputs: [click], view: view.id })).toBe(409);
  const first = {
    ack: 1,
    batch: 1,
    display: 1,
    inputs: [click],
    view: view.id,
  };
  // The same batch twice at once, as a phone retrying a lost answer sends it.
  expect(await Promise.all([r.post(first), r.post(first)])).toEqual([200, 200]);
  expect(
    await r.post({
      batch: 2,
      inputs: [{ key: "c", kind: "key", modifiers: ["command"] }],
      view: view.id,
    })
  ).toBe(200);
  expect(await r.post(first)).toBe(200);

  for (const refused of [
    { batch: 3, view: "another-view" },
    { batch: 3, inputs: [{ kind: "shell", text: "x" }], view: view.id },
    { batch: 3, inputs: [{ kind: "move", x: 2, y: 0 }], view: view.id },
    { batch: 3, extra: 1, view: view.id },
    { batch: 0, view: view.id },
  ]) {
    expect([400, 409]).toContain(await r.post(refused));
  }
  // Another phone of his does not drive this one's view.
  expect(
    await r.post({ batch: 3, view: view.id }, { ...PHONE, clientId: "other" })
  ).toBe(409);

  expect(await r.post({ batch: 9, end: true, view: view.id })).toBe(200);
  expect(await view.why()).toBe("closed");
  expect(view.ends).toEqual(["finish"]);
  expect(await r.post({ batch: 3, view: view.id })).toBe(409);
  await helperGone(r);
  expect(
    r.helper().map((l): unknown => (l.startsWith("{") ? JSON.parse(l) : l))
  ).toEqual([
    "start",
    { ack: 1, display: 1, inputs: [click] },
    { inputs: [{ key: "c", kind: "key", modifiers: ["command"] }] },
    "let go",
  ]);
  expect(r.recorded).toEqual([
    "saw and controlled the computer from his phone for under a minute (closed)",
  ]);
});

test("computer-screen-path: the helper is told when the phone's link turns direct or back to the relay, once each", async () => {
  const r = rig();
  const view = await r.view();
  r.tick();
  for (const isDirect of [true, true, false]) {
    r.link.isDirect = isDirect;
    r.tick();
  }
  // His phone's next batch says it too, with no second passing.
  r.link.isDirect = true;
  expect(await r.post({ ack: 1, batch: 1, view: view.id })).toBe(200);
  expect(await r.post({ batch: 2, end: true, view: view.id })).toBe(200);
  await helperGone(r);
  expect(r.helper()).toEqual([
    "start",
    '{"isDirect":true}',
    '{"isDirect":false}',
    '{"isDirect":true}',
    '{"ack":1}',
    "let go",
  ]);
});

describe("computer-screen-ends: every way a view ends ends its helper, and the phone hears why", () => {
  const cases: {
    act: (
      r: ReturnType<typeof rig>,
      view: Awaited<ReturnType<ReturnType<typeof rig>["view"]>>
    ) => unknown;
    change?: Partial<ComputerScreenDeps>;
    name: string;
    who?: Extra;
    why: string | undefined;
  }[] = [
    {
      act: (r) => {
        r.at.now = 9000;
        r.tick();
        r.at.now = 10_001;
        r.tick();
      },
      name: "no word from the phone for ten seconds",
      why: "closed",
    },
    {
      act: (r) => r.tick(),
      name: "the token's end",
      who: { ...PHONE, expiresAt: 1 },
      why: "expired",
    },
    {
      act: (r) => r.tick(),
      change: { isPaired: () => false },
      name: "a revoked phone",
      why: "revoked",
    },
    {
      act: (r) => r.tick(),
      change: {
        isPaired: () => {
          throw new Error("unreadable");
        },
      },
      name: "sign-in state that can't be read",
      why: "failed",
    },
    {
      act: (r, view) => r.post({ batch: 1, display: 66, view: view.id }),
      name: "Stop on the computer",
      why: "stopped",
    },
    {
      act: (r, view) => r.post({ batch: 1, display: 88, view: view.id }),
      name: "a frame too large",
      why: "failed",
    },
    {
      act: (r, view) => r.post({ batch: 1, display: 99, view: view.id }),
      name: "pictures past what the phone takes",
      why: "failed",
    },
  ];
  for (const { act, change, name, who, why } of cases) {
    test(name, async () => {
      const r = rig(change);
      const view = await r.view(who);
      await act(r, view);
      expect(await view.why()).toBe(why);
      expect(view.ends).toEqual(["finish"]);
      await helperGone(r);
      expect(r.helper().at(-1)).toBe("let go");
      expect(r.recorded).toHaveLength(1);
    });
  }

  test("a second viewer: the first helper is gone before the next starts", async () => {
    const r = rig();
    const first = await r.view();
    const second = await r.view({ ...PHONE, clientId: "other" });
    expect(await first.why()).toBe("another");
    expect(r.helper()).toEqual(["start", "let go", "start"]);
    expect(
      await r.post(
        { batch: 1, end: true, view: second.id },
        {
          ...PHONE,
          clientId: "other",
        }
      )
    ).toBe(200);
    expect(await second.why()).toBe("closed");
    await helperGone(r);
  });

  test("a dropped phone", async () => {
    const r = rig();
    const view = await r.view();
    view.lose();
    // The next picture finds the phone gone.
    await r.post({ batch: 1, display: 99, view: view.id });
    await view.done;
    await helperGone(r);
    expect(r.helper().at(-1)).toBe("let go");
  });

  test("a helper that died: what it held is let go for it", async () => {
    const r = rig();
    const view = await r.view();
    await r.post({ batch: 1, display: 77, view: view.id });
    expect(await view.why()).toBe("failed");
    await helperGone(r);
    expect(r.helper().at(-1)).toBe("release");
  });
});

test("computer-screen-opening: the phone's ten seconds don't start before the helper, and the wait before it has its own end", async () => {
  const lock = Promise.withResolvers<boolean>();
  const asked = Promise.withResolvers<void>();
  const isLocked = () => {
    asked.resolve();
    return lock.promise;
  };
  const r = rig({ isLocked });
  const opening = r.view();
  await asked.promise;
  // The view before it took its longest to leave.
  r.at.now = 11_000;
  r.tick();
  lock.resolve(false);
  const view = await opening;
  r.at.now = 20_900;
  r.tick();
  expect(await r.post({ batch: 1, view: view.id })).toBe(200);
  r.at.now = 30_901;
  r.tick();
  expect(await view.why()).toBe("closed");
  await helperGone(r);

  const stuck = Promise.withResolvers<boolean>();
  const reached = Promise.withResolvers<void>();
  const never = rig({
    isLocked: () => {
      reached.resolve();
      return stuck.promise;
    },
  });
  const waiting = never.view();
  await reached.promise;
  never.at.now = 15_001;
  never.tick();
  expect(await (await waiting).why()).toBe("failed");
  stuck.resolve(false);
  await helperGone(never);
  expect(never.helper()).toEqual([""]);
});

const hasStarted = async (r: ReturnType<typeof rig>) => {
  while (r.helper()[0] !== "start") {
    await Bun.sleep(5);
  }
};

const hasLines = async (r: ReturnType<typeof rig>, count: number) => {
  while (r.helper().length < count) {
    await Bun.sleep(5);
  }
};

test("computer-screen-slow-start: a computer slow to its first picture is waited for, then the phone has its ten seconds", async () => {
  const slow = rig();
  slow.isLate(true);
  const opening = slow.view();
  await hasStarted(slow);
  await slow.isNow(14_900);
  slow.isLate(false);
  const view = await opening;
  // The phone's ten seconds start with that picture, the helper's own limit notwithstanding.
  await slow.isNow(24_800);
  expect(await slow.post({ ack: 1, batch: 1, view: view.id })).toBe(200);
  // Wait for the helper to read the ack and reset its own silence clock before advancing past 30 s.
  await hasLines(slow, 2);
  await slow.isNow(34_801);
  expect(await view.why()).toBe("closed");
  await helperGone(slow);
});

test("computer-screen-no-picture: a computer that gives no picture says it failed, never that he closed it", async () => {
  const none = rig();
  none.isLate(true);
  const waiting = none.view();
  await hasStarted(none);
  // The host looks once a second: at its latest, and after the helper did.
  await none.isNow(16_000);
  expect(await (await waiting).why()).toBe("failed");
  none.isLate(false);
  await helperGone(none);
});

test("computer-screen-no-capture: a locked screen, one that can't be read, and a computer with no helper start nothing", async () => {
  for (const [change, why] of [
    [{ isLocked: () => Promise.resolve(true) }, "locked"],
    [{ isLocked: () => Promise.resolve(null) }, "locked"],
    [{ isLocked: () => Promise.reject(new Error("no ioreg")) }, "failed"],
    [{ command: () => undefined }, "unsupported"],
    [{ command: () => ["/nowhere/life-screen"] }, "failed"],
  ] as const) {
    const r = rig(change);
    const view = await r.view();
    expect(await view.why()).toBe(why);
    expect(r.helper()).toEqual([""]);
    expect(r.recorded).toEqual([]);
  }
});

test("computer-screen-off: turned off, nothing starts; turned off while he looks, the view ends", async () => {
  let isOn = false;
  const r = rig({ isOn: () => isOn });
  expect(await (await r.view()).why()).toBe("off");
  expect(r.helper()).toEqual([""]);
  expect(r.recorded).toEqual([]);

  isOn = true;
  const view = await r.view();
  isOn = false;
  r.tick();
  expect(await view.why()).toBe("off");
  await helperGone(r);
});

test("computer-still-beside-a-view: stills leave an open view alone, are taken one at a time and write no line", async () => {
  const r = rig();
  const view = await r.view();
  const stills = await Promise.all([r.still(), r.still()]);
  for (const { body, head, status } of stills) {
    expect(status).toBe(200);
    expect(body).toContain("a small picture");
    expect(head).toContain("content-type: image/jpeg");
    expect(head).toContain("cache-control: no-store");
  }
  // Asked twice at once, taken once; the view still takes his hands.
  expect(r.helper()).toEqual(["start", "still"]);
  expect(await r.post({ batch: 1, view: view.id })).toBe(200);
  expect(r.recorded).toEqual([]);

  expect(await r.post({ batch: 2, end: true, view: view.id })).toBe(200);
  expect(await view.why()).toBe("closed");
  await helperGone(r);
  expect(r.recorded).toHaveLength(1);
});

test("computer-still-refused: off, locked, a lock that can't be read and no helper take no picture, and say why", async () => {
  for (const [change, why] of [
    [{ isOn: () => false }, "off"],
    [{ isLocked: () => Promise.resolve(true) }, "locked"],
    [{ isLocked: () => Promise.resolve(null) }, "locked"],
    [{ isLocked: () => Promise.reject(new Error("no ioreg")) }, "failed"],
    [{ command: () => undefined }, "unsupported"],
    [{ command: () => ["/nowhere/life-screen"] }, "failed"],
  ] as const) {
    const r = rig(change);
    const { body, status } = await r.still();
    expect(status).toBe(409);
    expect(body).toContain(why);
    expect(r.helper()).toEqual([""]);
    expect(r.recorded).toEqual([]);
  }

  // Turned off while it was being taken: the picture goes nowhere.
  const asked = [true, false];
  const r = rig({ isOn: () => asked.shift() ?? false });
  expect(await r.still()).toMatchObject({ status: 409 });
  expect(r.helper()).toEqual(["still"]);
});

test("computer-still-lapsed: a phone revoked, or whose token ran out, while the picture is taken gets nothing of it", async () => {
  let isPaired = true;
  const revoked = rig({
    // Revoked once the taking began.
    isLocked: () => {
      isPaired = false;
      return Promise.resolve(false);
    },
    isPaired: () => isPaired,
  });
  const unreadable = rig({
    isPaired: () => {
      throw new Error("unreadable");
    },
  });
  for (const [r, who, why] of [
    [revoked, PHONE, "revoked"],
    [rig(), { ...PHONE, expiresAt: 1 }, "expired"],
    [unreadable, PHONE, "failed"],
  ] as const) {
    const { body, status } = await r.still(who);
    expect(status).toBe(409);
    expect(body).toContain(why);
    expect(body).not.toContain("picture");
    expect(r.helper()).toEqual(["still"]);
  }
});

test("computer-still-hung: a helper that never answers is killed at its limit, and the next still is taken", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-still-"));
  const helper = join(dir, "life-screen.mjs");
  writeFileSync(helper, HELPER);
  let command = [process.execPath, "-e", "setInterval(() => undefined, 1000)"];
  // Long enough for the real one to start on a busy computer.
  const r = rig({ command: () => command, stillMs: 3000 });
  const hung = await r.still();
  expect(hung.status).toBe(409);
  expect(hung.body).toContain("failed");

  command = [process.execPath, helper, join(dir, "log")];
  expect((await r.still()).status).toBe(200);
}, 20_000);

test("card: only the open view of an unlocked computer, whole valid parts, and never a word of it back", async () => {
  const typed: unknown[] = [];
  let isLocked = false;
  let isHis = false;
  let isBroken = false;
  let mayStillType = (): boolean => false;
  const typing = Promise.withResolvers<null>();
  const letGo = Promise.withResolvers<null>();
  const r = rig({
    fillCard: async (parts, isTapped, mayGoOn) => {
      mayStillType = mayGoOn;
      if (parts[0]?.part === "holder") {
        typing.resolve(null);
        await letGo.promise;
      }
      if (isBroken) {
        throw new Error("the page went away");
      }
      typed.push({ isTapped, parts });
      return parts.map((p) => p.part);
    },
    isBrowserHis: () => isHis,
    isLocked: () => Promise.resolve(isLocked),
  });
  const said = async (sent: ReturnType<typeof r.exchange>) => {
    let all = "";
    for await (const chunk of { [Symbol.asyncIterator]: () => sent.reader }) {
      all += String(chunk);
    }
    expect(all).not.toContain("4242");
    return [Number(all.split(" ")[1]), all.split("\r\n\r\n")[1]];
  };
  const fill = async (payload: Extra) =>
    await said(r.exchange("POST", "/computer-screen/card", PHONE, payload));
  const number = { part: "number", value: "4242424242424242" };
  const expiry = { part: "expiry", value: "08/29" };
  expect(await fill({ parts: [number], view: "none" })).toEqual([
    409,
    "no-view",
  ]);
  const before = await r.view();
  expect(before.fillsCard).toBe(false);
  isHis = true;
  const view = await r.view();
  expect(view.fillsCard).toBe(true);
  expect(await before.why()).toBe("another");
  const { id } = view;
  for (const parts of [
    [],
    [{ part: "number", value: "4242 4242" }],
    [{ part: "expiry", value: "13/29" }],
    [{ part: "code", value: "12345" }],
    [{ part: "holder", value: " \n" }],
    [{ part: "pin", value: "1234" }],
    [number, number],
  ]) {
    expect(await fill({ parts, view: id })).toEqual([400, "not a card"]);
  }
  expect(
    await fill({ isTapped: true, parts: [number, expiry], view: id })
  ).toEqual([400, "not a card"]);
  expect(typed).toEqual([]);
  expect(await fill({ parts: [number, expiry], view: id })).toEqual([
    200,
    '{"filled":["number","expiry"]}',
  ]);
  expect(await fill({ isTapped: true, parts: [expiry], view: id })).toEqual([
    200,
    '{"filled":["expiry"]}',
  ]);
  expect(typed).toEqual([
    { isTapped: false, parts: [number, expiry] },
    { isTapped: true, parts: [expiry] },
  ]);
  isBroken = true;
  expect(await fill({ parts: [number], view: id })).toEqual([409, "failed"]);
  isLocked = true;
  expect(await fill({ parts: [number], view: id })).toEqual([409, "locked"]);
  expect(typed).toHaveLength(2);
  // One at a time, and nothing more is typed once he closes the screen.
  [isBroken, isLocked] = [false, false];
  const slow = fill({ parts: [{ part: "holder", value: "Ines" }], view: id });
  await typing.promise;
  expect(await fill({ parts: [number], view: id })).toEqual([409, "failed"]);
  expect(mayStillType()).toBe(true);
  expect(await r.post({ batch: 1, end: true, view: id })).toBe(200);
  expect(await view.why()).toBe("closed");
  expect(mayStillType()).toBe(false);
  letGo.resolve(null);
  expect(await slow).toEqual([200, '{"filled":["holder"]}']);
  await helperGone(r);
});

test("computer-clipboard: reads and writes UTF-8 text within 64 KB for the active view, and rejects empty, oversized, and wrong-view calls", async () => {
  const r = rig();
  // No active view yet: refused cleanly.
  expect((await r.readClip("missing")).status).toBe(409);
  expect((await r.writeClip({ text: "hi", view: "missing" })).status).toBe(409);

  const view = await r.view();
  // Empty computer clipboard.
  const empty = await r.readClip(view.id);
  expect(empty.status).toBe(200);
  expect(JSON.parse(empty.body)).toEqual({ kind: "empty" });

  // Non-text (image) clipboard.
  r.setClip(JSON.stringify({ kind: "image" }));
  expect(JSON.parse((await r.readClip(view.id)).body)).toEqual({
    kind: "image",
  });

  // Write valid UTF-8 text and read it back.
  expect(
    (await r.writeClip({ text: "hello\nworld €", view: view.id })).status
  ).toBe(200);
  const got = await r.readClip(view.id);
  expect(got.status).toBe(200);
  expect(JSON.parse(got.body)).toEqual({
    kind: "text",
    preview: "hello world €",
    text: "hello\nworld €",
  });

  // Reject empty text and oversized (> 64 KB UTF-8) payloads cleanly.
  expect((await r.writeClip({ text: "", view: view.id })).status).toBe(400);
  expect(
    (await r.writeClip({ text: "a".repeat(65_537), view: view.id })).status
  ).toBe(413);
  expect(
    (await r.writeClip({ text: "€".repeat(22_000), view: view.id })).status
  ).toBe(413);

  // Another phone or wrong view id is refused.
  expect(
    (await r.readClip(view.id, { ...PHONE, clientId: "other" })).status
  ).toBe(409);
  expect((await r.readClip("wrong-view")).status).toBe(409);

  // A hung clipboard helper times out cleanly without killing or stalling the live video stream.
  const hungRig = rig({ clipboardMs: 200 });
  const liveView = await hungRig.view();
  hungRig.setClipHang(true);
  const timedOut = await hungRig.readClip(liveView.id);
  expect(timedOut.status).toBe(409);
  expect(timedOut.body).toContain("failed");
  // The live view still accepts input batches!
  expect(await hungRig.post({ batch: 1, view: liveView.id })).toBe(200);
  expect(await hungRig.post({ batch: 2, end: true, view: liveView.id })).toBe(
    200
  );
  expect(await liveView.why()).toBe("closed");
  await helperGone(hungRig);

  expect(await r.post({ batch: 1, end: true, view: view.id })).toBe(200);
  expect(await view.why()).toBe("closed");
  await helperGone(r);
});

test("computer-clipboard-guards: GET and POST reject locked, disabled, revoked, expired, and superseded views (including mid-lock-probe)", async () => {
  // 1. Locked (true or null) rejects both GET and POST without touching the host clipboard.
  for (const lockValue of [true, null] as const) {
    let locked: boolean | null = false;
    const r = rig({ isLocked: () => Promise.resolve(locked) });
    const view = await r.view();
    locked = lockValue;
    expect(await r.readClip(view.id)).toEqual({ body: "locked", status: 409 });
    expect(await r.writeClip({ text: "hi", view: view.id })).toEqual({
      body: "locked",
      status: 409,
    });
    expect(r.clipCalls()).toEqual({ reads: 0, writes: 0 });
    expect(await r.post({ batch: 1, end: true, view: view.id })).toBe(200);
    await helperGone(r);
  }

  // 2. Disabled sharing (host.screenOnPhone off) rejects both GET and POST.
  {
    let isOn = true;
    const r = rig({ isOn: () => isOn });
    const view = await r.view();
    isOn = false;
    expect(await r.readClip(view.id)).toEqual({ body: "off", status: 409 });
    expect(await r.writeClip({ text: "hi", view: view.id })).toEqual({
      body: "off",
      status: 409,
    });
    expect(r.clipCalls()).toEqual({ reads: 0, writes: 0 });
    expect(await r.post({ batch: 1, end: true, view: view.id })).toBe(200);
    await helperGone(r);
  }

  // 3. Revoked client rejects both GET and POST.
  {
    let isPaired = true;
    const r = rig({ isPaired: () => isPaired });
    const view = await r.view();
    isPaired = false;
    expect(await r.readClip(view.id)).toEqual({ body: "revoked", status: 409 });
    expect(await r.writeClip({ text: "hi", view: view.id })).toEqual({
      body: "revoked",
      status: 409,
    });
    expect(r.clipCalls()).toEqual({ reads: 0, writes: 0 });
    expect(await r.post({ batch: 1, end: true, view: view.id })).toBe(200);
    await helperGone(r);
  }

  // 4. Expired token rejects both GET and POST.
  {
    const r = rig();
    const view = await r.view();
    const expiredPhone = { ...PHONE, expiresAt: 1 };
    expect(await r.readClip(view.id, expiredPhone)).toEqual({
      body: "expired",
      status: 409,
    });
    expect(
      await r.writeClip({ text: "hi", view: view.id }, expiredPhone)
    ).toEqual({
      body: "expired",
      status: 409,
    });
    expect(r.clipCalls()).toEqual({ reads: 0, writes: 0 });
    expect(await r.post({ batch: 1, end: true, view: view.id })).toBe(200);
    await helperGone(r);
  }

  // 5. Revalidation AFTER awaiting the lock probe: a view superseded, disabled, or revoked while
  //    isLocked() is pending is rejected BEFORE dispatching read/write to the host clipboard.
  {
    let gate: ReturnType<typeof Promise.withResolvers<boolean>> | undefined;
    const r = rig({
      isLocked: () => (gate ? gate.promise : Promise.resolve(false)),
    });
    const first = await r.view();
    gate = Promise.withResolvers<boolean>();
    const pendingWrite = r.writeClip({ text: "late", view: first.id });
    const pendingRead = r.readClip(first.id);
    // Wait a tick so both calls are suspended on isLocked().
    await Bun.sleep(10);
    // A second viewer supersedes the first view while isLocked() is still pending.
    const nextGate = gate;
    gate = undefined;
    const second = await r.view({ ...PHONE, clientId: "other" });
    nextGate.resolve(false);
    expect(await pendingWrite).toEqual({ body: "no-view", status: 409 });
    expect(await pendingRead).toEqual({ body: "no-view", status: 409 });
    expect(r.clipCalls()).toEqual({ reads: 0, writes: 0 });
    expect(
      await r.post(
        { batch: 1, end: true, view: second.id },
        { ...PHONE, clientId: "other" }
      )
    ).toBe(200);
    await helperGone(r);
  }
});

test("computer-phone-screen: validates bounds, forwards on Mac, and refuses cleanly on Windows without breaking the live stream", async () => {
  // Mac host: valid portrait spec is forwarded to life-screen; out-of-range specs are rejected (400).
  const mac = rig({ supportsPhoneScreen: true });
  const macView = await mac.view();
  expect(
    await mac.post({
      batch: 1,
      phoneScreen: { height: 852, width: 392 },
      view: macView.id,
    })
  ).toBe(200);
  // Out-of-bounds dimensions rejected cleanly with 400.
  for (const bad of [
    { height: 852, width: 100 },
    { height: 852, width: 900 },
    { height: 400, width: 392 },
    { height: 2000, width: 392 },
  ]) {
    expect(
      await mac.post({ batch: 2, phoneScreen: bad, view: macView.id })
    ).toBe(400);
  }
  // Switching back to a physical display and closing works normally.
  expect(await mac.post({ batch: 2, showDisplay: 1, view: macView.id })).toBe(
    200
  );
  expect(await mac.post({ batch: 3, end: true, view: macView.id })).toBe(200);
  expect(await macView.why()).toBe("closed");
  await helperGone(mac);
  expect(
    mac.helper().map((l): unknown => (l.startsWith("{") ? JSON.parse(l) : l))
  ).toContainEqual({ phoneScreen: { height: 852, width: 392 } });

  // Windows host (supportsPhoneScreen: false): refuses cleanly (409) without advancing batch or breaking stream.
  const win = rig({ supportsPhoneScreen: false });
  const winView = await win.view();
  expect(
    await win.post({
      batch: 1,
      phoneScreen: { height: 852, width: 392 },
      view: winView.id,
    })
  ).toBe(409);
  // Live stream stays alive and batch 1 is still accepted for ordinary input.
  expect(await win.post({ batch: 1, ack: 1, view: winView.id })).toBe(200);
  expect(await win.post({ batch: 2, end: true, view: winView.id })).toBe(200);
  expect(await winView.why()).toBe("closed");
  await helperGone(win);
});
