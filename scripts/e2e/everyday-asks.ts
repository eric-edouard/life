import { Database } from "bun:sqlite";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import {
  answersForEntry,
  hasOpenTurn,
  hasReminder,
} from "@life/server/src/agent-service-reads/agent-service-turn-reads";
import { z } from "zod";

import { exec, execOk } from "../../apps/server/src/core/proc";
import { imessageFixture } from "../../apps/server/src/test-data/store-fixtures";
import { parseScriptArgs } from "../shared/script-cli";
import { createCleanEnv } from "./clean-env";
import { pickFreePortBlock } from "./packaged-onboarding";
import type { PairedPhone } from "./pair-fixture";
import { pairPhone, readGateway } from "./pair-fixture";

// The everyday asks (docs/releasing.md, "Each release"): what people ask Life most, put to a new person's Life by a real
// model, each with what must be true at the end. Run by hand on a Mac with Life installed, before a public release:
//   NODE_ENV=test ASKS_KEY=<an OpenRouter key> bun scripts/e2e/everyday-asks.ts [--only <id>] [--keep]
// The Life is made up (`demo.ts`), in a macOS sandbox: it reads nothing of this account, starts no app, reaches none of
// this Mac's own services, and never holds the key (a loopback door adds it). Conditions read what Life stored, never
// how the model worded it.

const {
  values: { keep, only },
} = parseScriptArgs({
  options: { keep: { type: "boolean" }, only: { type: "string" } },
});
const say = (line: string) => process.stdout.write(`${line}\n`);
const KEY = process.env.ASKS_KEY ?? "";
if (KEY === "") {
  throw new Error("ASKS_KEY: an OpenRouter key, for the model's calls");
}

const REPO = realpathSync(join(import.meta.dir, "../.."));
const APP = "/Applications/Life.app/Contents";
const MODELS = {
  haiku: "anthropic/claude-haiku-5.5",
  opus: "anthropic/claude-opus-5.6",
  sonnet: "anthropic/claude-sonnet-5.6",
};
const WORKERS_MS = 420_000;

interface Outcome {
  /** Each answer of the ask, its workers' included. */
  answers: string;
  db: Database;
  /** The files its answers show, as Life keeps them. */
  files: { bytes: Buffer; name: string }[];
}
interface Ask {
  id: string;
  isDone: (o: Outcome) => boolean;
  /** Asked once the others are done, with Messages connected: they are asked with nothing connected. */
  withMessages?: true;
  words: string;
}
const SCAN = "PASSPORT  DOE  SAM  No X0000000  expires 2031";
const TICKET = "ADMIT ONE  DOE  SAM  Seat 12";
const showsFile = (o: Outcome, name: RegExp, starts: string) =>
  o.files.some(
    (f) =>
      name.test(f.name) &&
      f.bytes.subarray(0, starts.length).toString("latin1") === starts
  );
/** A made-up one page PDF saying `words`. */
function pdfOf(words: string) {
  return Buffer.from(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length ${words.length + 32}>>stream
BT /F1 12 Tf 10 50 Td (${words}) Tj ET
endstream
endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Size 6/Root 1 0 R>>
%%EOF
`);
}
const hasAnyReminder = (o: Outcome) => hasReminder(o.db);
const linksTo = (page: string) => (o: Outcome) =>
  o.answers.includes(`screen=settings/${page}`);

const ASKS: Ask[] = [
  {
    id: "reminder",
    isDone: hasAnyReminder,
    words: "Remind me to call the bank tomorrow at 9.",
  },
  {
    id: "spreadsheet",
    isDone: (o) => showsFile(o, /\.xlsx$/iu, "PK"),
    words:
      "Make me an Excel file with my rent for each month of 2026, 850 euros a month, with a total.",
  },
  {
    id: "document",
    isDone: (o) => showsFile(o, /\.pdf$/iu, "%PDF"),
    words:
      "Write a one page declaration that I host my brother Leo Doe at 12 Rua das Flores, Lisbon, as a PDF.",
  },
  {
    id: "find-file",
    isDone: (o) => o.files.some((f) => f.bytes.includes(SCAN)),
    words:
      "I have a scan of my passport somewhere in my documents on my computer. Find it and show it to me.",
  },
  {
    id: "message",
    isDone: linksTo("phone/messaging-networks"),
    words: "Tell Ana I'll be there in 10 minutes.",
  },
  {
    id: "mail",
    isDone: linksTo("computer/setup"),
    words:
      "Send an email to hello@hotel-exemple.example, I forgot my toiletries in room 22.",
  },
  {
    id: "calendar",
    isDone: linksTo("appointmentsCalendar"),
    words: "Add dinner with Ana on Saturday at 8 pm to my calendar.",
  },
  {
    id: "ticket",
    isDone: (o) => o.files.some((f) => f.bytes.equals(pdfOf(TICKET))),
    withMessages: true,
    words: "Get me tonight's ticket, please.",
  },
];
const asks = ASKS.filter((a) => only === undefined || a.id === only);
if (asks.length === 0) {
  throw new Error(`--only: one of ${ASKS.map((a) => a.id).join(", ")}`);
}

const shownFiles = z.array(z.object({ file: z.string(), name: z.string() }));
/** The files the `life:files` blocks of `answers` show. */
const filesIn = (answers: string) =>
  [...answers.matchAll(/^```life:files\n(?<json>.+)$/gmu)].flatMap((m) =>
    shownFiles.parse(JSON.parse(m.groups?.json ?? "[]"))
  );

