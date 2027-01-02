import { describe, expect, it, spyOn, test } from "bun:test";
import {
  appendFileSync,
  closeSync,
  existsSync,
  ftruncateSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { BoundedCache } from "./cached";
import { readLineCount, readLines, readLinesReverse } from "./file-lines";
import { keptOver, keptReader } from "./file-read-cache";
import { cloneFileAtomically, writeWhole } from "./files";
import type { FileCursor } from "./jsonl";
import {
  appendJsonl,
  readAppended,
  readAppendedMatching,
  readFolderSince,
  readLogSince,
  rowsOf,
} from "./jsonl";
import { openWritable, readStoreStamp } from "./sqlite";

// Regression case h2-zero-copy-append-snapshot: readAppended calls start() only on a fresh or reset file and
// mutates the kept fold in place on append without copying the whole fold.
test("h2-zero-copy-append-snapshot, append-reader-in-place-only: an append-only file is folded in place once: grown, rewritten, partial, bad line", () => {
  const path = join(mkdtempSync(join(tmpdir(), "life-files-")), "f.jsonl");
  let parsed = 0;
  let starts = 0;
  const row = z.number().transform((n) => {
    parsed += 1;
    return n;
  });
  const read = () =>
    readAppended<number, number[]>(
      path,
      row,
      () => {
        starts += 1;
        return [];
      },
      (all, n) => {
        all.push(n);
      }
    );
  expect(read()).toEqual([]);
  writeFileSync(path, "1\n2\n3");
  const first = read();
  expect(first).toEqual([1, 2]);
  expect(read()).toBe(first);
  const startsAfterFirst = starts;
  appendFileSync(path, "\n4\n");
  const afterAppend = read();
  expect(afterAppend).toBe(first);
  expect(afterAppend).toEqual([1, 2, 3, 4]);
  expect(starts).toBe(startsAfterFirst);
  expect(parsed).toBe(4);
  writeWhole(path, "9\n8\n7\n6\n");
  const afterRewrite = read();
  expect(afterRewrite).not.toBe(first);
  expect(afterRewrite).toEqual([9, 8, 7, 6]);
  expect(starts).toBe(startsAfterFirst + 1);
  appendFileSync(path, "oops\n");
  expect(read).toThrow();
  expect(afterRewrite).toEqual([9, 8, 7, 6]);
  writeWhole(path, "9\n8\n7\n6\n5\n");
  expect(read()).toEqual([9, 8, 7, 6, 5]);
});

test("a kept read is read again only once its file changed; a line count counts blanks, not a partial line", () => {
  const path = join(mkdtempSync(join(tmpdir(), "life-files-")), "f.jsonl");
  let reads = 0;
  const size = keptReader((p) => {
    reads += 1;
    return existsSync(p) ? readFileSync(p).length : 0;
  });
  expect(size(path)).toBe(0);
  writeFileSync(path, "a\n\nb\nc");
  expect(size(path)).toBe(6);
  expect(size(path)).toBe(6);
  expect(reads).toBe(2);
  expect(readLineCount(path)).toBe(3);
  appendFileSync(path, "\n");
  expect(size(path)).toBe(7);
  expect(reads).toBe(3);
  expect(readLineCount(path)).toBe(4);
});

/** node:fs as a module, so a test can spy on what core/files.ts reads. */
const fs = await import("node:fs");
const tempFile = () =>
  join(mkdtempSync(join(tmpdir(), "life-files-")), "f.jsonl");
const page = (path: string, from: number, limit = Number.POSITIVE_INFINITY) =>
  Array.from(readLines(path, from, from + limit));
/** The largest single read `run` makes. */
function largestRead(run: () => void) {
  const spy = spyOn(fs, "readSync");
  try {
    run();
    return Math.max(
      0,
      ...spy.mock.calls.map((c) => Number((c as unknown[])[3]))
    );
  } finally {
    spy.mockRestore();
  }
}

// Regression (life#806): a change read the whole file again and hashed it, and a page of the ledger parsed every line
// before it. A change now reads only the bytes past the last newline read, a block at a time; a page, its own blocks.
test("lines from any line, across the kept blocks, after appends, a partial line and a rewrite", () => {
  const path = tempFile();
  const line = (n: number) =>
    `{"n":${n},"text":"Test line ${"é".repeat(n % 3)}"}`;
  const lines = Array.from({ length: 3000 }, (_, n) => line(n));
  writeFileSync(path, `${lines.join("\n")}\n`);
  // A cold index reads a scan's bytes at a time, never the whole file.
  expect(largestRead(() => expect(readLineCount(path)).toBe(3000))).toBe(
    64 * 1024
  );
  expect(page(path, 0, 2)).toEqual([line(0), line(1)]);
  expect(page(path, 1023, 3)).toEqual([line(1023), line(1024), line(1025)]);
  expect(page(path, 2990)).toEqual(lines.slice(2990));
  // Caught up: nothing read.
  expect(largestRead(() => expect(page(path, 3000)).toEqual([]))).toBe(0);
  // An unaligned line reads its one block.
  const block = Buffer.byteLength(`${lines.slice(1024, 2048).join("\n")}\n`);
  expect(
    largestRead(() => {
      page(path, 1500, 1);
    })
  ).toBe(block);
  appendFileSync(path, `${line(3000)}\n${line(3001)}`);
  expect(readLineCount(path)).toBe(3001);
  expect(page(path, 2999)).toEqual([line(2999), line(3000)]);
  appendFileSync(path, "\n\n");
  expect(page(path, 3000)).toEqual([line(3000), line(3001), ""]);
  // A large append reads a scan's bytes at a time.
  appendFileSync(path, `${lines.join("\n")}\n`);
  expect(largestRead(() => expect(readLineCount(path)).toBe(6003))).toBe(
    64 * 1024
  );
  writeWhole(path, `${line(7)}\n${line(8)}\n${line(9)}\n`.repeat(1100));
  expect(readLineCount(path)).toBe(3300);
  expect(page(path, 2048, 2)).toEqual([line(9), line(7)]);
});

// Regression (#852's verdict): the rewrite check sampled the first and last 1 KB, so a rewrite that kept them, the
// size and the inode passed as grown: stale rows, and a page starting mid-string. A rewrite is a new file now.
test("a rewrite that keeps the size, the first and the last bytes is read whole again, appended to or not", () => {
  for (const append of [false, true]) {
    const path = tempFile();
    const row = (n: number, text = "000000") => `{"n":${n},"t":"${text}"}`;
    const rows = Array.from({ length: 3000 }, (_, n) => row(n));
    writeFileSync(path, `${rows.join("\n")}\n`);
    const read = () =>
      readAppended(
        path,
        z.object({ n: z.number(), t: z.string() }),
        (last?: string[]) => [...(last ?? [])],
        (all, r) => {
          all.push(r.t);
        }
      );
    expect(read()[1023]).toBe("000000");
    expect(page(path, 1024, 1)).toEqual([row(1024)]);
    rows[1023] = row(1023, "000000999");
    rows[1024] = row(1024, "000");
    writeWhole(path, `${rows.join("\n")}\n`);
    if (append) {
      appendFileSync(path, `${row(3000)}\n`);
    }
    expect(read().slice(1023, 1025)).toEqual(["000000999", "000"]);
    expect(read()).toHaveLength(append ? 3001 : 3000);
    expect(page(path, 1024, 1)).toEqual([row(1024, "000")]);
  }
});

test("a failed read keeps the last result and folds nothing; a retry adds each new row once", () => {
  const path = tempFile();
  let added = 0;
  const read = () =>
    readAppended(
      path,
      z.number(),
      (last?: number[]) => [...(last ?? [])],
      (all, n) => {
        added += 1;
        all.push(n);
      }
    );
  writeFileSync(path, "1\n2\n");
  const first = read();
  appendFileSync(path, "3\n");
  const spy = spyOn(fs, "readSync").mockImplementationOnce(() => {
    throw new Error("EIO");
  });
  expect(read).toThrow("EIO");
  spy.mockRestore();
  expect(first).toEqual([1, 2]);
  expect(added).toBe(2);
  expect(read()).toEqual([1, 2, 3]);
  expect(read()).toEqual([1, 2, 3]);
  expect(added).toBe(3);
});

// Regression (#852's second verdict): a file cut after its stat read zero bytes, and the scan asked again forever.
test("a file that ends before its stat said throws and keeps the last result; a retry reads it", () => {
  const path = tempFile();
  const read = () =>
    readAppended(
      path,
      z.number(),
      (last?: number[]) => [...(last ?? [])],
      (all, n) => {
        all.push(n);
      }
    );
  writeFileSync(path, "1\n");
  const first = read();
  appendFileSync(path, "2\n");
  const spy = spyOn(fs, "readSync").mockImplementationOnce(() => 0);
  expect(read).toThrow("file ended at byte");
  spy.mockRestore();
  expect(first).toEqual([1]);
  expect(read()).toEqual([1, 2]);
});

test("a scan through one descriptor reads the file as it was opened, though it is replaced meanwhile", () => {
  const path = tempFile();
  writeFileSync(path, "a\n".repeat(3000));
  const lines = readLines(path, 0);
  expect(lines.next().value).toBe("a");
  writeWhole(path, "b\n".repeat(3000));
  expect(new Set(lines)).toEqual(new Set(["a"]));
  expect(page(path, 2999)).toEqual(["b"]);
});

test("appendJsonl recovers a torn partial tail, preserves torn bytes in .torn, and keeps reads valid", () => {
  const Row = z.object({ n: z.number(), text: z.string() });
  const path = tempFile();
  const read = () =>
    readAppended(
      path,
      Row,
      (last?: z.infer<typeof Row>[]) => [...(last ?? [])],
      (all, r) => {
        all.push(r);
      }
    );

  // Committed rows (including non-ASCII UTF-8) followed by a torn partial line with no trailing newline.
  writeFileSync(
    path,
    '{"n":1,"text":"café"}\n{"n":2,"text":"two"}\n{"n":3,"text":"torn'
  );
  // Prime readAppended and readLineCount caches while the torn tail is present.
  expect(read()).toEqual([
    { n: 1, text: "café" },
    { n: 2, text: "two" },
  ]);
  expect(readLineCount(path)).toBe(2);

  // Validation failure must not mutate the file or create a .torn file.
  expect(() =>
    appendJsonl(path, Row, [{ n: Number.NaN, text: "x" }])
  ).toThrow();
  expect(existsSync(`${path}.torn`)).toBe(false);

  // Appending a shorter valid row (shrinking file size relative to the torn tail) recovers cleanly.
  appendJsonl(path, Row, [{ n: 3, text: "ok" }]);
  const expected = [
    { n: 1, text: "café" },
    { n: 2, text: "two" },
    { n: 3, text: "ok" },
  ];
  expect(rowsOf(path, Row)).toEqual(expected);
  expect(read()).toEqual(expected);
  expect(readLineCount(path)).toBe(3);
  expect(readFileSync(`${path}.torn`, "utf8")).toBe('{"n":3,"text":"torn\n');

  // A second torn tail with the exact same byte length as the next row also recovers and appends to .torn.
  const sameSizeTorn = '{"n":4,"text":"x"}'.slice(0, -1); // 17 bytes -> next line '{"n":4,"text":""}\n' is 18 bytes
  appendFileSync(path, `${sameSizeTorn} `); // 18 bytes, exact same size as '{"n":4,"text":""}\n'
  expect(read()).toEqual(expected);
  appendJsonl(path, Row, [{ n: 4, text: "" }]);
  expect(rowsOf(path, Row)).toEqual([...expected, { n: 4, text: "" }]);
  expect(read()).toEqual([...expected, { n: 4, text: "" }]);
  expect(readFileSync(`${path}.torn`, "utf8")).toBe(
    `{"n":3,"text":"torn\n${sameSizeTorn} \n`
  );
});

test("appendJsonl recovers when the entire file is a single torn line with no newline", () => {
  const Row = z.object({ n: z.number() });
  const path = tempFile();
  writeFileSync(path, '{"n":99');
  appendJsonl(path, Row, [{ n: 1 }]);
  expect(rowsOf(path, Row)).toEqual([{ n: 1 }]);
  expect(
    readAppended(
      path,
      Row,
      (last?: z.infer<typeof Row>[]) => [...(last ?? [])],
      (all, r) => {
        all.push(r);
      }
    )
  ).toEqual([{ n: 1 }]);
  expect(readFileSync(`${path}.torn`, "utf8")).toBe('{"n":99\n');
});

test("concurrent appendJsonl racers on a torn tail preserve all committed rows and record .torn once", async () => {
  const Row = z.object({ by: z.string(), n: z.number() });
  const path = tempFile();
  const filesModule = join(import.meta.dir, "jsonl.ts");
  writeFileSync(path, '{"by":"seed","n":0}\n{"by":"torn","n":99');
  const makeChild = (i: number) => {
    const script = [
      'import { z } from "zod";',
      `import { appendJsonl } from ${JSON.stringify(filesModule)};`,
      "const Row = z.object({ by: z.string(), n: z.number() });",
      "const stdin = Bun.stdin.stream().getReader();",
      'console.log("READY");',
      "await stdin.read();",
      `appendJsonl(${JSON.stringify(path)}, Row, [{ by: ${JSON.stringify(`p${i}`)}, n: ${i + 1} }]);`,
    ].join("\n");
    const p = Bun.spawn(["bun", "-e", script], {
      stderr: "pipe",
      stdin: "pipe",
      stdout: "pipe",
    });
    const reader = p.stdout.getReader();
    const waitReady = async () => {
      let out = "";
      const decoder = new TextDecoder();
      while (!out.includes("\n")) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        out += decoder.decode(value, { stream: true });
      }
      return out.trim();
    };
    return { p, waitReady };
  };
  const procs = Array.from({ length: 6 }, (_, i) => makeChild(i));
  expect(await Promise.all(procs.map((c) => c.waitReady()))).toEqual(
    Array.from({ length: 6 }, () => "READY")
  );
  for (const { p } of procs) {
    await p.stdin.write("go\n");
    await p.stdin.end();
  }
  expect(await Promise.all(procs.map(({ p }) => p.exited))).toEqual(
    Array.from({ length: 6 }, () => 0)
  );
  const byN = (rows: z.infer<typeof Row>[]) =>
    [...rows].sort((a, b) => a.n - b.n);
  const expected = [
    { by: "seed", n: 0 },
    ...Array.from({ length: 6 }, (_, i) => ({ by: `p${i}`, n: i + 1 })),
  ];
  expect(byN(rowsOf(path, Row))).toEqual(expected);
  expect(
    byN(
      readAppended(
        path,
        Row,
        (last?: z.infer<typeof Row>[]) => [...(last ?? [])],
        (all, r) => {
          all.push(r);
        }
      )
    )
  ).toEqual(expected);
  expect(readFileSync(`${path}.torn`, "utf8")).toBe('{"by":"torn","n":99\n');
  expect(existsSync(`${path}.repair.lock`)).toBe(false);
});

