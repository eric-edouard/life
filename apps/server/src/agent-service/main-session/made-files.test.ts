import {
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { z } from "zod";

import { askFilePathOf } from "../../agent-service-reads/ask-files";
import { agentInRole } from "../../agent-service-reads/assignment-reads";
import { clock, DAY } from "../../core/clock";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import * as platform from "../../core/platform";
import { setSettings } from "../../core/settings";
import { askFileRoutes } from "../../host/http/ask-files-routes";
import { admittedPort } from "../../host/http/auth";
import { token, verify } from "../../test-data/connector/mcp-test-harness";
import type { MainSessionLine } from "../../wire/main-session-wire";
import { register } from "../assignments/assignment-writes";
import {
  openAgentServiceStore,
  saveCursor,
} from "../store/agent-service-writes";
import { sweepAskFiles } from "../store/ask-file-sweep";
import { blankThreadEntries } from "../store/thread-entry-maintenance";
import { recordThreadEntryOutcome } from "../store/thread-writes";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  askedOf,
  callAgentToolOf,
  listAgentTools,
  resultOf,
  setup,
} from "../test-support/test-agent-service";
import { checkedTextOf, hearAnswer } from "./main-session-lines";
import { openEntry } from "./thread-entries";

// A file an agent made: kept by `keep_file`, shown by the block it returns, served to his app alone. Made-up files.

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpEvgAAAABJRU5ErkJggg==",
  "base64"
);

const app = admittedPort(askFileRoutes(), verify);
let t: TestAgentService;
let folder: string;
const spyOnOwnLife = () => spyOn(platform, "isOwnLife");
let own: ReturnType<typeof spyOnOwnLife>;

beforeEach(() => {
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  t = setup();
  // Real time: the sweep compares it with the files' own times.
  setSystemTime();
  // The route reads the store at its own place.
  t.agentService.db = openAgentServiceStore();
  t.agentService.runtimes = { claude: t.fake.runtime, fake: t.fake.runtime };
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
  own = spyOnOwnLife().mockReturnValue(true);
  folder = mkdtempSync(join(tmpdir(), "made-pictures-"));
});
afterEach(() => {
  own.mockRestore();
  setSystemTime();
  t.agentService.db.close();
  setSettings({ agentService: null });
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  rmSync(folder, { force: true, recursive: true });
});

/** A made-up image in the test's folder. */
const picture = (name = "kite.png", bytes: Buffer = PNG) => {
  const path = join(folder, name);
  writeFileSync(path, bytes);
  return path;
};
const main = () => agentInRole(t.agentService.db, "main")?.id ?? "";
const Answer = z.object({
  content: z.array(z.object({ text: z.string() })),
  isError: z.boolean(),
});
const keep = async (id: string, path: string) =>
  Answer.parse(resultOf(await callAgentToolOf(t, id, "keep_file", { path })));
const idIn = (text: string) => /file_[0-9a-f]{64}/.exec(text)?.[0] ?? "";
const blockOf = (...ids: string[]) =>
  `\`\`\`life:pictures\n${JSON.stringify(ids.map((id) => `life:file:${id}`))}\n\`\`\`\n`;
const his = async () => `Bearer ${await token({ agent: undefined })}`;
const download = async (id: string, authorization?: string) =>
  await app.request(`/files/${id}`, {
    headers: authorization === undefined ? {} : { authorization },
  });
const statusOf = async (id: string) => (await download(id, await his())).status;
const refsOf = (entry: number) =>
  t.agentService.db
    .query<{ refs: string }, [number]>(
      "select refs from thread_entry where id = ?"
    )
    .get(entry)?.refs;

/** His open entry with the picture's block said on it, as a streaming answer says it. */
async function saidOn(id: string) {
  const entry = openEntry(t.agentService.db, { words: "A kite, please" });
  const heard = hearAnswer(
    t.agentService,
    entry,
    undefined,
    () => undefined,
    () => undefined
  );
  heard.hear({ kind: "words", text: blockOf(id) });
  await heard.text();
  return entry;
}

/** A picture's kept id, on a main session turn. */
async function keptId() {
  let id = "";
  await askedOf(t, "Make me a kite", async () => {
    id = idIn((await keep(main(), picture())).content[0]?.text ?? "");
  });
  return id;
}