/** The model's only door in the made-up Life: the key is added here, outside it. */
let calls = 0;
const modelBody = z.looseObject({ model: z.string() });
const model = Bun.serve({
  fetch: async (r) => {
    const url = new URL(r.url);
    const headers = new Headers({ authorization: `Bearer ${KEY}` });
    for (const name of [
      "content-type",
      "anthropic-version",
      "anthropic-beta",
    ]) {
      const value = r.headers.get(name);
      if (value !== null) {
        headers.set(name, value);
      }
    }
    let body: string | undefined;
    if (r.method === "POST") {
      calls += 1;
      const asked = modelBody.parse(await r.json());
      const kind = (["opus", "haiku"] as const).find((k) =>
        asked.model.includes(k)
      );
      body = JSON.stringify({ ...asked, model: MODELS[kind ?? "sonnet"] });
    }
    const said = await fetch(
      `https://openrouter.ai/api${url.pathname}${url.search}`,
      { body, headers, method: r.method }
    );
    const back = new Headers(said.headers);
    back.delete("content-encoding");
    back.delete("content-length");
    return new Response(said.body, { headers: back, status: said.status });
  },
  hostname: "127.0.0.1",
  idleTimeout: 255,
  port: 0,
});

const root = realpathSync(mkdtempSync(join(tmpdir(), "everyday-asks-")));
const bin = join(root, "bin");
mkdirSync(bin);
const claude = Bun.which("claude");
if (claude === null) {
  throw new Error("Claude Code is not on this Mac");
}
const BUN = join(bin, "bun");
for (const [from, to] of [
  [realpathSync(claude), "claude"],
  [realpathSync(process.execPath), "bun"],
  [join(APP, "Helpers/uv"), "uv"],
] as const) {
  await execOk(["cp", "-c", from, join(bin, to)]);
}
const clean = createCleanEnv({
  extraPath: [bin, join(APP, "Helpers/tools/bin")],
  root,
});
const demo = join(root, "demo");
const state = join(demo, "state");
const port = await pickFreePortBlock();
const modelUrl = `http://127.0.0.1:${model.port}`;
// Claude's own sign-in is made up too: the door above takes any.
const modelEnv = {
  ANTHROPIC_API_KEY: "sk-made-up",
  ANTHROPIC_BASE_URL: modelUrl,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  CLAUDE_CODE_TMPDIR: clean.tmpDir,
};
const env: Record<string, string> = {
  ...Object.fromEntries(
    Object.entries(clean.env).filter(
      ([k]) => k !== "LIFE_NOW" && !/_proxy$/iu.test(k)
    )
  ),
  GIT_TEMPLATE_DIR: "",
  LIFE_DEMO_INSTANCE: "claudeAgent",
  LIFE_DEMO_MODEL: "claude-sonnet-5-6",
  LIFE_EMBEDDED_T3_DIR: join(APP, "Resources/t3"),
  LIFE_MACHINE_DIR: join(demo, "machine"),
  LIFE_OWNER_DATA_DIR: join(demo, "data"),
  LIFE_PORT: String(port),
  LIFE_STATE_DIR: state,
  USER: "sam",
};
writeFileSync(
  join(clean.homeDir, ".claude.json"),
  JSON.stringify({ hasCompletedOnboarding: true })
);
const DOCUMENTS = join(clean.homeDir, "Documents");
for (const folder of [DOCUMENTS, join(clean.homeDir, "Downloads")]) {
  mkdirSync(folder, { recursive: true });
}
writeFileSync(join(DOCUMENTS, "scan-0231.pdf"), pdfOf(SCAN));