// Regression (3 Dec 2026): the attention migration's check read the corrections as a list, then the agent service's matter pins
// got that list back from the cache and crashed on `reopened` every tick.
test("two readers folding the same file differently each get their own fold", () => {
  const path = tempFile();
  writeFileSync(path, "1\n2\n");
  const asList = () =>
    readAppended(
      path,
      z.number(),
      (last?: number[]) => [...(last ?? [])],
      (all, n) => {
        all.push(n);
      }
    );
  const asSum = () =>
    readAppended(
      path,
      z.number(),
      (last?: { sum: number }) => ({ sum: last?.sum ?? 0 }),
      (acc, n) => {
        acc.sum += n;
      }
    );
  expect(asList()).toEqual([1, 2]);
  expect(asSum()).toEqual({ sum: 3 });
  appendFileSync(path, "3\n");
  expect(asSum()).toEqual({ sum: 6 });
  expect(asList()).toEqual([1, 2, 3]);
});

test("a value kept over a store is read again after a commit that reaches its write-ahead log alone", () => {
  const path = join(mkdtempSync(join(tmpdir(), "life-kept-over-")), "s.db");
  const w = openWritable(path);
  w.run("pragma wal_autocheckpoint = 0");
  w.run("create table t (x)");
  let reads = 0;
  const count = keptOver(readStoreStamp, (_: string) => {
    reads += 1;
    return w.query("select count(*) as n from t").get();
  });
  expect(count(path)).toEqual({ n: 0 });
  expect(count(path)).toEqual({ n: 0 });
  expect(reads).toBe(1);
  w.run("insert into t values (1)");
  expect(count(path)).toEqual({ n: 1 });
  expect(reads).toBe(2);
  w.close();
});