test("keep_file keeps an image and gives its block; what is no file is refused", async () => {
  const answers: Record<string, boolean> = {};
  let kept = "";
  await askedOf(t, "Make me a kite", async () => {
    const ok = await keep(main(), picture());
    kept = ok.content[0]?.text ?? "";
    mkdirSync(join(folder, "folder.png"));
    const paths = {
      folder: join(folder, "folder.png"),
      missing: join(folder, "nothing.png"),
      relative: "kite.png",
    };
    for (const [name, path] of Object.entries(paths)) {
      answers[name] = (await keep(main(), path)).isError;
    }
    if (process.platform !== "win32") {
      const pipe = join(folder, "pipe.png");
      await Bun.$`mkfifo ${pipe}`.quiet();
      answers["pipe"] = (await keep(main(), pipe)).isError;
    }
  });
  expect(kept).toContain(blockOf(idIn(kept)).trim());
  expect(await Bun.file(askFilePathOf(idIn(kept))).bytes()).toEqual(
    new Uint8Array(PNG)
  );
  expect(Object.values(answers)).not.toContain(false);
});

test("keep_file is the main session's and a full worker turn's: never a reader's or a second Life's", async () => {
  const worker = register(t.agentService, {
    brief: "Test brief: a made-up bakery",
    folder,
    runtime: "fake",
  });
  const names = async (power: "full" | "reads") =>
    (await listAgentTools(t.agentService, worker, power)).map((x) => x.name);
  expect(await names("full")).toContain("keep_file");
  expect(await names("reads")).not.toContain("keep_file");
  own.mockReturnValue(false);
  expect(await names("full")).not.toContain("keep_file");
});

test("a made picture is served to his app while its answer streams and once settled, gone after deletion and sweep", async () => {
  const id = await keptId();
  const entry = await saidOn(id);
  // Streaming: the block is said, the entry not settled.
  const got = await download(id, await his());
  expect(got.status).toBe(200);
  expect(got.headers.get("content-type")).toBe("image/png");
  expect(got.headers.get("content-disposition")).toContain("picture");
  expect(
    (await download(id, `Bearer ${await token({ agent: "Orbit" })}`)).status
  ).toBe(403);
  expect((await download(id)).status).toBe(401);

  recordThreadEntryOutcome(t.agentService.db, entry, {
    answer: blockOf(id),
    answeredAt: clock().toISOString(),
    refs: [`file:${id}`],
  });
  setSystemTime(new Date(clock().getTime() + 2 * DAY));
  expect(sweepAskFiles(t.agentService.db)).toBe(0);
  expect(await statusOf(id)).toBe(200);
  // A replay draws it again.
  expect((await checkedTextOf(t.agentService.db, blockOf(id))).refs).toEqual([
    `file:${id}`,
  ]);

  blankThreadEntries(t.agentService.db, [entry], [], clock().toISOString());
  expect(await statusOf(id)).toBe(404);
  sweepAskFiles(t.agentService.db);
  expect(existsSync(askFilePathOf(id))).toBe(false);
});