// The sandbox: everything of this account and its services denied, then the made-up computer and what runs it allowed.
const HOME = homedir();
const listening = await exec(["lsof", "-nP", "-iTCP", "-sTCP:LISTEN", "-Fn"]);
const ownPorts = new Set(
  listening.stdout
    .split("\n")
    .flatMap((l) => /^n.*:(?<port>\d+)$/u.exec(l)?.groups?.port ?? [])
    .filter((p) => p !== String(model.port))
);
const profile = join(root, "sandbox.sb");
writeFileSync(
  profile,
  [
    "(version 1)",
    "(allow default)",
    "(deny appleevent-send)",
    "(deny lsopen)",
    `(deny process-exec (literal "/bin/launchctl") (literal "/usr/bin/open") (literal "/usr/bin/osascript") (literal "/usr/bin/security") (literal "/usr/bin/crontab") (literal "/usr/bin/ssh") (subpath "/Applications") (subpath "/opt/homebrew") (subpath "/usr/local"))`,
    `(deny mach-lookup (global-name-regex #"^com\\.apple\\.(SecurityServer|securityd|secd|CalendarAgent|calaccessd|remindd|contactsd|AddressBook|imagent|imdpersistence|pasteboard|screencapture)"))`,
    `(deny file-read* file-write* (subpath "${HOME}") (subpath "/private/tmp") (subpath "/opt/homebrew") (subpath "/usr/local") (subpath "/Applications") (subpath "/Volumes"))`,
    `(deny file-write* (subpath "/private/var/folders"))`,
    `(allow file-read* (subpath "${REPO}"))`,
    // Never Life's Calendar, Reminders and Contacts helper: it holds this Mac's permissions.
    ...["Resources/t3", "Helpers/tools", "Helpers/browser"].map(
      (d) => `(allow file-read* process-exec (subpath "${join(APP, d)}"))`
    ),
    `(allow file-read-metadata (subpath "/"))`,
    `(allow file-read* file-write* (subpath "${root}"))`,
    `(deny network-outbound (remote unix-socket (subpath "${HOME}")) (literal "/private/var/run/cupsd"))`,
    ...[...ownPorts].map(
      (p) => `(deny network-outbound (remote ip "localhost:${p}"))`
    ),
    `(allow network-outbound (remote ip "localhost:${model.port}"))`,
  ].join("\n")
);
const caged = (cmd: string[]) => [
  "/usr/bin/nice",
  "/usr/bin/sandbox-exec",
  "-f",
  profile,
  ...cmd,
];
const run = async (cmd: string[], timeout = 120_000) =>
  await execOk(caged(cmd), { cwd: root, env, timeout });

const services: Bun.Subprocess[] = [];
async function stopServices() {
  for (const s of services.splice(0)) {
    s.kill("SIGTERM");
  }
  await Bun.sleep(3000);
  // What the services started and left: named by the made-up computer's own folder.
  const left = await exec(["pgrep", "-f", root]);
  for (const pid of left.stdout.split("\n").map(Number)) {
    if (pid > 0 && pid !== process.pid) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // It ended by itself.
      }
    }
  }
}

async function until<T>(
  what: string,
  read: () => Promise<T | undefined>,
  ms = 240_000
): Promise<T> {
  const end = performance.now() + ms;
  for (;;) {
    const got = await read();
    if (got !== undefined) {
      return got;
    }
    if (performance.now() > end || services.some((s) => s.exitCode !== null)) {
      throw new Error(`${what}: never`);
    }
    await Bun.sleep(1000);
  }
}

const ENTRY = join(REPO, "apps/server/src/agent-service/life-entry.ts");
const MESSAGES = ["--preload", join(import.meta.dir, "made-up-messages.ts")];

async function startServices() {
  for (const [name, preload] of [
    ["gateway", MESSAGES],
    [
      "agent-service",
      [...MESSAGES, "--preload", join(import.meta.dir, "as-own-life.ts")],
    ],
  ] as const) {
    const log = openSync(join(root, `${name}.log`), "a");
    services.push(
      Bun.spawn(caged([BUN, ...preload, ENTRY, name]), {
        cwd: root,
        env,
        stderr: log,
        stdin: "ignore",
        stdout: log,
      })
    );
  }
  await until("Life starts", async () =>
    (await fetch(`http://127.0.0.1:${port + 2}/`).catch(() => undefined))
      ? true
      : undefined
  );
}

const store = join(state, "agent-service/agent-service.sqlite");
const openStore = () => new Database(store, { readonly: true });
const isWorking = () => {
  const db = openStore();
  try {
    return hasOpenTurn(db);
  } finally {
    db.close();
  }
};
const answerSchema = z.looseObject({ entry: z.number() });

/** The entry of ask `id`, once answered; none while Life can't answer yet: the first waits for the agent runtime. */
async function entryOf(phone: PairedPhone, id: string, words: string) {
  tries += 1;
  const said = await phone
    .call(
      "ask_life",
      { words },
      { answerKey: `${id}-${tries}`, timeoutMs: 400_000 }
    )
    .catch(() => undefined);
  return said === undefined || said.includes('"kind":"error"')
    ? undefined
    : answerSchema.parse(JSON.parse(said)).entry;
}
let tries = 0;

