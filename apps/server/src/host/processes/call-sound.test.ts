import { expect, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sha256Hex } from "../../core/hash";
import { settings, setSettings } from "../../core/settings";
import { callSound, readCallFrames, wantsCallSound } from "./call-sound";
import type { CallBatch } from "./call-sound-spool";
import { openCallSpool } from "./call-sound-spool";
import { supervisedOf } from "./supervised";

const tmp = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const T = Date.parse("2026-12-20T03:00:00.140Z");
const page = (n: number) => new Uint8Array([0, 3, 72, n, n]);
const files = (dir: string) =>
  readdirSync(dir).filter((f) => f !== "sent.json");
/** A voice server that keeps pages as the real one does: by source and index, the same bytes once, others refused. */
const voice = () => {
  const held = new Map<string, string>();
  return {
    held,
    upload: ({ pages, source }: CallBatch) => {
      const rows = pages.map(
        (p) =>
          [
            `${source}#${p.index}`,
            `${p.startMs} ${sha256Hex(p.bytes)}`,
          ] as const
      );
      if (rows.some(([key, row]) => (held.get(key) ?? row) !== row)) {
        return Promise.reject(
          Object.assign(new Error("page_conflict"), { status: 409 })
        );
      }
      for (const [key, row] of rows) {
        held.set(key, row);
      }
      return Promise.resolve();
    },
  };
};

const frame = (kind: number, content: Uint8Array) => {
  const head = Buffer.alloc(5);
  head.writeUInt32BE(content.length + 1);
  head[4] = kind;
  return Buffer.concat([head, content]);
};
const pageFrame = (n: number) => {
  const at = Buffer.alloc(8);
  at.writeBigUInt64BE(BigInt(T + n * 1000));
  return frame(1, Buffer.concat([at, page(n)]));
};

/** A made-up helper: writes `frames` once its input opens, and leaves when its input ends. */
const helperOf = (frames: Buffer[], dir: string) => {
  const file = join(dir, "helper.js");
  writeFileSync(
    file,
    `const out = Buffer.from("${Buffer.concat(frames).toString("base64")}", "base64");
     process.stdout.write(out.subarray(0, 7));
     setTimeout(() => process.stdout.write(out.subarray(7)), 20);
     process.stdin.resume(); process.stdin.on("end", () => process.exit(0));`
  );
  return () => [process.execPath, file];
};
const until = async (ready: () => boolean) => {
  for (let i = 0; i < 500 && !ready(); i += 1) {
    await Bun.sleep(20);
  }
  expect(ready()).toBe(true);
};

test("off, nothing starts: no helper, no process kept, whatever the setting's file lacks", async () => {
  expect(settings().voice?.listensToCalls).toBeUndefined();
  const dir = tmp("life-call-sound-");
  expect(wantsCallSound(dir)).toBe(false);
  expect(
    supervisedOf({
      agentService: false,
      canRunVoiceServer: false,
      windows: false,
    })
  ).not.toContainEqual(["call-sound"]);
  let asked = 0;
  const sound = callSound({
    command: () => {
      asked += 1;
      return undefined;
    },
    dir,
  });
  await sound.tick();
  expect(asked).toBe(0);
  const { voice: before } = settings();
  setSettings({ voice: { ...before, listensToCalls: true } });
  try {
    expect(wantsCallSound(dir)).toBe(true);
  } finally {
    setSettings({ voice: before ?? null });
  }
});