test("readLinesReverse matches linesOf reversed across chunk boundaries, UTF-8, empty lines and torn tails", () => {
  const missing = tempFile();
  expect([...readLinesReverse(missing)]).toEqual([]);

  const cases = [
    "",
    "unterminated only",
    "\n",
    "\n\n",
    "a\n",
    "\na\n",
    "a\n\nb\n",
    "café ☕\nสวัสดี\nlonger-line-past-small-chunk\n",
    "first\nsecond\npartial-tail-no-newline",
  ];
  for (const content of cases) {
    const path = tempFile();
    writeFileSync(path, content);
    const expected = content.split("\n").slice(0, -1).toReversed();
    for (const chunkSize of [1, 2, 5, 16, 65_536]) {
      expect([...readLinesReverse(path, chunkSize)]).toEqual(expected);
    }
  }

  // Early break stops without reading the start of the file.
  const big = tempFile();
  writeFileSync(
    big,
    `${Array.from({ length: 500 }, (_, i) => `line-${i}`).join("\n")}\n`
  );
  const taken: string[] = [];
  for (const line of readLinesReverse(big, 64)) {
    taken.push(line);
    if (taken.length === 3) {
      break;
    }
  }
  expect(taken).toEqual(["line-499", "line-498", "line-497"]);
});