test("a document opens on his phone under its own name; one gone or an older app leaves its name in words", async () => {
  const bytes = Buffer.from("month,rent\nJanuary,900\n");
  let said = "";
  await askedOf(t, "Make me my rent as a file", async () => {
    const path = picture("Rent 2026.csv", bytes);
    said = (await keep(main(), path)).content[0]?.text ?? "";
  });
  const id = idIn(said);
  const block = said.slice(said.indexOf("```life:files"));
  const heardWith = async (catalog?: number) => {
    const lines: MainSessionLine[] = [];
    const entry = openEntry(t.agentService.db, { words: "My rent" });
    const heard = hearAnswer(
      t.agentService,
      entry,
      catalog,
      (l) => {
        lines.push(l);
      },
      () => undefined
    );
    heard.hear({ kind: "words", text: `${block}\n` });
    await heard.text();
    return { entry, lines };
  };

  const older = await heardWith(7);
  expect(older.lines).toEqual([
    { kind: "words", text: "\n- Rent 2026.csv\n\n" },
  ]);
  expect(await statusOf(id)).toBe(404);

  const { entry, lines } = await heardWith();
  expect(lines).toContainEqual({
    block: [
      {
        file: id,
        name: "Rent 2026.csv",
        size: bytes.byteLength,
        type: "text/csv",
      },
    ],
    kind: "block",
    type: "files",
  });
  expect(refsOf(entry)).toBe(JSON.stringify([`file:${id}`]));
  const got = await download(id, await his());
  expect(got.status).toBe(200);
  expect(got.headers.get("content-disposition")).toContain("attachment");
  expect(Buffer.from(await got.arrayBuffer())).toEqual(bytes);

  const invented = block.replace(id, `file_${"0".repeat(64)}`);
  const gone = await checkedTextOf(t.agentService.db, invented);
  expect(gone).toEqual({ refs: [], text: "- Rent 2026.csv" });
  const one = { file: id, name: "Rent 2026.csv" };
  const lost = { file: `file_${"0".repeat(64)}`, name: "Lost.csv" };
  const partly = await checkedTextOf(
    t.agentService.db,
    `\`\`\`life:files\n${JSON.stringify([lost, one])}\n\`\`\``
  );
  expect(partly.refs).toEqual([`file:${id}`]);
  expect(partly.text).toContain(id);
  expect(partly.text).not.toContain(lost.file);

  blankThreadEntries(t.agentService.db, [entry], [], clock().toISOString());
  expect(await statusOf(id)).toBe(404);
});

test("an invented picture ref is dropped, the made one kept", async () => {
  const id = await keptId();
  const invented = `file_${"0".repeat(64)}`;
  const checked = await checkedTextOf(t.agentService.db, blockOf(invented, id));
  expect(checked.refs).toEqual([`file:${id}`]);
  expect(checked.text).not.toContain(invented);
  expect((await checkedTextOf(t.agentService.db, blockOf(invented))).text).toBe(
    ""
  );
});

/** A red and black 256×100 stripe turned a quarter, as an iPhone stores a portrait: shown 100×256. */
const TURNED_HEIC = Buffer.from(
  "AAAAJGZ0eXBoZWljAAAAAG1pZjFNaVBybWlhZk1pSEJoZWljAAABwm1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAHBpY3QAAAAAAAAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAAADnBpdG0AAAAAAAEAAAA4aWluZgAAAAAAAgAAABVpbmZlAgAAAAABAABodmMxAAAAABVpbmZlAgAAAQACAABFeGlmAAAAABppcmVmAAAAAAAAAA5jZHNjAAIAAQABAAAA5WlwcnAAAADEaXBjbwAAABNjb2xybmNseAACAAIABoAAAAAMY2xsaQDLAEAAAAAUaXNwZQAAAAAAAAEAAAAAZAAAAAlpcm90AwAAABBwaXhpAAAAAAMICAgAAABwaHZjQwEDcAAAALAAAAAAAB7wAPz9+PgAAAsDoAABABdAAQwB//8DcAAAAwCwAAADAAADAB5wJKEAAQAiQgEBA3AAAAMAsAAAAwAAAwAeoAgIHHz4h7kWVTcCAgYAgKIAAQAJRAHAYXLIRFNkAAAAGWlwbWEAAAAAAAAAAQABBoECAwWGhAAAACxpbG9jAAAAAEQAAAIAAQAAAAEAAAIaAAAATwACAAAAAQAAAfYAAAAkAAAAAW1kYXQAAAAAAAAAgwAAAAZFeGlmAABNTQAqAAAACAABARIAAwAAAAEABgAAAAAAAAAAAEsoAa+Q0RRMRoF8//xkh//4jvsvx3fPsW/Z5gF//8dx8j5VJL/daHC+J0k+bcX85zat/K/kECKxYiR3c+eAGIAKuxbZHebKfgAACZg=",
  "base64"
);