test("a call's pages reach the voice server once, through an outage, a lost answer and a crash", async () => {
  const dir = tmp("life-call-sound-");
  const server = voice();
  let mode: "away" | "lost-answer" | "up" = "away";
  let on = true;
  const at = {
    command: helperOf(
      [
        frame(2, Buffer.from("listening")),
        pageFrame(0),
        pageFrame(1),
        pageFrame(2),
      ],
      dir
    ),
    dir: join(dir, "spool"),
    isOn: () => on,
    upload: async (batch: CallBatch) => {
      if (mode === "away") {
        throw new Error("voice server away");
      }
      await server.upload(batch);
      if (mode === "lost-answer") {
        throw new Error("the answer was lost");
      }
    },
  };
  const first = callSound(at);
  await first.tick();
  await until(() => files(at.dir).length === 3);
  expect((await first.tick())?.ok).toBe(false);
  // He turns it off during the outage: the helper leaves, what it heard still has to go.
  on = false;
  await first.tick();
  await first.stop();
  expect(files(at.dir)).toHaveLength(3);
  mode = "lost-answer";
  expect((await first.tick())?.ok).toBe(false);
  expect(files(at.dir)).toHaveLength(3);

  // A crash: a new process, the same folder.
  mode = "up";
  const second = callSound(at);
  expect((await second.tick())?.ok).toBe(true);
  expect(files(at.dir)).toEqual([]);
  expect([...server.held.values()]).toEqual(
    [0, 1, 2].map((n) => `${T + n * 1000} ${sha256Hex(page(n))}`)
  );
  // The index goes on where it was, though nothing waits.
  openCallSpool(at.dir).add(T + 60_000, page(9));
  await callSound(at).tick();
  expect([...server.held.keys()].map((k) => Number(k.split("#")[1]))).toEqual([
    0, 1, 2, 3,
  ]);
  expect(
    new Set([...server.held.keys()].map((k) => k.split("#")[0])).size
  ).toBe(1);
});

test("a full spool keeps what it has and leaves no hole; a folder gone back in time never writes over what is held", async () => {
  const dir = tmp("life-call-sound-");
  const spool = openCallSpool(dir, 12);
  expect(spool.add(T, page(0))).toBe(true);
  expect(spool.add(T + 1000, page(1))).toBe(true);
  expect(spool.add(T + 2000, page(2))).toBe(false);
  const server = voice();
  const sent = spool.batch();
  if (!sent) {
    throw new Error("no batch");
  }
  await server.upload(sent);
  spool.confirm(sent);
  expect(spool.add(T + 5000, page(5))).toBe(true);
  expect(spool.batch()?.firstPage).toBe(2);

  // The same folder as it was before: index 0 again, other sound.
  writeFileSync(
    join(dir, "sent.json"),
    JSON.stringify({ next: 0, source: sent.source })
  );
  for (const file of files(dir)) {
    writeFileSync(join(dir, file.replace(/^\d{12}/, "000000000000")), page(7));
  }
  const back = callSound({ dir, isOn: () => false, upload: server.upload });
  expect((await back.tick())?.ok).toBe(true);
  expect(server.held.get(`${sent.source}#0`)).toBe(
    `${T} ${sha256Hex(page(0))}`
  );
  expect(files(dir)).toEqual([]);
});

test.each([
  ["not-allowed", "Screen & System Audio Recording is off"],
  ["no-microphone", "Check that it isn't muted"],
  ["no-speakers", "the other side"],
])("a helper that says %s shows as the job's failure", async (state, words) => {
  const dir = tmp("life-call-sound-");
  const sound = callSound({
    command: helperOf([frame(2, Buffer.from(state))], dir),
    dir: join(dir, "spool"),
    isOn: () => true,
  });
  let why = "";
  await sound.tick();
  for (let i = 0; i < 300 && why === ""; i += 1) {
    const done = await sound.tick();
    why = done && !done.ok ? String(done.error) : "";
    await Bun.sleep(20);
  }
  await sound.stop();
  expect(why).toContain(words);
});

test("a side not heard on a call stays the job's failure after it, until a call is heard", async () => {
  const said = (...states: string[]) =>
    states.map((state) => frame(2, Buffer.from(state)));
  for (const [states, ok] of [
    [["no-microphone", "waiting"], false],
    [["no-speakers", "waiting"], false],
    [["not-allowed", "waiting"], false],
    [["no-microphone", "waiting", "listening", "waiting"], true],
  ] as const) {
    const dir = tmp("life-call-sound-");
    const server = voice();
    const sound = callSound({
      // The page comes last: once it is held, every state was read.
      command: helperOf([...said(...states), pageFrame(0)], dir),
      dir: join(dir, "spool"),
      isOn: () => true,
      upload: server.upload,
    });
    await sound.tick();
    for (let i = 0; i < 300 && server.held.size === 0; i += 1) {
      await Bun.sleep(20);
      await sound.tick();
    }
    expect(server.held.size).toBe(1);
    expect((await sound.tick())?.ok).toBe(ok);
    await sound.stop();
  }
});