test("capture-atomic-media-recopy: cloneFileAtomically leaves no partial file or stray temp on failure and succeeds on retry", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-atomic-clone-"));
  const src = join(dir, "src.bin");
  const dst = join(dir, "sub", "dst.bin");
  writeFileSync(src, "media-bytes-payload");
  const missing = join(dir, "missing.bin");
  expect(() => cloneFileAtomically(missing, dst)).toThrow();
  expect(existsSync(dst)).toBe(false);
  expect(readdirSync(join(dir, "sub"))).toEqual([]);
  cloneFileAtomically(src, dst);
  expect(readFileSync(dst, "utf8")).toBe("media-bytes-payload");
  expect(readdirSync(join(dir, "sub"))).toEqual(["dst.bin"]);
});

test("h2-bounded-cache-evict: BoundedCache evicts LRU entries and keptReader parses 0 files on repeat within cap", () => {
  const evicted: [string, number][] = [];
  const cache = new BoundedCache<string, number>(2, (v, k) => {
    evicted.push([k, v]);
  });
  cache.set("a", 1);
  cache.set("b", 2);
  expect(cache.get("a")).toBe(1); // refreshes "a", so "b" is LRU
  cache.set("c", 3);
  expect(cache.size).toBe(2);
  expect(evicted).toEqual([["b", 2]]);
  expect(cache.get("b")).toBeUndefined();

  // keptReader bounds entries and avoids re-parsing files on a second read within its 512 cap.
  const dir = mkdtempSync(join(tmpdir(), "life-kept-cap-"));
  let reads = 0;
  const reader = keptReader((p) => {
    reads += 1;
    return readFileSync(p, "utf8");
  });
  const paths = Array.from({ length: 400 }, (_, i) => {
    const p = join(dir, `f-${i}.txt`);
    writeFileSync(p, `v${i}`);
    return p;
  });
  for (const p of paths) {
    reader(p);
  }
  expect(reads).toBe(400);
  for (const p of paths) {
    reader(p);
  }
  expect(reads).toBe(400);

  // Small cap evicts cold entries.
  let smallReads = 0;
  const small = keptReader((p) => {
    smallReads += 1;
    return readFileSync(p, "utf8");
  }, 2);
  const [p0, p1, p2] = paths;
  if (p0 === undefined || p1 === undefined || p2 === undefined) {
    throw new Error("missing paths");
  }
  small(p0);
  small(p1);
  small(p2);
  expect(smallReads).toBe(3);
  small(p0);
  expect(smallReads).toBe(4);
});