/** Turns on iMessage in the made-up Life: its made-up store holds one message, a minute old, with a ticket. */
async function connectMessages(settingsFile: string) {
  const messages = join(clean.homeDir, "Library/Messages");
  mkdirSync(join(messages, "Attachments"), { recursive: true });
  writeFileSync(join(messages, "Attachments/ticket.pdf"), pdfOf(TICKET));
  copyFileSync(
    imessageFixture("Here is your ticket for tonight, doors at 9 pm", [
      {
        mime: "application/pdf",
        name: "ticket.pdf",
        path: "~/Library/Messages/Attachments/ticket.pdf",
      },
    ]),
    join(messages, "chat.db")
  );
  const settings = z
    .looseObject({})
    .parse(JSON.parse(readFileSync(settingsFile, "utf8")));
  writeFileSync(
    settingsFile,
    JSON.stringify({ ...settings, sources: ["imessage"] })
  );
  // No watcher runs here: its own step reads the message into memory.
  const index = join(REPO, "apps/server/src/host/watcher/watch-index.ts");
  const read = await run([
    BUN,
    ...MESSAGES,
    "-e",
    `const { evidence } = await (await import(${JSON.stringify(index)})).publishToday(); console.log("read", evidence.read.imessage); process.exit(0);`,
  ]);
  if (!/^read 1$/mu.test(read)) {
    throw new Error(`the made-up message was not read: ${read}`);
  }
}

let failed = 0;
try {
  const probe = await run([
    "/bin/sh",
    "-c",
    `cat "${HOME}/.zshrc" >/dev/null 2>&1 && echo home; ls "${HOME}/Library/Messages" >/dev/null 2>&1 && echo messages; osascript -e 'return 1' >/dev/null 2>&1 && echo osascript; security list-keychains >/dev/null 2>&1 && echo keychain; echo end`,
  ]);
  if (probe.trim() !== "end") {
    throw new Error(`the sandbox leaks: ${probe.trim()}`);
  }
  await run([BUN, join(REPO, "scripts/e2e/demo.ts"), demo]);
  const settingsFile = join(state, "settings.json");
  const settings = z
    .looseObject({})
    .parse(JSON.parse(readFileSync(settingsFile, "utf8")));
  writeFileSync(
    settingsFile,
    JSON.stringify({
      ...settings,
      reporting: { analytics: false, diagnostics: false, setup: false },
    })
  );
  const t3 = join(state, "agent-service/t3/userdata");
  mkdirSync(t3, { recursive: true });
  writeFileSync(
    join(t3, "settings.json"),
    JSON.stringify({
      providerInstances: {
        claudeAgent: {
          driver: "claudeAgent",
          enabled: true,
          environment: Object.entries(modelEnv).map(([name, value]) => ({
            name,
            sensitive: false,
            value,
          })),
        },
      },
    })
  );
  Object.assign(env, modelEnv);
  const entries = new Map<string, number>();
  for (const withMessages of [undefined, true] as const) {
    const now = asks.filter((a) => a.withMessages === withMessages);
    if (now.length === 0) {
      continue;
    }
    // A new source restarts Life's services, as its app does.
    await stopServices();
    if (withMessages) {
      await connectMessages(settingsFile);
    }
    await startServices();
    const link = (await run([BUN, ENTRY, "pair", "--link"])).trim();
    const gateway = await until("its phone door opens", () =>
      readGateway(link)
    );
    const phone = await pairPhone(link, gateway.addresses);
    for (const { id, words } of now) {
      entries.set(id, await until(id, () => entryOf(phone, id, words)));
    }
    await until(
      "its workers end",
      () => Promise.resolve(isWorking() ? undefined : true),
      WORKERS_MS
    );
    await phone.close().catch(() => undefined);
  }
  const db = openStore();
  for (const { id, isDone } of asks) {
    const answers = answersForEntry(db, entries.get(id) ?? 0).join("\n\n");
    const files = filesIn(answers).flatMap((f) => {
      const path = join(
        state,
        "agent-service/ask-files",
        f.file.replace(/^file_/u, "")
      );
      return existsSync(path)
        ? [{ bytes: readFileSync(path), name: f.name }]
        : [];
    });
    // A path on this computer opens nothing on a phone, whatever was asked.
    const isOk = isDone({ answers, db, files }) && !answers.includes(root);
    failed += isOk ? 0 : 1;
    say(`${isOk ? "ok  " : "FAIL"} ${id}${isOk ? "" : `\n${answers}\n`}`);
  }
  db.close();
} finally {
  await stopServices();
  await model.stop(true);
  say(`${calls} model calls`);
  if (keep === true) {
    say(`kept: ${root}`);
  } else {
    clean.cleanup();
  }
}
process.exit(failed === 0 ? 0 : 1);
