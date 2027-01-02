import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

import { SOURCE_NAMES } from "../../apps/server/src/core/source-name";
import { takesFrom, TEST_FILE } from "./gate-source.test";

const listedTest = test.skipIf((process.env.LIFE_LISTED ?? "") === "");

const FROM = /\bfrom\s+"(\.{1,2}\/[^"]+)"/g;
const SPEC = /\bfrom\s+"([^"]+)"/g;
const REMINDERS_HELPER =
  /\b(?:exec|execOk|spawn|spawnSync)\s*\(\s*\[[^\]\n]+,\s*"reminders"\s*\]/;
const GOG = /"gog"/;
const GH = /"gh"/;
// A read's answer is parsed by `gogJson`, which runs `gogCall`: both name the kind first.
const GOG_KIND = (kind: string) =>
  new RegExp(`gog(?:Call|Json)(?:<\\w+>)?\\(\\s*"${kind}"`);
const GOG_TASKS = GOG_KIND("tasks");
const GOG_GMAIL = GOG_KIND("gmail");
const GOG_AUTH = GOG_KIND("auth");
const GOG_CONTACTS = GOG_KIND("contacts");
const MONEY = /\["money",/;
const MESSAGES_APP = /tell application "Messages"/;
const MAIL_APP = /tell application "Mail"/;
const IMESSAGE_CLI = /"--no-events"/;
const MATRIX_SEND = /\/send\/|\/media\/v3\/upload/;
const MATRIX_JOIN = /\/join\//;
const MATRIX_SYNC = /\/client\/v3\/sync\?/;
const STORE_COPY = /\.copy\(\)/;
const PATH_EDIT = /\.edit\(/;
const CHAT_ACT_CALLS = /\.(?:unreact|markRead|typing)\(/;
const PATH_UNSEND = /\.unsend\(/;
// A read of a send path's `send` (a source's `s.send.send`, destructured, by element, or the bubble loop's `path.send(`).
const PATH_SEND =
  /\.send\??\.send\b|\.send\??\.\[?\s*["'`]send["'`]\s*\]|\.send\[\s*["'`]send["'`]\s*\]|\{[^{}=]*\bsend\b[^{}=]*\}\s*=\s*[\w.?]+\.send\b|\bpath\.send\(/;
const BARE_IMPORTANCE = /importance\s*(?:[<>=!]=?=?)\s*\d|importance,\s*\d\)/;
const DIRECT_CLOCK = /Date\.now\(\)|new Date\(\)/;
const SECRET_COMPARE = /timingSafeEqual/;
const UTC_DAY = /toISOString\(\)\.slice\(0, ?10\)/;
// An ISO 8601 parser or formatter in Swift, unless it is a date-only one (`.year().month().day()` on its line).
const SWIFT_ISO_INSTANT =
  /ISO8601(?:FormatStyle|DateFormatter)\b(?!.*\.day\(\))/;
const KIT_SOURCES = "apps/ios/Kit/Sources";
const LINE_BREAK = /\r?\n/;
const AGENT_SERVICE_IMPORT = /from "[^"]*\/agent-service\//;
// `export function x` or `export const x = (…) =>`, async or generic included.
const EXPORTED_FUNCTION =
  /^export (?:async )?function (\w+)|^export const (\w+)\s*=\s*(?:async\s*)?(?:<[^>]*>\s*)?\(/gm;
const MODEL_SPAWN =
  /"claude",\s*"-p"|claudeProgram\(\),\s*"-p"|"codex",\s*"exec"|CODEX_BIN,\s*"exec"|"app-server"|@anthropic-ai\/claude-agent-sdk|\[\s*process\.execPath|\/chat\/completions|process\.env\.LIFE_FOUNDATION_MODEL/;
// Only OTA's exact launchd program arguments and the send guard's hook (T3's `toolHooks` argv) are known non-model Bun
// children; other Bun children stay guarded.
const KNOWN_BUN_CHILDREN: Record<string, RegExp> = {
  "apps/server/src/agent-service/runtimes/send-guard-env.ts":
    /\[\s*process\.execPath,\s*script\s*\]/g,
  "scripts/release/install-phone-ota.ts":
    /\[\s*process\.execPath,\s*"run",\s*scriptPath\s*\]/g,
};
const withoutKnownBunChildren = (among: Map<string, string>) =>
  new Map(
    [...among].map(([file, text]) => {
      const program = KNOWN_BUN_CHILDREN[file];
      return [file, program ? text.replaceAll(program, "[]") : text];
    })
  );
// A call's reads written by hand: a literal keyed by a source or `memory`.
const READS_LITERAL = new RegExp(
  `\\breads:\\s*\\{\\s*"?(${[...SOURCE_NAMES, "memory"].join("|")})"?\\s*:`
);
// Every file that calls a model (a spawn or a router's endpoint), in one list.
const MODEL_CALL_FILES = [
  "apps/server/src/models/providers/api-routes.ts",
  "apps/server/src/models/providers/claude.ts",
  "apps/server/src/models/providers/codex/codex.ts",
  "apps/server/src/models/providers/local-photo.ts",
  "apps/server/src/models/providers/mock-completion.ts",
  // The outside replay proxy permits the single chat path after checking the route.
  "scripts/evals/replay-outside.ts",
  // Replays a past turn in a sandbox, on a copy.
  "scripts/evals/replay-turns.ts",
];
// Files over 800 lines, each at its line count: 8 Nov 2026 debt audit (search.ts reached 1592 lines). Legacy total-line caps only shrink; a file leaves once it reaches 800 lines.
const CAPS: Record<string, number> = {};
const TOTAL_LINE_CAPS: Record<string, number> = {};
// Files with lines over 600 characters (8 Dec 2026 audit), each at its exact count, lowered as it shrinks; at 0 it leaves.
const LONG_LINES: Record<string, number> = {
  "apps/server/src/host/agents/change-registered-agent.ts": 1,
  "apps/server/src/memory/asks/needs.ts": 1,
  "scripts/bench/bench.ts": 1,
};

let code: Map<string, string> | undefined;
const codeOf = () => {
  code ??= new Map(
    repoFiles(
      LIFE_CODE_DIR,
      ["apps/server/src", "scripts", "apps/voice-server", "packages/voice-db"],
      [".ts"]
    ).map((f) => [f, readFileSync(join(LIFE_CODE_DIR, f), "utf-8")])
  );
  return code;
};
const codeUnder = (dir: string) =>
  [...codeOf()].filter(
    ([f]) => f.startsWith(`${dir}/`) && !f.endsWith(".test.ts")
  );
const texts = () => new Map(codeUnder("apps/server/src"));
const withScripts = () =>
  new Map([...codeUnder("apps/server/src"), ...codeUnder("scripts")]);

/** The files that can call any of `names` of a path ending in `module` (`takesFrom`). */
const importers = (names: string[], module: string, among = texts()) =>
  [...among]
    .filter(([f, text]) => takesFrom(f, text, module, names))
    .map(([f]) => f);
const running = (program: RegExp, among = texts()) =>
  [...among.keys()].filter((f) => program.test(among.get(f) ?? ""));

// 2 Nov 2026: the agent boards wrote his Reminders beside `changeTodoItem`, so the minute pass read each of their items back as
// his new to-do and the board added it again: 147 copies in 85 minutes. One writer: only `changeTodoItem` reaches a backend.
test("only changeTodoItem writes his to-do list: it alone imports the backend, only the backend imports its implementations, and only they run life-eventkit reminders or gog tasks", () => {
  // Every other export of it that can write: `todo-list-writers.test.ts`.
  expect(importers(["backend", "write"], "todo-list/backend")).toEqual([
    "apps/server/src/host/acts/change-todo-item.ts",
  ]);
  expect([
    ...importers(["reminders"], "apple-reminders"),
    ...importers(["google"], "google"),
  ]).toEqual([
    "apps/server/src/todo-list/backend.ts",
    "apps/server/src/todo-list/backend.ts",
  ]);
  expect(running(REMINDERS_HELPER)).toEqual([
    "apps/server/src/todo-list/apple-reminders.ts",
  ]);
  expect(running(GOG_TASKS)).toEqual(["apps/server/src/todo-list/google.ts"]);
  // His mail is sent only by Gmail through gog: a card's draft in one file, his nightly report to himself in another; the
  // archive's copy reads it (`--readonly`) in a third.
  expect(running(GOG_GMAIL).sort()).toEqual([
    "apps/server/src/sources/mail/gmail-copy.ts",
    "apps/server/src/sources/mail/gmail-send.ts",
    "apps/server/src/sources/mail/mail-nightly-report-send.ts",
  ]);
  // His sign-in and who is signed in: the one read in `core/gog.ts`, and the sign-in itself.
  expect(running(GOG_AUTH).sort()).toEqual([
    "apps/server/src/core/gog.ts",
    "apps/server/src/host/setup/connect-google.ts",
    "apps/server/src/host/setup/google-accounts.ts",
  ]);
  // Google Contacts: read in one file.
  expect(running(GOG_CONTACTS)).toEqual([
    "apps/server/src/sources/contacts/google-contacts.ts",
  ]);
  // Nothing else spawns gog: its name as a literal is in `core/gog.ts` alone.
  expect(running(GOG)).toEqual(["apps/server/src/core/gog.ts"]);
  // Nothing runs `gh`: GitHub left Life (his word of 30 Nov 2026).
  expect(running(GH)).toEqual([]);
});

// Life sends only a card's draft, on his answer to its outgoing option (.claude/rules/acts-and-sends.md): one path, from his answer to the bridge.
test("only his answer to a decision sends: answerSubmittedRequest alone calls sendDraft, which sends through a source's send path, and only matrixSend, the one Matrix send, is built by the sources", () => {
  expect(importers(["sendDraft"], "draft-send")).toEqual([
    "apps/server/src/memory/needs-owner/answer-submitted-request.ts",
  ]);
  // The entry's one production caller hands it the version his answer named and the card's as shown.
  const entryCallers = [...texts()].filter(
    ([f, t]) =>
      !f.includes("/test-support/") &&
      t.includes("await answerSubmittedRequest(")
  );
  expect(entryCallers.map(([f]) => f)).toEqual([
    "apps/server/src/memory/needs-owner/answer-owner-request.ts",
  ]);
  // The version his answer named (with the matter's closing steps it read); the write turn checks it against the stored card.
  expect(entryCallers[0]?.[1]).toMatch(
    /version: \{\s*closures: await readVersionClosuresOfCard\(ref\),\s*named: a\.cardVersion,\s*\}/
  );
  // Send on his ask (21 Dec 2026) and standing scheduled send (31 Dec 2026): the only other answers of a draft's
  // outgoing option, handed out by agent-tool-caller.ts alone and routed through answerWithResult in send-on-his-ask.ts alone.
  expect(
    importers(
      ["sendCardOnHisAsk", "sendCardOnStandingGrant"],
      "send-on-his-ask"
    )
  ).toEqual([
    "apps/server/src/agent-service/registered-agent-tools/agent-tool-caller.ts",
  ]);
  expect(
    [...texts()]
      .filter(
        ([f, t]) =>
          !f.endsWith(".test.ts") &&
          /"(?:ask|standing)"\s*\)/.test(t) &&
          t.includes("answerWithResult(")
      )
      .map(([f]) => f)
  ).toEqual(["apps/server/src/host/owner-requests/send-on-his-ask.ts"]);
  // Scheduled sends (31 Dec 2026): code-only tick firing of already-approved cards (`send-scheduled`), pinned to the tick alone.
  expect(
    importers(["fireDueScheduledSends", "sendScheduledCard"], "scheduled-sends")
  ).toEqual(["apps/server/src/agent-service/agent-service-cycle.ts"]);
  expect(importers(["matrixSend"], "matrix-send")).toEqual([
    "apps/server/src/sources/bridges/bridged.ts",
    "apps/server/src/sources/whatsapp/whatsapp-source.ts",
  ]);
  expect(running(MATRIX_SEND)).toEqual([
    "apps/server/src/sources/matrix/matrix-send.ts",
  ]);
  // A source's send is read only by the bubble loop: holding `enabledSources()` reaches no send.
  expect(running(PATH_SEND)).toEqual([
    "apps/server/src/memory/owner-requests/draft-send-parts.ts",
  ]);
  for (const reach of [
    "const got = await s.send.send(draft, txn);",
    "const { send } = s.send;",
    'await s.send["send"](draft, txn);',
    "const { block, send: go } = source.send;",
  ]) {
    expect(reach).toMatch(PATH_SEND);
  }
  expect("const block = await s.send.block();").not.toMatch(PATH_SEND);
  // The one join of a room: a card's send joins its one room; chat-sync the invited portals via matrix-service, behind the portal joins gate.
  expect(running(MATRIX_JOIN)).toEqual([
    "apps/server/src/sources/matrix/matrix-homeserver.ts",
  ]);
  expect(importers(["joinRoom"], "matrix-homeserver").sort()).toEqual([
    "apps/server/src/sources/matrix/matrix-send.ts",
    "apps/server/src/sources/matrix/matrix-service.ts",
  ]);
  expect(importers(["joinMatrixRoom"], "matrix-service")).toEqual([
    "apps/server/src/host/messaging/chat-sync.ts",
  ]);
  // The one `/sync`, read by chat-sync alone (through matrix-service).
  expect(running(MATRIX_SYNC)).toEqual([
    "apps/server/src/sources/matrix/matrix-homeserver.ts",
  ]);
  expect(importers(["readSync"], "matrix-homeserver")).toEqual([
    "apps/server/src/sources/matrix/matrix-service.ts",
  ]);
  expect(importers(["readMatrixSync"], "matrix-service")).toEqual([
    "apps/server/src/host/messaging/chat-sync.ts",
  ]);
  // Each other send is wired into its source's descriptor alone.
  expect(importers(["gmailSend"], "gmail-send")).toEqual([
    "apps/server/src/sources/mail/mail-sources.ts",
  ]);
  // The report goes by email from the night's one delivery alone.
  expect(importers(["mailNightlyReport"], "mail-nightly-report-send")).toEqual([
    "apps/server/src/host/outputs/report.ts",
  ]);
  expect(importers(["messagesAppSend"], "imessage-app")).toEqual([
    "apps/server/src/sources/imessage/imessage-source.ts",
  ]);
  expect(importers(["mailAppSend"], "mail-app-send")).toEqual([
    "apps/server/src/sources/mail/mail-sources.ts",
  ]);
  // The one send by the Mail app: only its script tells Mail anything, and only its send path runs it.
  expect(running(MAIL_APP)).toEqual([
    "apps/server/src/sources/mail/mail-app-send-script.ts",
  ]);
  expect(importers(["MAIL_APP_SEND_SCRIPT"], "mail-app-send-script")).toEqual([
    "apps/server/src/sources/mail/mail-app-send.ts",
  ]);
  // The one iMessage send: only imessage-app.ts tells Messages to send.
  expect(running(MESSAGES_APP)).toEqual([
    "apps/server/src/sources/imessage/imessage-app.ts",
  ]);
  // iMessage automation: only imessage-app-automation.ts runs imessage-cli, and only it downloads it.
  expect(running(IMESSAGE_CLI)).toEqual([
    "apps/server/src/sources/imessage/imessage-app-automation.ts",
  ]);
  expect(importers(["IMESSAGE_CLI"], "pinned")).toEqual([
    "apps/server/src/sources/imessage/imessage-app-automation.ts",
  ]);
});

// His acts on a message in a chat (spec 2026-12-08 §5.5): words leave only as a card's send, so a send path's `edit` is
// called by the card's send alone; removing his reaction, his receipt and his typing by his chat acts alone; an unsend
// by his Undo or his chat act. The to-do list's backend has its own `edit`.
test("a send path's edit, unreact, markRead, typing and unsend have only their known callers", () => {
  expect(running(PATH_EDIT).toSorted()).toEqual([
    "apps/server/src/memory/owner-requests/draft-send-parts.ts",
    "apps/server/src/todo-list/backend.ts",
  ]);
  expect(running(CHAT_ACT_CALLS)).toEqual([
    "apps/server/src/host/messaging/chat-acts.ts",
  ]);
  expect(running(PATH_UNSEND).toSorted()).toEqual([
    "apps/server/src/host/messaging/chat-acts.ts",
    "apps/server/src/memory/owner-requests/draft-unsend.ts",
  ]);
});

// One archiver (chat-sync-never-copies): only the archive process copies a store; chat-sync and a bubble ask it to.
test("only host/processes/archive.ts calls a store's copy()", () => {
  expect(running(STORE_COPY)).toEqual([
    "apps/server/src/host/processes/archive.ts",
  ]);
});

// Life no longer ships a built-in money CLI backend; payments backends live in owner-installed plugins.
test("no core file imports a built-in money backend or shells out to the money CLI directly", () => {
  expect(importers(["money"], "money")).toEqual([]);
  expect(running(MONEY)).toEqual([]);
});

// A name Life gave a voice (docs/glossary.md, "named by Life") shows only where someone reads: a name in a model's
// stored prose would come back as a fact. The doors are these, and nothing else reads the table.
test("Life's names on voices are read only through its doors, and no model's read turns them on", () => {
  expect(
    importers(
      [
        "lifeNameWords",
        "lifeNamesOfEpisodes",
        "lifeNamesOfTurns",
        "lifeNamesOfUnits",
        "namedByLife",
      ],
      "named-by-life"
    ).sort()
  ).toEqual([
    "apps/server/src/memory/lookups/words.ts",
    "apps/server/src/memory/reads/changes.ts",
    "apps/server/src/memory/reads/open-by-id.ts",
    "apps/server/src/memory/reads/read-day.ts",
    "apps/server/src/memory/reads/read-person-page.ts",
    "apps/server/src/memory/search/index-rows.ts",
    "apps/server/src/memory/search/search.ts",
  ]);
  expect(importers(["readLifeNamedTurns"], "life-named-turns")).toEqual([
    "apps/server/src/memory/search/index-writer.ts",
  ]);
  expect(running(/life_named_turns/).sort()).toEqual([
    "apps/server/src/memory/index/memory-store-schema.ts",
    "apps/server/src/memory/search/index-writer.ts",
    "apps/server/src/memory/search/named-by-life.ts",
  ]);
  expect(running(/withLifeNames/).sort()).toEqual([
    "apps/server/src/host/search/search-worker.ts",
    "apps/server/src/host/status/host-activity.ts",
    "apps/server/src/memory/lookups/words.ts",
    "apps/server/src/memory/reads/open-by-id.ts",
    "apps/server/src/memory/reads/read-day.ts",
    "apps/server/src/memory/search/search.ts",
  ]);
});

// A voice guess stays a guess (docs/glossary.md, "voice guess"): what acts on his word is pinned to its writers, so a
// file that reads or makes guesses (`voice-naming.ts`, `naming-context.ts`, `voice-guesses.ts`) can never be one of them:
// only the connector forwards a correction to the voice server, and only his word (the command, through
// `recordHisCorrection`; `correct_memory`, the connector and registered agents share one definition, through `correctByHisWord`;
// both check a next step's context), his answer to a check (`answer-owner-request.ts`) and a start's goal
// (`change-registered-agent.ts`) record one.
// Every write to the voice server goes through writeVoiceServer (logged, refused in a copy, VOICE_SERVER_WRITES):
// a new caller is a new write path and must be named here; the settings gate writes voice's settings.
test("writeVoiceServer has only its known importers", () => {
  expect(importers(["writeVoiceServer"], "voice-server-call")).toEqual([
    "apps/server/src/host/processes/voice-switches.ts",
    "apps/server/src/host/settings/settings-gate.ts",
    "apps/server/src/phone-push/voice-server-push.ts",
    "apps/server/src/voice-server/teach-owner-voice.ts",
    "apps/server/src/voice-server/voice-server-corrections.ts",
    "apps/server/src/voice-server/voice-server-speakers.ts",
  ]);
});

// His yes on whose voice is his: setup's helper command and his paired phone's "That was me" on a refused wake,
// refused to an agent (OWNER_WRITES).
test("confirmOwnerVoice has only the voice command and confirmed-wake", () => {
  expect(importers(["confirmOwnerVoice"], "teach-owner-voice")).toEqual([
    "apps/server/src/host/commands/voice-command.ts",
    "apps/server/src/host/watcher/spoken-ask/wake/confirmed-wake.ts",
  ]);
});

test("forward and recordCorrection have only their known importers", () => {
  expect(importers(["forward"], "voice-server-corrections")).toEqual([
    "apps/server/src/host/http/tools/memory-correction-tools.ts",
  ]);
  expect(importers(["recordCorrection"], "record-corrections")).toEqual([
    "apps/server/src/host/matters/correct-matter.ts",
    "apps/server/src/memory/delete-from-memory.ts",
    "apps/server/src/memory/needs-owner/answer-owner-request.ts",
  ]);
  expect(importers(["recordHisCorrection"], "correct-matter")).toEqual([
    "apps/server/src/host/commands/memory-command.ts",
  ]);
  expect(importers(["correctByHisWord"], "correct-matter")).toEqual([
    "apps/server/src/host/http/tools/memory-correction-tools.ts",
  ]);
});

// His instructions come in one way (`applyInstruction`, re-exported through `matter-direct`), so a mode or a `suppress`
// reaches the open matters from any door: the connector's and the main session's `apply_owner_instruction` (one
// definition) and `bun life instructions`.
test("case instruction-out-reaches-open-matters-from-every-door: appendOwnerInstruction stays inside applyInstruction, which every door calls", () => {
  expect(importers(["appendOwnerInstruction"], "apply-instruction")).toEqual(
    []
  );
  expect(importers(["applyInstruction"], "apply-instruction")).toEqual([
    "apps/server/src/memory/matters/matter-direct.ts",
  ]);
  expect(importers(["applyInstruction"], "matter-direct")).toEqual([
    "apps/server/src/host/commands/instructions-command.ts",
    "apps/server/src/host/http/tools/instruction-tools.ts",
  ]);
});

// His settings change one way (`changeSetting`, `host/settings/settings-gate.ts`): it alone of his doors writes settings.json; the
// rest that do are Life's own state (a backup's place, a bridge's source, the tunnel's address).
test("his settings have one writer: setSettings is imported by the gate and the known seeds and state writers only", () => {
  expect(
    importers(["setSettings"], "settings")
      .filter((f) => !f.includes("/test-"))
      .toSorted()
  ).toEqual([
    "apps/server/src/host/backups/backup.ts",
    "apps/server/src/host/bridges/bridges.ts",
    "apps/server/src/host/http/web-address.ts",
    "apps/server/src/host/settings/settings-gate.ts",
    "apps/server/src/host/setup/setup-reporting.ts",
    "apps/server/src/host/site-sign-in/sign-in-by-his-word.ts",
    "apps/server/src/host/watcher/watch-jobs.ts",
  ]);
  expect(
    importers(["changeSetting", "changeSettingOf"], "settings-gate").toSorted()
  ).toEqual([
    "apps/server/src/host/commands/memory-command.ts",
    "apps/server/src/host/commands/root-commands.ts",
    "apps/server/src/host/commands/settings-command.ts",
    "apps/server/src/host/http/live-voice-routes.ts",
    "apps/server/src/host/http/mac-overview-routes.ts",
    "apps/server/src/host/http/status-reads.ts",
    "apps/server/src/host/http/tools/setting-tools.ts",
    "apps/server/src/host/owner-requests/answer-result.ts",
    "apps/server/src/host/settings/satellite-disconnect.ts",
    "apps/server/src/host/setup/connect-google.ts",
    "apps/server/src/host/setup/google-accounts.ts",
    "apps/server/src/host/setup/setup-languages.ts",
    "apps/server/src/host/status/overview-controls.ts",
    "apps/server/src/host/windows/connect-whatsapp.ts",
  ]);
});

/** The `file:line`s of server code (and voice's, with `voice`) matching `pattern`, outside the files in `except`. */
const linesMatching = (
  pattern: RegExp,
  except: string[],
  voice = false,
  among = texts()
) =>
  [
    ...among,
    ...(voice
      ? ["apps/voice-server", "packages/voice-db", "scripts/voice"].flatMap(
          codeUnder
        )
      : []),
  ].flatMap(([f, text]) =>
    except.includes(f)
      ? []
      : text
          .split("\n")
          .flatMap((l, i) => (pattern.test(l) ? [`${f}:${i + 1}`] : []))
  );

// 8 Nov 2026: three bare 3s decided "what must not be missed" apart. A threshold is named once, in records/unit.ts.
test("no importance is compared with or capped at a bare number: KEEP_AT, SEARCHABLE_AT, TOP_AT", () => {
  expect(linesMatching(BARE_IMPORTANCE, [])).toEqual([]);
});

// 3 Dec 2026: a token check compared character lengths before `timingSafeEqual`, and threw on a multi-byte token.
test("a secret is compared only through sameSecret(), in core/hash.ts", () => {
  expect(
    linesMatching(
      SECRET_COMPARE,
      ["apps/server/src/core/hash.ts"],
      true,
      withScripts()
    )
  ).toEqual([]);
});

// docs/helpers.md: now is `clock()`, in voice too (78 direct reads until 8 Nov 2026).
test("now is read only through clock()", () => {
  expect(
    linesMatching(DIRECT_CLOCK, ["apps/server/src/core/clock.ts"], true)
  ).toEqual([]);
});

// The matter log's folds read the records' own instants from one source, `recordInstantsNow`: a writer folding with
// other instants than its readers writes lines every read refuses (`instantOf` is for tests alone).
const INSTANTS_AT: Record<string, number> = {
  foldMatterEvents: 2,
  projectMatterEvents: 1,
  projectMatterLog: 1,
};
const MATTER_FOLD_CALL =
  /(?<!function )\b(projectMatterLog|projectMatterEvents|foldMatterEvents|appendMatterEvent)\(/g;
const INSTANT_OF = /\binstantOf\b/;
// What an instants argument may be: left out, or the one source passed on.
const RECORD_INSTANTS = new Set([
  "",
  "undefined",
  "instants",
  "recordInstantsNow()",
]);
/** The top-level arguments of the call whose `(` ends at `from`, to its matching `)`. */
const argsAt = (text: string, from: number) => {
  const args = [""];
  let depth = 1;
  for (const c of text.slice(from)) {
    if ("([{".includes(c)) {
      depth += 1;
    } else if (")]}".includes(c)) {
      depth -= 1;
    }
    if (depth === 0) {
      break;
    }
    if (depth === 1 && c === ",") {
      args.push("");
    } else {
      args[args.length - 1] += c;
    }
  }
  return args.map((a) => a.trim());
};
const matterInstantOverridesOf = (text: string): string[] =>
  [...text.matchAll(MATTER_FOLD_CALL)].flatMap((m) => {
    const args = argsAt(text, m.index + m[0].length);
    const at = INSTANTS_AT[m[1] as string];
    const isOther =
      at === undefined
        ? args.some((a) => INSTANT_OF.test(a))
        : !RECORD_INSTANTS.has(args[at] ?? "");
    return isOther ? [`${m[0]}${args.join(", ")})`] : [];
  });
test("matter-fold-instant-gate: every fold in production reads its instants from recordInstantsNow", () => {
  const overrides = [...texts()].flatMap(([f, t]) =>
    matterInstantOverridesOf(t).map((m) => `${f}: ${m}`)
  );
  expect(overrides).toStrictEqual([]);
  expect(
    matterInstantOverridesOf("projectMatterLog(log,x); projectMatterLog(log)")
  ).toStrictEqual(["projectMatterLog(log, x)"]);
});
// A calendar day is `localDate`, `dayNow` or `daysBefore`; a tripwire (`iso(…).slice` slips by).
test("no calendar day is cut from a UTC instant", () => {
  expect(
    linesMatching(UTC_DAY, [
      "apps/server/src/core/clock.ts",
      // A birthday's date, not a day of his.
      "apps/server/src/memory/people/details.ts",
    ])
  ).toEqual([]);
});

// #2616: Appointment kept its own instant parser beside `Date(wire:)`; every wire instant goes through Wire/WireDates.
test("the phone's Kit reads and writes wire instants only through Wire/WireDates.swift", () => {
  const kit = new Map(
    repoFiles(
      LIFE_CODE_DIR,
      [KIT_SOURCES, "apps/ios/LifeWire/Sources"],
      [".swift"]
    ).map((f) => [f, readFileSync(join(LIFE_CODE_DIR, f), "utf-8")] as const)
  );
  expect(kit.size).toBeGreaterThan(0);
  expect(
    linesMatching(
      SWIFT_ISO_INSTANT,
      ["apps/ios/LifeWire/Sources/Wire/WireDates.swift"],
      false,
      kit
    )
  ).toEqual([]);
});

listedTest(
  "a file over 800 lines never grows: its cap in CAPS is its length, lowered as it shrinks",
  () => {
    // Its exact length (all lines), so a cap is never left above the file; under 800, it leaves CAPS.
    const over = Object.keys(CAPS).map((path) => {
      const lines = readFileSync(join(LIFE_CODE_DIR, path), "utf-8")
        .trimEnd()
        .split(LINE_BREAK).length;
      return [path, lines, lines > 800];
    });
    expect(over).toEqual(
      Object.entries(CAPS).map(([path, cap]) => [path, cap, true])
    );
    // Guard total lines (including blanks/comments) on every other server production file, script, voice file and Swift
    // file: none may silently drift past 800.
    const totalCapEntries = Object.keys(TOTAL_LINE_CAPS).map((path) => {
      const lines = readFileSync(join(LIFE_CODE_DIR, path), "utf-8")
        .trimEnd()
        .split(LINE_BREAK).length;
      return [path, lines, lines > 800];
    });
    expect(totalCapEntries).toEqual(
      Object.entries(TOTAL_LINE_CAPS).map(([path, cap]) => [path, cap, true])
    );
    // Beyond `codeOf`: Swift, Kotlin and Python anywhere in apps/, the designs app and Windows' setup page.
    const others = [
      ...repoFiles(LIFE_CODE_DIR, ["apps"], [".swift", ".kt", ".py"]),
      ...repoFiles(
        LIFE_CODE_DIR,
        ["apps/design", "apps/server/src/host/windows/setup"],
        [".ts", ".tsx", ".js"]
      ),
    ].map((f) => [f, readFileSync(join(LIFE_CODE_DIR, f), "utf-8")] as const);
    const uncappedOver = [
      ...[...codeOf()].filter(
        ([f]) => !(f.startsWith("apps/server/src/") && f.endsWith(".test.ts"))
      ),
      ...others,
    ]
      .filter(([f]) => !(f in CAPS || f in TOTAL_LINE_CAPS))
      .flatMap(([f, text]) => {
        const lines = text.trimEnd().split(LINE_BREAK).length;
        return lines > 800 ? [`${f}:${lines}`] : [];
      });
    expect(uncappedOver).toEqual([]);
  }
);

listedTest(
  "no line over 600 characters: LONG_LINES holds each older file's ceiling",
  () => {
    const over = repoFiles(
      LIFE_CODE_DIR,
      ["apps", "scripts", "packages"],
      [".ts"]
    ).flatMap((f) => {
      const n = readFileSync(join(LIFE_CODE_DIR, f), "utf-8")
        .split(LINE_BREAK)
        .filter((line) => line.length > 600).length;
      const cap = LONG_LINES[f] ?? 0;
      return n > cap ? [`${f}: ${n} > ${cap}`] : [];
    });
    expect(over).toEqual([]);
  }
);
// The agent service is the top layer (.claude/rules/one-way.md): nothing of Life imports it, so the night, the watcher and the connector run the same with it stopped (the agent service spec's W19). Fallow's zones cover the server; this covers the scripts too.
const AGENT_SERVICE = "agent-service";
/** The turn replay harness runs the agent service's own tools and packets on a sealed copy, so only these files may import it (the owner's yes of 2 Jan 2027). */
const TURN_REPLAY_FILES = new Set([
  "scripts/evals/replay-turns.ts",
  "scripts/evals/turn-replay-mcp.test.ts",
  "scripts/evals/turn-replay-mcp.ts",
]);
const outsideAgentServiceImportersOf = (files: Iterable<[string, string]>) =>
  [...files]
    .filter(
      ([f, text]) =>
        (f.startsWith("apps/server/src/") || f.startsWith("scripts/")) &&
        !f.startsWith("apps/server/src/agent-service/") &&
        !TURN_REPLAY_FILES.has(f) &&
        AGENT_SERVICE_IMPORT.test(text)
    )
    .map(([f]) => f);
test("nothing outside the agent service imports it", () => {
  // The inverse edge, made up: the store's zone importing the agent service is reported; the agent service importing its store is not.
  expect(
    outsideAgentServiceImportersOf([
      [
        "apps/server/src/agent-service-reads/x.ts",
        `import { openAgentServiceStore } from "../${AGENT_SERVICE}/store/agent-service-writes";`,
      ],
      [
        "apps/server/src/agent-service/wakes/x.ts",
        'import { readCursor } from "../../agent-service-reads/agent-service-read";',
      ],
    ])
  ).toEqual(["apps/server/src/agent-service-reads/x.ts"]);
  expect(outsideAgentServiceImportersOf(codeOf())).toEqual([]);
});

// Claude Code runs a copy of the plugin (`~/.claude/plugins/cache/life/life/<version>/`), so it imports nothing outside its
// folder, and neither the server nor scripts import from the plugin.
test("the Claude plugin is self-contained, and the server imports nothing from it", () => {
  const Plugin = "apps/claude-plugin";
  const outside = repoFiles(LIFE_CODE_DIR, [Plugin], [".ts"]).flatMap((f) =>
    [...readFileSync(join(LIFE_CODE_DIR, f), "utf-8").matchAll(SPEC)]
      .map(([, spec = ""]) =>
        spec.startsWith(".") ? join(dirname(f), spec) : spec
      )
      .filter((to) => !to.startsWith(`${Plugin}/`))
      .map((to) => `${f} → ${to}`)
  );
  expect(outside).toEqual([]);
  const intoPlugin = [...codeUnder("apps/server/src"), ...codeUnder("scripts")]
    .flatMap(([f, text]) =>
      [...text.matchAll(FROM)].map(([, spec = ""]) => join(dirname(f), spec))
    )
    .filter((to) => to.startsWith(`${Plugin}/`));
  expect(new Set(intoPlugin)).toEqual(new Set());
});

// Test code never sits in a production folder (8 Dec 2026 architecture audit, theme 7): fixtures, fakes and harnesses
// live in test-data/, the agent service's own fakes in agent-service/test-support/, and no production file imports either.
const TEST_CODE_NAME =
  /^(?:test|fake)-|-(?:test|fake)-|-(?:fixtures?|harness)\.ts$/;
const TEST_CODE_DIR =
  /^apps\/server\/src\/(?:test-data|agent-service\/test-support)\//;
const TEST_CODE_IMPORT = /from\s+"[^"]*\/(?:test-data|test-support)\//;
test("test fixtures, fakes and harnesses live in test-data/ or agent-service/test-support/, and no production file imports them", () => {
  const production = [...texts()].filter(([f]) => !TEST_CODE_DIR.test(f));
  expect(
    production
      .filter(
        ([f, text]) =>
          TEST_CODE_NAME.test(basename(f)) || TEST_CODE_IMPORT.test(text)
      )
      .map(([f]) => f)
  ).toEqual([]);
});

// A fixture loaded outside `bun test` points at his live folders (10 Dec 2026: a fixture run through `bun -e` overwrote a
// bridge's config): each one's first statement imports the guard that refuses to load unless NODE_ENV=test.
// record-fixtures.ts holds pure records the demo script reads.
const GUARD_FIRST = /^import "(?:\.\.?\/)+(?:test-data\/)?only-in-tests";/;
const UNGUARDED = new Set([
  "apps/server/src/test-data/only-in-tests.ts",
  "apps/server/src/test-data/record-fixtures.ts",
]);
test("fixture-outside-tests-refused: every fixture and fake imports only-in-tests first", () => {
  expect(
    [...texts()]
      .filter(
        ([f, text]) =>
          TEST_CODE_DIR.test(f) &&
          !f.endsWith(".test.ts") &&
          !UNGUARDED.has(f) &&
          !GUARD_FIRST.test(text)
      )
      .map(([f]) => f)
  ).toEqual([]);
});

test("no two of the server's files share a name, a capability's contract.ts and backend.ts aside", () => {
  const names = [...texts().keys()]
    .map((f) => basename(f))
    .filter((n) => n !== "contract.ts" && n !== "backend.ts");
  expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
});

// One concept, one name (AGENTS.md): two different `spendingStopOf` exports slipped past until review (#2026).
test("no two of the server's files export a function of the same name", () => {
  const names = [...texts()].flatMap(([, text]) => [
    ...new Set([...text.matchAll(EXPORTED_FUNCTION)].map((m) => m[1] ?? m[2])),
  ]);
  expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
});

// askOnce requires reads from readsOf, so each memory call names its inputs.
test("every model call is made in a known file, and every memory call goes through askOnce with reads made by readsOf", () => {
  // A test harness holds the whole module to stub it.
  expect(
    importers(["askOnce"], "llm", withScripts())
      .filter((f) => !TEST_FILE.test(f))
      .toSorted()
  ).toEqual([
    "apps/server/src/memory/runs/run.ts",
    "apps/server/src/memory/runs/tally.ts",
    "apps/server/src/models/describer.ts",
    "scripts/evals/compare-observer-prompts.ts",
    "scripts/evals/prompt-versions.ts",
  ]);
  expect(
    importers(["askRoutes", "ROUTERS"], "api-routes", withScripts())
  ).toEqual([
    "apps/server/src/models/providers/api-engines.ts",
    "apps/server/src/models/voice-model-call.ts",
  ]);
  expect(importers(["startDescriber"], "describer", withScripts())).toEqual([
    "apps/server/src/host/watcher/describe-photos.ts",
  ]);
  expect(
    running(MODEL_SPAWN, withoutKnownBunChildren(withScripts())).toSorted()
  ).toEqual(MODEL_CALL_FILES);
  expect(
    linesMatching(
      READS_LITERAL,
      ["apps/server/src/memory/runs/run.ts"],
      false,
      withScripts()
    )
  ).toEqual([]);
});

// A relay deploys alone (each one's Dockerfile builds from its own folder and a lockfile of its own), so no file in
// apps/push-relay or apps/web-relay imports outside its folder: no `../` out of it, no `@life/` package, only node, bun
// and the npm packages its image installs.
const RELAY_FOLDERS = ["apps/push-relay", "apps/web-relay"];
const IMPORT_SPEC = /\b(?:from|import)\s*\(?\s*"([^"]+)"/g;
const importsOutsideItsRelayOf = (file: string, text: string) => {
  const folder = RELAY_FOLDERS.find((f) => file.startsWith(`${f}/`));
  return [...text.matchAll(IMPORT_SPEC)].flatMap(([, spec = ""]) =>
    spec.startsWith("@life/") ||
    (spec.startsWith(".") &&
      !join(dirname(file), spec).startsWith(`${folder}/`))
      ? [`${file} imports ${spec}`]
      : []
  );
};
test("a relay's files import nothing outside its own folder", () => {
  const files = repoFiles(LIFE_CODE_DIR, RELAY_FOLDERS, [".ts"]);
  expect(files.length).toBeGreaterThan(0);
  expect(
    files.flatMap((f) =>
      importsOutsideItsRelayOf(f, readFileSync(join(LIFE_CODE_DIR, f), "utf-8"))
    )
  ).toEqual([]);
  // The rule itself: an import out of the folder, or of a workspace package, is caught; one inside it is not.
  expect(
    importsOutsideItsRelayOf(
      "apps/push-relay/made-up.ts",
      'import { clock } from "../../server/src/core/clock";\nimport { x } from "@life/server/src/core/push";\nimport { y } from "./push";\nimport { z } from "zod";\nimport { w } from "node:crypto";'
    )
  ).toEqual([
    "apps/push-relay/made-up.ts imports ../../server/src/core/clock",
    "apps/push-relay/made-up.ts imports @life/server/src/core/push",
  ]);
  expect(
    importsOutsideItsRelayOf(
      "apps/web-relay/test-support/made-up.ts",
      'import { r } from "../relay";\nimport "../../push-relay/push";'
    )
  ).toEqual([
    "apps/web-relay/test-support/made-up.ts imports ../../push-relay/push",
  ]);
});

// Data cascades from raw to Life's readings, never back (prompts audit R4): a day-time matter writer never imports a
// reader of what the night summarizes from its own output (situations, pages, personas, histories, day records). The
// observer is shown his `truth/` project entries, never the project situation it feeds.
const SUMMARY_READERS = new Set([
  "communication-style-read",
  "communication-styles",
  "style-samples",
  "style-targets",
  "style-wants",
  "conversation-summaries",
  "day-records",
  "histories",
  "matter-situations",
  "pages",
  "personas",
  "project-situations",
  "read-area-page",
  "read-person-page",
  "situation-parts",
  "situations",
]);
const DAY_WRITERS = [
  "matter-arrival",
  "matter-candidates",
  "matter-observer",
  "matter-observer-actions",
  "matter-reread",
  "matter-sweep",
  "owner-step-look",
];
test("case observer-reads-project-entry: no day-time matter writer imports a reader of the night's summaries", () => {
  const all = texts();
  expect(
    DAY_WRITERS.flatMap((w) => {
      const text = all.get(
        `apps/server/src/memory/${w === "matter-candidates" ? "matters" : "observer"}/${w}.ts`
      );
      if (text === undefined) {
        return [`${w} is missing`];
      }
      return [...text.matchAll(FROM)]
        .map((m) => basename(m[1] ?? ""))
        .filter((to) => SUMMARY_READERS.has(to))
        .map((to) => `${w} imports ${to}`);
    })
  ).toEqual([]);
});

// #2678: stored instants may carry any offset, so string order is wrong (.claude/rules/one-way.md); use `byInstant` in
// `core/clock.ts`. Pre-existing sites are ratcheted at their current count so no new site can be added.
const INSTANT_STRING_COMPARE =
  /\.at\.localeCompare\(|\.map\(\s*(?:\([^)]*\)|[A-Za-z_$]\w*)\s*=>\s*[A-Za-z_$][\w.?]*\.at\s*\)\.(?:sort|toSorted)\(\s*\)/;
const INSTANT_STRING_COMPARE_CEILING: Record<string, number> = {
  "apps/server/src/host/agents/action-log.ts": 2,
  "apps/server/src/host/commands/archive-command.ts": 1,
  "apps/server/src/host/life-thread/first-message.ts": 1,
  "apps/server/src/host/life-thread/life-thread.ts": 1,
  "apps/server/src/memory/communication-styles/style-samples.ts": 2,
  "apps/server/src/memory/intake/voice-naming-on-arrival.ts": 1,
  "apps/server/src/memory/lookups/chat-events.ts": 3,
  "apps/server/src/memory/lookups/open-items.ts": 1,
  "apps/server/src/memory/matters/instructions.ts": 1,
  "apps/server/src/memory/matters/matter-briefing-input.ts": 1,
  "apps/server/src/memory/matters/matter-steps.ts": 1,
  "apps/server/src/memory/matters/matters.ts": 1,
  "apps/server/src/memory/needs-owner/your-move.ts": 1,
  "apps/server/src/memory/observations/extract.ts": 1,
  "apps/server/src/memory/owner-requests/draft-ask.ts": 2,
  "apps/server/src/memory/owner-requests/draft-send.ts": 1,
  "apps/server/src/memory/pages/pages.ts": 1,
  "apps/server/src/memory/pages/situations.ts": 1,
  "apps/server/src/memory/people/conversation-summaries.ts": 4,
  "apps/server/src/memory/people/exchanges.ts": 1,
  "apps/server/src/memory/people/naming-context.ts": 3,
  "apps/server/src/memory/people/read-replies.ts": 1,
  "apps/server/src/memory/reads/person-now.ts": 1,
  "apps/server/src/memory/reads/screen-blocks.ts": 1,
  "apps/server/src/memory/runs/run-log.ts": 1,
  "apps/server/src/memory/search/chat-hits.ts": 1,
  "apps/server/src/memory/units/activity-days.ts": 3,
  "apps/server/src/memory/units/agent-source.ts": 1,
  "apps/server/src/memory/units/build-units.ts": 2,
  "apps/server/src/memory/units/passage-writer.ts": 4,
  "apps/server/src/memory/units/passages.ts": 1,
  "apps/server/src/memory/units/told-life.ts": 1,
  "apps/server/src/personal/persona-sampling.ts": 1,
  "apps/server/src/sources/archive/archived.ts": 1,
  "apps/server/src/sources/assistants/assistants.ts": 1,
  "apps/server/src/sources/health/apple-health.ts": 1,
  "apps/server/src/sources/imessage/imessage-chats.ts": 1,
  "apps/server/src/sources/screen/screen.ts": 4,
  "apps/server/src/sources/shared/chat-reads.ts": 1,
  "apps/server/src/sources/whatsapp/whatsapp-reactions.ts": 1,
  "apps/server/src/test-data/messaging-fake.ts": 2,
};
test("no new string comparison of stored instants (.at.localeCompare or .map(x => x.at).sort())", () => {
  expect("a.at.localeCompare(b.at)").toMatch(INSTANT_STRING_COMPARE);
  expect("items.map((x) => x.at).sort()").toMatch(INSTANT_STRING_COMPARE);
  expect("a.day.localeCompare(b.day)").not.toMatch(INSTANT_STRING_COMPARE);
  const over = [...texts()].flatMap(([f, text]) => {
    const n = text
      .split("\n")
      .filter((l) => INSTANT_STRING_COMPARE.test(l)).length;
    const cap = INSTANT_STRING_COMPARE_CEILING[f] ?? 0;
    return n > cap ? [`${f}: ${n} > ${cap}`] : [];
  });
  expect(over).toEqual([]);
});

// #2609: slicing any stored ISO instant with `.slice(0, 10)` cuts a UTC day even when `.toISOString()` happened in
// another file. Pre-existing sites are ratcheted at their exact current count with zero slack.
const SLICE_DAY = /\.slice\(0,\s*10\)/;
const SLICE_DAY_CEILING: Record<string, number> = {
  "apps/server/src/agent-service-reads/reminder-words.ts": 1,
  "apps/server/src/agent-service/main-session/change-reminder.ts": 1,
  "apps/server/src/agent-service/test-support/test-agent-service.ts": 1,
  "apps/server/src/agent-service/wakes/arrival-route.ts": 1,
  "apps/server/src/agent-service/wakes/meaning-hits-poll.ts": 1,
  "apps/server/src/core/clock.ts": 2,
  "apps/server/src/core/log.ts": 1,
  "apps/server/src/host/backups/assistant-import.ts": 1,
  "apps/server/src/host/health/spending.ts": 5,
  "apps/server/src/host/integrations/backfill-estimate.ts": 1,
  "apps/server/src/host/integrations/integrations.ts": 1,
  "apps/server/src/host/matters/matter-waits.ts": 1,
  "apps/server/src/host/night/nightly.ts": 1,
  "apps/server/src/host/status/host-activity.ts": 1,
  "apps/server/src/memory/appointments/arrival-appointments.ts": 4,
  "apps/server/src/memory/appointments/build-appointments.ts": 2,
  "apps/server/src/memory/asks/needs.ts": 1,
  "apps/server/src/memory/corrections/status-folds.ts": 2,
  "apps/server/src/memory/deletion-targets.ts": 1,
  "apps/server/src/memory/index/memory-store.ts": 3,
  "apps/server/src/memory/lookups/open-items.ts": 1,
  "apps/server/src/memory/matters/instructions.ts": 1,
  "apps/server/src/memory/matters/matter-steps.ts": 2,
  "apps/server/src/memory/observer/matter-reread.ts": 1,
  "apps/server/src/memory/pages/doubts.ts": 2,
  "apps/server/src/memory/people/details.ts": 1,
  "apps/server/src/memory/reads/matter-thread.ts": 1,
  "apps/server/src/memory/reads/read-person-page.ts": 1,
  "apps/server/src/memory/runs/run-log.ts": 2,
  "apps/server/src/memory/runs/spends.ts": 3,
  "apps/server/src/memory/search/screen-words-read.ts": 1,
  "apps/server/src/memory/search/search.ts": 1,
  "apps/server/src/memory/time/zone-time.ts": 3,
  "apps/server/src/memory/units/episode-span.ts": 1,
  "apps/server/src/memory/units/historical-zones.ts": 2,
  "apps/server/src/memory/units/passage-rebuild.ts": 1,
  "apps/server/src/memory/units/read-files.ts": 1,
  "apps/server/src/test-data/appointments-calendar-test-harness.ts": 1,
  "apps/server/src/todo-list/backend.ts": 1,
  "apps/server/src/wire/main-session-wire.ts": 1,
};
test("no new .slice(0, 10) day cuts outside exact ratcheted counts", () => {
  expect("since.slice(0, 10)").toMatch(SLICE_DAY);
  expect("o.at.slice(0, 10)").toMatch(SLICE_DAY);
  expect("localDate(o.at)").not.toMatch(SLICE_DAY);
  const all = texts();
  const mismatches = [...all].flatMap(([f, text]) => {
    const n = text.split("\n").filter((l) => SLICE_DAY.test(l)).length;
    const cap = SLICE_DAY_CEILING[f] ?? 0;
    if (n > cap) return [`${f}: ${n} > ${cap}`];
    if (n < cap) return [`${f}: ${n} < ${cap} (lower SLICE_DAY_CEILING)`];
    return [];
  });
  const stale = Object.keys(SLICE_DAY_CEILING).filter((f) => !all.has(f));
  expect([...mismatches, ...stale]).toEqual([]);
});

// #2594: a nested worktree can resolve `@life/*` through the parent checkout's node_modules, hiding moved or deleted
// files locally. Verify every `@life/*` import specifier names an existing file in this checkout.
const WORKSPACE_ROOTS: Record<string, string> = {
  "@life/design/": "apps/design/",
  "@life/push-relay/": "apps/push-relay/",
  "@life/server/": "apps/server/",
  "@life/web-relay/": "apps/web-relay/",
};
const WORKSPACE_IMPORT =
  /(?:^[ \t]*(?:import|export|\})[^'\n]*\bfrom\s+|^[ \t]*import\s+|\bimport\s*\(\s*)"(@life\/[^"]+)"/gm;
const missingWorkspaceImportsOf = (
  file: string,
  text: string,
  rootDir = LIFE_CODE_DIR
) =>
  [...text.matchAll(WORKSPACE_IMPORT)].flatMap(([, spec = ""]) => {
    const prefix = Object.keys(WORKSPACE_ROOTS).find((p) => spec.startsWith(p));
    if (prefix === undefined) {
      return [];
    }
    const base = join(
      rootDir,
      WORKSPACE_ROOTS[prefix] ?? "",
      spec.slice(prefix.length)
    );
    const exists =
      existsSync(`${base}.ts`) ||
      existsSync(`${base}.tsx`) ||
      existsSync(join(base, "index.ts")) ||
      existsSync(base);
    return exists ? [] : [`${file} imports missing ${spec}`];
  });
test("every @life/* import resolves to an existing file in this checkout", () => {
  expect(
    missingWorkspaceImportsOf(
      "scripts/made-up.ts",
      'import { x } from "@life/server/src/does-not-exist";\nimport { clock } from "@life/server/src/core/clock";'
    )
  ).toEqual([
    "scripts/made-up.ts imports missing @life/server/src/does-not-exist",
  ]);
  const missing = [...codeOf()].flatMap(([f, text]) =>
    missingWorkspaceImportsOf(f, text)
  );
  expect(missing).toEqual([]);
});