test("h2-torn-tail-composite-evict: torn-tail repair evicts composite-keyed readAppended entries", () => {
  const Row = z.object({ n: z.number() });
  const path = tempFile();
  let startCalls = 0;
  const read = () =>
    readAppended<z.infer<typeof Row>, number[]>(
      path,
      Row,
      () => {
        startCalls += 1;
        return [];
      },
      (all, r) => {
        all.push(r.n);
      }
    );
  // Prime with a torn tail of the exact same length as the replacement valid row.
  writeFileSync(path, '{"n":1}\n{"n":2}X');
  expect(read()).toEqual([1]);
  expect(startCalls).toBe(1);
  // Repair truncates torn bytes (8 bytes) and appends '{"n":2}\n' (8 bytes -> identical file size!).
  appendJsonl(path, Row, [{ n: 2 }]);
  expect(read()).toEqual([1, 2]);
  expect(startCalls).toBe(2);
});

test("h2-cursor-replaced-file: readLogSince and readFolderSince obey all cursor rules", () => {
  const Row = z.object({ n: z.number(), t: z.string().optional() });
  const path = tempFile();

  // Missing file.
  expect(readLogSince(path, undefined, Row)).toEqual({
    cursor: undefined,
    reset: false,
    rows: [],
  });

  // 1. Advance only to last newline (unterminated partial line waits).
  writeFileSync(path, '{"n":1}\n{"n":2}\n{"n":3');
  const r1 = readLogSince(path, undefined, Row);
  expect(r1.reset).toBe(true);
  expect(r1.rows).toEqual([{ n: 1 }, { n: 2 }]);
  expect(r1.cursor?.offset).toBe(Buffer.byteLength('{"n":1}\n{"n":2}\n'));

  // Unchanged file skips openSync completely.
  const openSpy = spyOn(fs, "openSync");
  const rUnchanged = readLogSince(path, r1.cursor, Row);
  expect(openSpy).not.toHaveBeenCalled();
  openSpy.mockRestore();
  expect(rUnchanged).toEqual({ cursor: r1.cursor, reset: false, rows: [] });

  // 2. Cross-process torn-tail repair into shorter, equal, and longer sizes skips nothing.
  for (const [torn, nextRow] of [
    ['{"n":99,"t":"long-torn-tail', { n: 3 }], // shorter after repair
    ['{"n":4}X', { n: 4 }], // exact same size after repair
    ['{"n":5', { n: 5, t: "longer-valid-row" }], // longer after repair
  ] as const) {
    const p = tempFile();
    writeFileSync(p, `{"n":1}\n${torn}`);
    const init = readLogSince(p, undefined, Row);
    expect(init.rows).toEqual([{ n: 1 }]);
    appendJsonl(p, Row, [nextRow]);
    const resumed = readLogSince(p, init.cursor, Row);
    expect(resumed.reset).toBe(false);
    expect(resumed.rows).toEqual([nextRow]);
  }

  // 3. Replaced file (`writeWhole`) resets and re-reads from 0.
  writeWhole(path, '{"n":10}\n{"n":11}\n');
  const rReplaced = readLogSince(path, r1.cursor, Row);
  expect(rReplaced.reset).toBe(true);
  expect(rReplaced.rows).toEqual([{ n: 10 }, { n: 11 }]);

  // 4. Shrunk file resets and re-reads from 0.
  const fdTrunc = openSync(path, "r+");
  ftruncateSync(fdTrunc, Buffer.byteLength('{"n":10}\n'));
  closeSync(fdTrunc);
  const rShrunk = readLogSince(path, rReplaced.cursor, Row);
  expect(rShrunk.reset).toBe(true);
  expect(rShrunk.rows).toEqual([{ n: 10 }]);

  // 5. Same-inode in-place rewrite before offset triggers tailDigest mismatch -> reset.
  const fdInPlace = openSync(path, "r+");
  writeSync(fdInPlace, '{"n":99}\n{"n":20}\n', 0);
  closeSync(fdInPlace);
  const rInPlace = readLogSince(path, rShrunk.cursor, Row);
  expect(rInPlace.reset).toBe(true);
  expect(rInPlace.rows).toEqual([{ n: 99 }, { n: 20 }]);

  // 6. Bad line throws without returning a cursor.
  appendFileSync(path, "not-json\n");
  expect(() => readLogSince(path, rInPlace.cursor, Row)).toThrow();

  // Folder cursor detects added, grown, replaced, and removed files.
  const dir = mkdtempSync(join(tmpdir(), "life-folder-cursor-"));
  const cursors = new Map<string, FileCursor>();
  writeFileSync(join(dir, "2026-01.jsonl"), '{"n":1}\n');
  const f1 = readFolderSince(dir, cursors, Row);
  expect(f1.changed).toHaveLength(1);
  expect(f1.removed).toEqual([]);
  for (const c of f1.changed) {
    cursors.set(c.name, c.cursor);
  }
  const f2 = readFolderSince(dir, cursors, Row);
  expect(f2.changed).toEqual([]);
  appendFileSync(join(dir, "2026-01.jsonl"), '{"n":2}\n');
  writeFileSync(join(dir, "2026-02.jsonl"), '{"n":3}\n');
  const f3 = readFolderSince(dir, cursors, Row);
  expect(
    f3.changed.map((c) => ({ name: c.name, reset: c.reset, rows: c.rows }))
  ).toEqual([
    { name: "2026-01.jsonl", reset: false, rows: [{ n: 2 }] },
    { name: "2026-02.jsonl", reset: true, rows: [{ n: 3 }] },
  ]);
});