test("a frame Life can't read ends the reading", async () => {
  const read = readCallFrames(
    new Blob([new Uint8Array([0, 0, 0, 2, 9, 9])]).stream(),
    { page: () => undefined, state: () => undefined }
  );
  await expect(read).rejects.toThrow("can't read");
});

test("a helper started again and waiting for a call clears the failure of the one before", async () => {
  const dir = tmp("life-call-sound-");
  let starts = 0;
  let clock = 0;
  const sound = callSound({
    command: () => {
      starts += 1;
      return helperOf(
        [
          starts === 1
            ? frame(9, Buffer.from("unreadable"))
            : frame(2, Buffer.from("waiting")),
        ],
        dir
      )();
    },
    dir: join(dir, "spool"),
    isOn: () => true,
    now: () => (clock += 60_000),
  });
  const seen: boolean[] = [];
  for (
    let i = 0;
    i < 300 && !(seen.includes(false) && seen.at(-1) === true);
    i += 1
  ) {
    seen.push((await sound.tick())?.ok ?? true);
    await Bun.sleep(20);
  }
  await sound.stop();
  expect(seen).toContain(false);
  expect(seen.at(-1)).toBe(true);
  expect(starts).toBe(2);
});

/** A made-up helper that writes a page every 50 ms and will not leave when its input ends; `pid` is its process. */
const stubbornHelper = (dir: string) => {
  const file = join(dir, "stubborn.js");
  writeFileSync(
    file,
    `require("node:fs").appendFileSync(${JSON.stringify(join(dir, "pids"))}, process.pid + "\\n");
     const page = Buffer.from("${pageFrame(0).toString("base64")}", "base64");
     process.on("SIGTERM", () => {});
     setInterval(() => process.stdout.write(page), 50);`
  );
  return {
    command: () => [process.execPath, file],
    pids: () =>
      readFileSync(join(dir, "pids"), "utf8").trim().split("\n").map(Number),
  };
};
const isAlive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

test("Off stops the sound at once, while an upload hangs and though the helper won't leave", async () => {
  const dir = tmp("life-call-sound-");
  const at = join(dir, "spool");
  const helper = stubbornHelper(dir);
  let on = true;
  let uploads = 0;
  const hangs = Promise.withResolvers<void>();
  // A page left from before, so the first pass is already hanging.
  openCallSpool(at).add(T, page(1));
  const stopped = new AbortController();
  const running = callSound({
    command: helper.command,
    dir: at,
    isOn: () => on,
    upload: () => {
      uploads += 1;
      return hangs.promise;
    },
  }).run(stopped.signal);
  await until(() => files(at).length > 3);
  expect(uploads).toBe(1);
  on = false;
  const kept = files(at).length;
  const [pid = 0] = helper.pids();
  expect(isAlive(pid)).toBe(true);
  await Bun.sleep(500);
  // It still writes: nothing of it is kept.
  expect(files(at)).toHaveLength(kept);
  await until(() => !isAlive(pid));
  expect(files(at)).toHaveLength(kept);
  expect(uploads).toBe(1);
  expect(helper.pids()).toHaveLength(1);
  stopped.abort();
  hangs.reject(new Error("over"));
  void running;
}, 15_000);

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "a disk that takes no more shows in the job status and starts no helper again",
  async () => {
    const dir = tmp("life-call-sound-");
    const at = join(dir, "spool");
    const helper = stubbornHelper(dir);
    let clock = 0;
    let on = true;
    const sound = callSound({
      command: helper.command,
      dir: at,
      isOn: () => on,
      // Any restart would be due at once.
      now: () => (clock += 60_000),
      upload: () => Promise.resolve(),
    });
    // No page can be written: what a full disk answers too.
    chmodSync(at, 0o500);
    try {
      let why = "";
      for (let i = 0; i < 300 && why === ""; i += 1) {
        const done = await sound.tick();
        why = done && !done.ok ? String(done.error) : "";
        await Bun.sleep(20);
      }
      expect(why).toContain("disk takes no more");
      for (let i = 0; i < 5; i += 1) {
        await sound.tick();
        await Bun.sleep(50);
      }
      expect(helper.pids()).toHaveLength(1);
      expect(files(at)).toEqual([]);
    } finally {
      chmodSync(at, 0o700);
      on = false;
      await sound.tick();
      await until(() => !isAlive(helper.pids()[0] ?? 0));
    }
  },
  15_000
);