test("a made picture reaches his phone with its true size after its ref, whatever size was written; one that can't be measured has none", async () => {
  const id = await keptId();
  const lines: MainSessionLine[] = [];
  const entry = openEntry(t.agentService.db, { words: "A kite, please" });
  const heard = hearAnswer(
    t.agentService,
    entry,
    undefined,
    (l) => {
      lines.push(l);
    },
    () => undefined
  );
  heard.hear({ kind: "words", text: blockOf(`${id}#900x5`) });
  await heard.text();
  const sized = [`life:file:${id}#1x1`];
  expect(lines).toContainEqual({
    block: sized,
    kind: "block",
    type: "pictures",
  });
  expect(refsOf(entry)).toBe(JSON.stringify([`file:${id}`]));
  const replayed = await checkedTextOf(t.agentService.db, blockOf(id));
  expect(replayed.text).toContain(JSON.stringify(sized));
  expect(replayed.refs).toEqual([`file:${id}`]);

  for (const unmeasured of [PNG.subarray(0, 12), TURNED_HEIC]) {
    writeFileSync(askFilePathOf(id), unmeasured);
    // biome-ignore lint/performance/noAwaitInLoops: each reads the file just written.
    const { text } = await checkedTextOf(t.agentService.db, blockOf(id));
    expect(text).toBe(blockOf(id).trim());
  }
});

test("a failed turn lets the picture go", async () => {
  const id = await keptId();
  const entry = await saidOn(id);
  recordThreadEntryOutcome(t.agentService.db, entry, {
    answeredAt: clock().toISOString(),
    error: "made-up failure",
  });
  expect(refsOf(entry)).toBe("[]");
  expect(await statusOf(id)).toBe(404);
});

test("a picture in a work result still waiting to be told outlives its unclaimed day", async () => {
  const waiting = await keptId();
  let loose = "";
  await askedOf(t, "And another", async () => {
    const other = picture("other.png", Buffer.concat([PNG, Buffer.from("x")]));
    loose = idIn((await keep(main(), other)).content[0]?.text ?? "");
  });
  saveCursor(
    t.agentService.db,
    "work:1:ask_made_up",
    JSON.stringify({ card: { text: blockOf(waiting) } })
  );
  setSystemTime(new Date(clock().getTime() + 2 * DAY));
  sweepAskFiles(t.agentService.db);
  expect(existsSync(askFilePathOf(waiting))).toBe(true);
  expect(existsSync(askFilePathOf(loose))).toBe(false);
});

test("a delivered result lets go of a picture once the reply showing it is deleted; an undelivered one holds", async () => {
  const at = clock().toISOString();
  const records = {
    carded: { card: {}, deliveredAt: at },
    reported: { deliveredAt: at, result: {} },
    waiting: { card: {} },
  };
  const ids: Record<string, string> = {};
  for (const [name, record] of Object.entries(records)) {
    let id = "";
    await askedOf(t, `Make ${name}`, async () => {
      const made = picture(
        `${name}.png`,
        Buffer.concat([PNG, Buffer.from(name)])
      );
      id = idIn((await keep(main(), made)).content[0]?.text ?? "");
    });
    ids[name] = id;
    const reply = await saidOn(id);
    recordThreadEntryOutcome(t.agentService.db, reply, {
      answer: blockOf(id),
      answeredAt: at,
      refs: [`file:${id}`],
    });
    const words = blockOf(id);
    saveCursor(
      t.agentService.db,
      `work:${reply + 100}:ask_${name}`,
      JSON.stringify(
        "result" in record
          ? { ...record, result: { text: words } }
          : { ...record, card: { text: words } }
      )
    );
    blankThreadEntries(t.agentService.db, [reply], [], clock().toISOString());
  }
  sweepAskFiles(t.agentService.db);
  const kept = Object.fromEntries(
    Object.entries(ids).map(([name, id]) => [
      name,
      existsSync(askFilePathOf(id)),
    ])
  );
  expect(kept).toEqual({ carded: false, reported: false, waiting: true });
});

test("a held picture whose turn then fails is swept a day later", async () => {
  const id = await keptId();
  const entry = await saidOn(id);
  sweepAskFiles(t.agentService.db);
  recordThreadEntryOutcome(t.agentService.db, entry, {
    answeredAt: clock().toISOString(),
    error: "made-up failure",
  });
  setSystemTime(new Date(clock().getTime() + 2 * DAY));
  sweepAskFiles(t.agentService.db);
  expect(existsSync(askFilePathOf(id))).toBe(false);
});