test("appended folds use consumed-byte weights without inspecting or copying the whole fold", () => {
  const path = tempFile();
  const Row = z.object({ n: z.number() });
  let inspected = 0;
  const fold = {
    get copied() {
      inspected += 1;
      return "the whole fold must not be weighed";
    },
    rows: [] as number[],
  };
  const start = () => fold;
  const add = (acc: typeof fold, row: { n: number }) => {
    acc.rows.push(row.n);
  };
  const weights = spyOn(BoundedCache.prototype, "set");
  try {
    appendJsonl(path, Row, [{ n: 1 }]);
    expect(readAppended(path, Row, start, add)).toBe(fold);
    appendJsonl(path, Row, [{ n: 2 }]);
    expect(readAppended(path, Row, start, add)).toBe(fold);
    expect(fold.rows).toEqual([1, 2]);
    expect(inspected).toBe(0);
    const retained = weights.mock.calls.filter(
      ([, value]: readonly unknown[]) =>
        typeof value === "object" &&
        value !== null &&
        "acc" in value &&
        value.acc === fold
    );
    expect(retained.map((call) => call[2])).toEqual([
      Buffer.byteLength(`${JSON.stringify({ n: 1 })}\n`),
      Buffer.byteLength(readFileSync(path)),
    ]);
  } finally {
    weights.mockRestore();
  }
});

