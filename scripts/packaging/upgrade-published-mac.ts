import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { reportLinesSince } from "../../apps/server/src/agent-service-reads/agent-service-read";
import { STORE_VERSION } from "../../apps/server/src/agent-service-reads/agent-service-shape";
import { DAY, realTime } from "../../apps/server/src/core/clock";
import { pairPhone, readGateway } from "../e2e/pair-fixture";
import { parseScriptArgs } from "../shared/script-cli";
import {
  answerOf,
  APP,
  assert,
  cleanUp,
  DATA,
  HELPER,
  installed,
  life,
  must,
  pidsOf,
  PUBLIC,
  quit,
  reportMac,
  say,
  setUp,
  show,
  STATE,
  statusOf,
  SUPPORT,
  tell,
  until,
  voicePid,
} from "./installed-mac";

// A person on a published version gets a new one, on a disposable runner only:
//   bun scripts/packaging/upgrade-published-mac.ts <the new Life-x.y.z.zip> <a published Life-x.y.z.zip>...
// Each published app is installed, set up, given settings, words, voice data and a paired phone, and swapped for the new
// one as Sparkle does when the owner accepts it at the Mac: Life quits, its voice jobs run on, the app is replaced and
// opened. The new one must convert everything, keep it, answer the same phone and stay up. Run it from the commit the new
// app was built from: its stores' versions are read here.
// Not shown: Sparkle's own download and checks (release.yml's check-mac-update.ts), a grant or a Keychain item.

const { positionals } = parseScriptArgs({
  allowPositionals: true,
  options: {},
  usage:
    "Usage: bun scripts/packaging/upgrade-published-mac.ts <new zip> <published zip>...",
});
const Zip = z.string().endsWith(".zip");
const target = Zip.parse(positionals[0]);
const published = z.array(Zip).min(1).parse(positionals.slice(1));

const SAID = "Made-up words of the upgrade check";
const LIMIT = "At most five new to-dos a day, made up";
const SETTINGS = join(STATE, "settings.json");
const AGENTS_DB = join(STATE, "agent-service/agent-service.sqlite");
const VOICE_DB = join(SUPPORT, "voice/archive.sqlite");
const MIGRATIONS = join(
  import.meta.dir,
  "../../packages/voice-db/src/migrations"
);
const PROTOCOL = "2026-07-28";
const META = {
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": {
    name: "Life for iPhone",
    version: "1",
  },
  "io.modelcontextprotocol/protocolVersion": PROTOCOL,
};
/** What a person changes, through the published version's own command; `isKept`: the new version still has it as it was. */
const CHANGES = [
  { isKept: true, key: "updateChecks", value: false },
  { isKept: true, key: "preferences.calendarReminderMinutes", value: 60 },
  { isKept: true, key: "messaging.agentReplies", value: true },
  // Kept by the voice server, in its own database.
  { isKept: true, key: "vocabulary", value: ["Quillon"] },
  { isKept: true, key: "agentService", value: true },
  { isKept: false, key: "preferences.minInterruptImpact", value: "low" },
  { isKept: false, key: "preferences.cardMaxHoldHours", value: 6 },
  { isKept: false, key: "preferences.autoAddDaily", said: LIMIT, value: 5 },
  {
    isKept: false,
    key: "openrouter.model",
    value: "~deepseek/deepseek-flash-latest",
  },
] as const;

const withDb = <T>(file: string, fn: (db: Database) => T) => {
  const db = new Database(file, { readwrite: true });
  try {
    db.run("pragma busy_timeout = 10000");
    return fn(db);
  } finally {
    db.close();
  }
};
const query = (file: string, sql: string, ...values: (number | string)[]) =>
  withDb(file, (db) => db.query(sql).values(...values));
const one = (file: string, sql: string) => query(file, sql)[0]?.[0];
const isServing = async () =>
  (await statusOf(`${PUBLIC}/mcp`, { body: "{}", method: "POST" }))?.status ===
  401;
const valueOf = (key: string) =>
  z
    .looseObject({ value: z.unknown() })
    .parse(JSON.parse(answerOf(["settings", "get", key]))).value;
const linesOf = (file: string) =>
  readFileSync(file, "utf8").split("\n").filter(Boolean);
/** The owner's own files, and each append-only file's lines. */
const readOwned = () =>
  new Map(
    ["truth", "memory"].flatMap((folder) =>
      readdirSync(join(DATA, folder), { recursive: true })
        .map((file) => join(DATA, folder, String(file)))
        .filter((file) => /\.(?:jsonl|md|yaml)$/u.test(file))
        .map((file) => [file, linesOf(file)] as const)
    )
  );