const FilteredRowSchema = z.object({
  kind: z.enum(["a", "b"]),
  text: z.string(),
});
type FilteredRow = z.infer<typeof FilteredRowSchema>;
const FILLER_LEN = 4000;
const isKindA = (raw: unknown): boolean =>
  typeof raw !== "object" ||
  raw === null ||
  !("kind" in raw) ||
  Reflect.get(raw, "kind") === "a";

const readKindA = (path: string): FilteredRow[] =>
  readAppendedMatching<FilteredRow, FilteredRow[]>(path, FilteredRowSchema, {
    add: (acc, row) => {
      acc.push(row);
    },
    isMatch: isKindA,
    key: "a",
    start: () => [],
  });

const weightsFor = (
  calls: readonly [unknown, unknown, number?][],
  target: FilteredRow[]
): (number | undefined)[] =>
  calls
    .filter(
      ([, value]) =>
        typeof value === "object" &&
        value !== null &&
        Reflect.get(value, "acc") === target
    )
    .map((call) => call[2]);

const runFilteredWeightCheck = async (
  path: string,
  weights: ReturnType<typeof spyOn<typeof BoundedCache.prototype, "set">>
): Promise<{
  actual: [boolean, FilteredRow[], (number | undefined)[]];
  expected: [boolean, FilteredRow[], number[]];
}> => {
  const bigB = { kind: "b" as const, text: "x".repeat(FILLER_LEN) };
  const smallA = { kind: "a" as const, text: "keep" };
  appendJsonl(path, FilteredRowSchema, [bigB, smallA]);
  const first = readKindA(path);
  const matchedBytes = Buffer.byteLength(`${JSON.stringify(smallA)}\n`);
  appendJsonl(path, FilteredRowSchema, [bigB]);
  const actual: [boolean, FilteredRow[], (number | undefined)[]] = [
    readKindA(path) === first,
    first,
    weightsFor(weights.mock.calls, first),
  ];
  await appendFile(path, "{torn json\n");
  return { actual, expected: [true, [smallA], [matchedBytes, matchedBytes]] };
};

describe("filtered-read-appended-weight", () => {
  it("skips unmatched valid rows, weighs matched bytes only, and still rejects corrupt JSON", async () => {
    const path = tempFile();
    const weights = spyOn(BoundedCache.prototype, "set");
    try {
      const { actual, expected } = await runFilteredWeightCheck(path, weights);
      expect(actual).toStrictEqual(expected);
      expect(() => readKindA(path)).toThrow();
    } finally {
      weights.mockRestore();
    }
  });
});

describe("writeWhole Windows busy rename", () => {
  it("retries transient EPERM on rename before succeeding", () => {
    const path = tempFile();
    const realRename = fs.renameSync;
    let calls = 0;
    const renameSpy = spyOn(fs, "renameSync").mockImplementation((from, to) => {
      calls += 1;
      if (calls < 3 && to === path) {
        const error: NodeJS.ErrnoException = new Error("busy");
        error.code = "EPERM";
        throw error;
      }
      return realRename(from, to);
    });
    try {
      writeWhole(path, '{"ok":true}\n');
      expect(calls).toBe(3);
      expect(readFileSync(path, "utf8")).toBe('{"ok":true}\n');
    } finally {
      renameSpy.mockRestore();
    }
  });
});