async function upgrade(zip: string, next: string) {
  // 1. The published version, set up and used.
  setUp(zip);
  const old = installed();
  const modern = old === "1.7.0";
  const checkReporting = () => {
    const off = z.literal(false);
    const saved = z.object({
      reporting: z.object({ setup: off, analytics: off, diagnostics: off }),
    });
    assert(
      saved.safeParse(JSON.parse(readFileSync(SETTINGS, "utf8"))).success,
      "the reporting refusals are missing"
    );
  };
  if (modern) checkReporting();
  must(["open", APP]);
  await until(`${old} to serve`, 240, isServing);
  await until("voice to answer", 180, voicePid);
  say(`${old} serves, with voice`);
  for (const change of CHANGES) {
    const { key, value } = change;
    if (modern && !change.isKept) continue;
    if (!modern && life(["settings", "get", key]).code !== 0) {
      say(`${old} has no setting ${key}`);
      continue;
    }
    answerOf([
      "settings",
      "set",
      key,
      JSON.stringify(value),
      "--said",
      "said" in change ? change.said : SAID,
      "--yes",
    ]);
  }
  answerOf(["instructions", "add", "--said", SAID, "--text", SAID]);
  const link = answerOf(["pair", "--link"]);
  const gateway = await until("the gateway's phone link", 60, () =>
    readGateway(link)
  );
  const phone = await pairPhone(link, gateway.addresses);
  await until(
    "the agents' store",
    120,
    () =>
      existsSync(AGENTS_DB) &&
      one(
        AGENTS_DB,
        "select count(*) from sqlite_master where name = 'thread_entry'"
      ) === 1
  );
  const at = realTime() - DAY;
  answerOf([
    "agent-service",
    "report-line",
    JSON.stringify({ line: SAID, source: "upgrade check" }),
  ]);
  query(
    VOICE_DB,
    "insert into transcription_jobs (id, admitted_at, audio_sha256, billable_seconds, created_at, prepared_duration_seconds, settings, settings_hash, updated_at) values ('made-up-job', ?, 'made-up', 1, ?, 1, '{}', 'made-up', ?)",
    at,
    at,
    at
  );
  query(
    VOICE_DB,
    "insert into turns (job_id, turn_index, start_at, end_at, language, text, words) values ('made-up-job', 0, ?, ?, 'en', ?, '[]')",
    at,
    at + 1000,
    SAID
  );
  await phone.close();
  say(`${old} holds settings, words, voice data and a paired phone`);

  const key = modern
    ? answerOf(["backup", "start", mkdtempSync(join(tmpdir(), "backup-"))])
    : undefined;
  const checkKey = () => {
    checkReporting();
    assert(
      key !== undefined &&
        key.length > 0 &&
        readFileSync(join(STATE, "backup.key")).equals(Buffer.from(key)),
      "the local backup key changed"
    );
  };
  if (modern) {
    checkKey();
    answerOf(["backup", "key-saved"]);
  }

  // 2. The new one in its place.
  await quit();
  // Voice can restart during setup and outlive the app. Sample it just before replacement.
  const oldVoice = await until("the old voice server", 60, voicePid);
  const was = {
    agents: String(one(AGENTS_DB, "pragma user_version")),
    migrations: String(
      one(VOICE_DB, "select count(*) from __drizzle_migrations")
    ),
    settings: readFileSync(SETTINGS, "utf8"),
  };
  const owned = readOwned();
  const aside = mkdtempSync(join(tmpdir(), "published-"));
  must(["mv", APP, aside]);
  must(["mv", join(next, "Life.app"), "/Applications"]);
  const version = installed();
  must(["open", APP]);
  say(`${old} is replaced by ${version}`);

  // 3. It converts, keeps and serves.
  await until(`${version} to serve`, 300, isServing);
  await until(
    "the agents' store to convert",
    180,
    () => one(AGENTS_DB, "pragma user_version") === STORE_VERSION
  );
  const voice = await until("the new voice server", 240, async () => {
    const pid = await voicePid();
    return pid === oldVoice ? undefined : pid;
  });
  say("it serves, with its own voice server");
  const expected = readdirSync(MIGRATIONS).filter((file) =>
    file.endsWith(".sql")
  ).length;
  assert(
    one(VOICE_DB, "select count(*) from __drizzle_migrations") === expected,
    "the voice database isn't converted"
  );
  for (const file of [AGENTS_DB, VOICE_DB]) {
    assert(one(file, "pragma integrity_check") === "ok", `${file} isn't whole`);
  }
  assert(
    withDb(AGENTS_DB, (db) => reportLinesSince(db, "")).filter(
      ({ line }) => line === SAID
    ).length === 1,
    "the agents' report line is gone"
  );
  assert(
    query(VOICE_DB, "select 1 from turns where text = ?", SAID).length === 1,
    "the spoken words are gone"
  );
  for (const { isKept, key, value } of CHANGES) {
    if (isKept) {
      assert(
        JSON.stringify(valueOf(key)) === JSON.stringify(value),
        `${key} is ${JSON.stringify(valueOf(key))} now`
      );
    }
  }
  const instructions = answerOf(["instructions", "list"]);
  assert(instructions.includes(SAID), "the instruction is gone");
  if (modern) {
    checkKey();
  } else {
    assert(
      readdirSync(STATE)
        .filter((name) => name.startsWith("settings.json.before-conversion-"))
        .some(
          (name) => readFileSync(join(STATE, name), "utf8") === was.settings
        ),
      "the settings weren't kept as they were before the conversion"
    );
    assert(
      readFileSync(join(DATA, "memory/instructions.jsonl"), "utf8").includes(
        LIMIT
      ),
      "the to-do limit's words are gone"
    );
  }
  for (const [file, lines] of owned) {
    assert(existsSync(file), `${file} is gone`);
    const now = linesOf(file);
    // A conversion may rewrite a line of the memory, never drop one; nothing touches what the owner wrote.
    assert(
      file.startsWith(join(DATA, "truth"))
        ? now.join("\n") === lines.join("\n")
        : now.length >= lines.length,
      `${file} changed`
    );
  }
  // A real answer, not a 401: a gateway that failed to start whole still refuses strangers.
  const { accessToken } = phone;
  await until("the same phone to get Life's status", 180, async () => {
    const answer = await statusOf(`${PUBLIC}/mcp`, {
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { _meta: META, arguments: {}, name: "read_life_status" },
      }),
      headers: {
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        "mcp-method": "tools/call",
        "mcp-name": "read_life_status",
        "mcp-protocol-version": PROTOCOL,
      },
      method: "POST",
    });
    return (
      answer?.status === 200 &&
      answer.text.includes('"result"') &&
      !answer.text.includes('"isError":true')
    );
  });
  answerOf(["admit"]);
  answerOf(["status"]);

  // 4. It stays up: a helper that keeps failing starts again and again.
  const helpers = async () => [
    await voicePid(),
    ...["gateway", "watch", "archive", "chat-sync", "agent-service"].map(
      (name) => pidsOf(`^${HELPER} ${name}`)[0]
    ),
  ];
  const up = await until("every helper to run", 240, async () => {
    const pids = await helpers();
    return pids.every((pid) => pid !== undefined) && pids;
  });
  assert(up[0] === voice, "the voice server started again");
  await Bun.sleep(90_000);
  const later = await helpers();
  assert(
    JSON.stringify(up) === JSON.stringify(later),
    `a helper started again: ${JSON.stringify(up)} then ${JSON.stringify(later)}`
  );
  if (modern) {
    const checkState = () => {
      checkKey();
      const saved = z.object({
        voice: z.object({ speechModelsConsent: z.literal(false) }),
      });
      assert(
        saved.safeParse(JSON.parse(readFileSync(SETTINGS, "utf8"))).success,
        "the explicit speech refusal is gone"
      );
    };
    answerOf([
      "settings",
      "set",
      "voice.speechModelsConsent",
      "false",
      "--said",
      SAID,
      "--yes",
    ]);
    checkState();
    await quit();
    must(["open", APP]);
    await until("Life to serve after restart", 240, isServing);
    await until("voice after restart", 180, voicePid);
    checkState();
  }
  say(
    `PASSED: ${old} to ${version}, agents' store ${was.agents} to ${STORE_VERSION}, voice ${was.migrations} to ${expected}, helpers ${JSON.stringify(up)}`
  );
}

let failed = 0;
for (const zip of published) {
  const next = mkdtempSync(join(tmpdir(), "new-"));
  must(["ditto", "-x", "-k", target, next]);
  try {
    await upgrade(zip, next);
  } catch (error) {
    failed += 1;
    tell(
      `FAILED from ${zip}: ${error instanceof Error ? error.message : String(error)}`
    );
    show(SETTINGS);
    reportMac();
  }
  await cleanUp();
}
// The phone's endpoint can keep the process alive.
process.exit(failed === 0 ? 0 : 1);
