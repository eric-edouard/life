import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { SCHEMA } from "@life/server/src/desk-store/desk-schema";
import { SourceName } from "../../apps/server/src/core/source-name";

// The rules on what the server's code imports and how it reads now and importance, from one read of it.

const FROM = /\bfrom\s+"(\.{1,2}\/[^"]+)"/g;
const SPEC = /\bfrom\s+"([^"]+)"/g;
const NAMED = /import\s*\{([^}]*)\}\s*from\s*"([^"]+)"/g;
const SPACE = /\s+/;
const REMCTL = /"bin",\s*"remctl"/;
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
const KIT_SOURCES = "apps/voice/apps/ios/Kit/Sources";
const LINE_BREAK = /\r?\n/;
const DESK_IMPORT = /from "[^"]*\/desk\//;
// `export function x` or `export const x = (…) =>`, async or generic included.
const EXPORTED_FUNCTION =
  /^export (?:async )?function (\w+)|^export const (\w+)\s*=\s*(?:async\s*)?(?:<[^>]*>\s*)?\(/gm;
// A type-only import of the Claude SDK starts nothing; every other mention of it counts.
const SDK_TYPES =
  /^(?:import|export)\s+type\s+(?:\{[^{};]*\}|\*(?:\s+as\s+\w+)?|\w+)\s+from\s+"@anthropic-ai\/claude-agent-sdk";?/gm;
const withoutSdkTypes = (among: Map<string, string>) =>
  new Map([...among].map(([f, t]) => [f, t.replaceAll(SDK_TYPES, "")]));
const MODEL_SPAWN =
  /"claude",\s*"-p"|"codex",\s*"exec"|CODEX_BIN,\s*"exec"|"app-server"|@anthropic-ai\/claude-agent-sdk|\[\s*process\.execPath|\/chat\/completions|process\.env\.LIFE_FOUNDATION_MODEL/;
// Only OTA's exact launchd program arguments are a known non-model Bun child; other Bun children stay guarded.
const OTA_PROGRAM = /\[\s*process\.execPath,\s*"run",\s*scriptPath\s*\]/g;
const withoutOtaProgram = (among: Map<string, string>) =>
  new Map(
    [...among].map(([file, text]) => [
      file,
      file === "scripts/release/install-phone-ota.ts"
        ? text.replaceAll(OTA_PROGRAM, "[]")
        : text,
    ])
  );
// A call's reads written by hand: a literal keyed by a source or `memory`.
const READS_LITERAL = new RegExp(
  `\\breads:\\s*\\{\\s*"?(${[...SourceName.options, "memory"].join("|")})"?\\s*:`
);
// Every file that calls a model (a spawn or a router's endpoint), in one list: the desk's runtimes may change shape.
const MODEL_CALL_FILES = [
  "apps/server/src/desk/runtimes/claude/claude-sdk-runtime.ts",
  "apps/server/src/desk/runtimes/codex/codex-app-runtime.ts",
  "apps/server/src/desk/runtimes/codex/codex-sessions.ts",
  "apps/server/src/desk/runtimes/pi/pi-runtime.ts",
  "apps/server/src/models/describer.ts",
  "apps/server/src/models/providers/api-routes.ts",
  "apps/server/src/models/providers/claude.ts",
  "apps/server/src/models/providers/codex.ts",
];
// Files over Biome's 800 lines (off for them in biome.json), each at its line count: 8 Nov 2026 debt audit (search.ts reached 1592 lines).
const CAPS: Record<string, number> = {
  "apps/server/src/memory/units/units.test.ts": 1024,
};

/**
 * Files over 800 total lines (blanks and comments included) that pre-date the total-line guard: server files that still
 * pass Biome's non-blank rule (so NOT in `biome.json`'s override), and, since 6 Dec 2026, scripts and Swift (since 8 Dec,
 * Kotlin, Python, the designs app and Windows' setup page too), each with its split issue. Each cap is its exact length, lowered as it shrinks; once <= 800 it leaves this list.
 */
const TOTAL_LINE_CAPS: Record<string, number> = {};

// Files with lines over 600 characters (8 Dec 2026 audit), each at its exact count, lowered as it shrinks; at 0 it leaves.
const LONG_LINES: Record<string, number> = {
  "apps/server/src/host/agents/change-registered-agent.ts": 1,
  "apps/server/src/memory/asks/needs.ts": 1,
  "apps/server/src/wire/main-session-wire.ts": 1,
  "scripts/bench/bench.ts": 1,
};

let code: Map<string, string> | undefined;
/** Every .ts file of the server, the scripts and voice, tests included: listed and read once, inside the first test that needs it. */
const codeOf = () => {
  code ??= new Map(
    repoFiles(
      LIFE_CODE_DIR,
      ["apps/server/src", "scripts", "apps/voice"],
      [".ts"]
    ).map((f) => [f, readFileSync(join(LIFE_CODE_DIR, f), "utf8")])
  );
  return code;
};
/** The files under `dir`, tests left out. */
const codeUnder = (dir: string) =>
  [...codeOf()].filter(
    ([f]) => f.startsWith(`${dir}/`) && !f.endsWith(".test.ts")
  );
/** The server's code. */
const texts = () => new Map(codeUnder("apps/server/src"));
/** The server's code and the scripts': what the model-call rule scans. */
const withScripts = () =>
  new Map([...codeUnder("apps/server/src"), ...codeUnder("scripts")]);

/** The files that import any of `names` (aliased too) from a path ending in `module`. */
const importers = (names: string[], module: string, among = texts()) =>
  [...among.keys()].filter((f) =>
    [...(among.get(f) ?? "").matchAll(NAMED)].some(
      ([, what = "", path = ""]) =>
        path.endsWith(`/${module}`) &&
        what
          .split(",")
          .some((w) => names.includes(w.trim().split(SPACE)[0] ?? ""))
    )
  );
const running = (program: RegExp, among = texts()) =>
  [...among.keys()].filter((f) => program.test(among.get(f) ?? ""));

// 2 Nov 2026: the agent boards wrote his Reminders beside `changeTodoItem`, so the minute pass read each of their items back as
// his new to-do and the board added it again: 147 copies in 85 minutes. One writer: only `changeTodoItem` reaches a backend.
test("only changeTodoItem writes his to-do list: it alone imports the backend, only the backend imports its implementations, and only they run remctl or gog tasks", () => {
  expect(importers(["backend", "write"], "backend")).toEqual([
    "apps/server/src/host/acts/change-todo-item.ts",
  ]);
  expect([
    ...importers(["reminders"], "remctl"),
    ...importers(["google"], "google"),
  ]).toEqual([
    "apps/server/src/todo-list/backend.ts",
    "apps/server/src/todo-list/backend.ts",
  ]);
  expect(running(REMCTL)).toEqual(["apps/server/src/todo-list/remctl.ts"]);
  expect(running(GOG_TASKS)).toEqual(["apps/server/src/todo-list/google.ts"]);
  // His mail is sent only by Gmail through gog, in one file; the archive's copy reads it (`--readonly`) in another.
  expect(running(GOG_GMAIL).sort()).toEqual([
    "apps/server/src/sources/gmail-copy.ts",
    "apps/server/src/sources/gmail-send.ts",
  ]);
  // His sign-in and who is signed in: the one read in `core/gog.ts`, and the sign-in itself.
  expect(running(GOG_AUTH).sort()).toEqual([
    "apps/server/src/core/gog.ts",
    "apps/server/src/host/setup/connect-google.ts",
  ]);
  // Google Contacts: read in one file.
  expect(running(GOG_CONTACTS)).toEqual([
    "apps/server/src/sources/google-contacts.ts",
  ]);
  // Nothing else spawns gog: its name as a literal is in `core/gog.ts` alone.
  expect(running(GOG)).toEqual(["apps/server/src/core/gog.ts"]);
  // Nothing runs `gh`: GitHub left Life (his word of 30 Nov 2026).
  expect(running(GH)).toEqual([]);
});

// Life sends only a card's draft, on his answer to its outgoing option (.claude/rules/acts-and-sends.md): one path, from his answer to the bridge.
test("only his answer to a decision sends: answerAgentQuestion alone calls sendDraft, which sends through a source's send path, and only matrixSend, the one Matrix send, is built by the sources", () => {
  expect(importers(["sendDraft"], "draft-send")).toEqual([
    "apps/server/src/memory/decisions/answer-agent-question.ts",
  ]);
  // The entry's one production caller hands it the version his answer named and the card's as shown.
  const entryCallers = [...texts()].filter(
    ([f, t]) =>
      !f.includes("/test-support/") && t.includes("await answerAgentQuestion(")
  );
  expect(entryCallers.map(([f]) => f)).toEqual([
    "apps/server/src/memory/decisions/answer-decision.ts",
  ]);
  expect(entryCallers[0]?.[1]).toContain(
    "version: { named: a.cardVersion, shown: check.cardVersion }"
  );
  expect(importers(["matrixSend"], "matrix-send")).toEqual([
    "apps/server/src/sources/bridged.ts",
    "apps/server/src/sources/whatsapp-source.ts",
  ]);
  expect(running(MATRIX_SEND)).toEqual([
    "apps/server/src/sources/matrix-send.ts",
  ]);
  // A source's send is read only by the bubble loop: holding `enabledSources()` reaches no send.
  expect(running(PATH_SEND)).toEqual([
    "apps/server/src/memory/decisions/draft-send-parts.ts",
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
    "apps/server/src/sources/matrix-homeserver.ts",
  ]);
  expect(importers(["joinRoom"], "matrix-homeserver").sort()).toEqual([
    "apps/server/src/sources/matrix-send.ts",
    "apps/server/src/sources/matrix-service.ts",
  ]);
  expect(importers(["joinMatrixRoom"], "matrix-service")).toEqual([
    "apps/server/src/host/messaging/chat-sync.ts",
  ]);
  // The one `/sync`, read by chat-sync alone (through matrix-service).
  expect(running(MATRIX_SYNC)).toEqual([
    "apps/server/src/sources/matrix-homeserver.ts",
  ]);
  expect(importers(["readSync"], "matrix-homeserver")).toEqual([
    "apps/server/src/sources/matrix-service.ts",
  ]);
  expect(importers(["readMatrixSync"], "matrix-service")).toEqual([
    "apps/server/src/host/messaging/chat-sync.ts",
  ]);
  // Each other send is wired into its source's descriptor alone.
  expect(importers(["gmailSend"], "gmail-send")).toEqual([
    "apps/server/src/sources/mail-sources.ts",
  ]);
  expect(importers(["messagesAppSend"], "imessage-app")).toEqual([
    "apps/server/src/sources/imessage-source.ts",
  ]);
  // The one iMessage send: only imessage-app.ts tells Messages to send.
  expect(running(MESSAGES_APP)).toEqual([
    "apps/server/src/sources/imessage-app.ts",
  ]);
  // iMessage automation: only imessage-app-automation.ts runs imessage-cli, and only it downloads it.
  expect(running(IMESSAGE_CLI)).toEqual([
    "apps/server/src/sources/imessage-app-automation.ts",
  ]);
  expect(importers(["IMESSAGE_CLI"], "pinned")).toEqual([
    "apps/server/src/sources/imessage-app-automation.ts",
  ]);
});

// His acts on a message in a chat (spec 2026-12-08 §5.5): words leave only as a card's send, so a send path's `edit` is
// called by the card's send alone; removing his reaction, his receipt and his typing by his chat acts alone; an unsend
// by his Undo or his chat act. The to-do list's backend has its own `edit`.
test("a send path's edit, unreact, markRead, typing and unsend have only their known callers", () => {
  expect(running(PATH_EDIT).toSorted()).toEqual([
    "apps/server/src/memory/decisions/draft-send-parts.ts",
    "apps/server/src/todo-list/backend.ts",
  ]);
  expect(running(CHAT_ACT_CALLS)).toEqual([
    "apps/server/src/host/messaging/chat-acts.ts",
  ]);
  expect(running(PATH_UNSEND).toSorted()).toEqual([
    "apps/server/src/host/messaging/chat-acts.ts",
    "apps/server/src/memory/decisions/draft-unsend.ts",
  ]);
});

// One archiver (chat-sync-never-copies): only the archive process copies a store; chat-sync and a bubble ask it to.
test("only host/processes/archive.ts calls a store's copy()", () => {
  expect(running(STORE_COPY)).toEqual([
    "apps/server/src/host/processes/archive.ts",
  ]);
});

// Life reads his payments only through money's `tx` contract, behind `payments()`.
test("only the payments backend imports money, and only money.ts runs the money CLI", () => {
  expect(importers(["money"], "money")).toEqual([
    "apps/server/src/payments/backend.ts",
  ]);
  expect(running(MONEY)).toEqual(["apps/server/src/payments/money.ts"]);
});

// A voice guess stays a guess (docs/glossary.md, "voice guess"): what acts on his word is pinned to its writers, so a
// file that reads or makes guesses (`voice-naming.ts`, `naming-context.ts`, `voice-guesses.ts`) can never be one of them:
// only the connector forwards a correction to the voice server, and only his word (the command, through
// `recordHisCorrection`; `correct_memory`, the connector's and the door's one definition, through `correctByHisWord`;
// both check a next step's context), his answer to a check (`answer-decision.ts`) and a start's goal
// (`change-registered-agent.ts`) record one.
// Every write to the voice server goes through writeVoiceServer (logged, refused in a copy, VOICE_SERVER_WRITES):
// a new caller is a new write path and must be named here; the settings gate writes voice's settings.
test("writeVoiceServer has only its known importers", () => {
  expect(importers(["writeVoiceServer"], "voice-server-call")).toEqual([
    "apps/server/src/host/processes/voice-switches.ts",
    "apps/server/src/host/settings/settings-gate.ts",
    "apps/server/src/sources/voice-server/voice-server-corrections.ts",
    "apps/server/src/sources/voice-server/voice-server-push.ts",
    "apps/server/src/sources/voice-server/voice-server-speakers.ts",
  ]);
});

test("forward and recordCorrection have only their known importers", () => {
  expect(importers(["forward"], "voice-server-corrections")).toEqual([
    "apps/server/src/host/http/tools/his-word-tools.ts",
  ]);
  expect(importers(["recordCorrection"], "corrections")).toEqual([
    "apps/server/src/host/matters/correct-matter.ts",
    "apps/server/src/memory/decisions/answer-decision.ts",
    "apps/server/src/memory/delete-from-memory.ts",
  ]);
  expect(importers(["recordHisCorrection"], "correct-matter")).toEqual([
    "apps/server/src/host/commands/memory-command.ts",
  ]);
  expect(importers(["correctByHisWord"], "correct-matter")).toEqual([
    "apps/server/src/host/http/tools/his-word-tools.ts",
  ]);
});

// His instructions come in one way (`applyInstruction`), so a mode or a `suppress` reaches the open matters from any
// door: the connector's and the main session's `record_instruction` (one definition) and `bun life instructions`.
test("case instruction-out-reaches-open-matters-from-every-door: recordInstruction has one importer, applyInstruction, which every door calls", () => {
  expect(importers(["recordInstruction"], "instructions")).toEqual([
    "apps/server/src/memory/ledger/apply-instruction.ts",
  ]);
  expect(importers(["applyInstruction"], "apply-instruction")).toEqual([
    "apps/server/src/host/commands/instructions-command.ts",
    "apps/server/src/host/http/tools/instruction-tools.ts",
  ]);
});

// His settings change one way (`changeSetting`, `host/settings/settings-gate.ts`): it alone of his doors writes settings.json; the
// rest that do are Life's own state (a backup's place, a bridge's source, the tunnel's address) and the send guard's
// repos (`changeAgentPostRepos`, never a setting).
test("his settings have one writer: setSettings is imported by the gate and the known seeds and state writers only", () => {
  expect(
    importers(["setSettings"], "settings")
      .filter((f) => !f.includes("/test-"))
      .toSorted()
  ).toEqual([
    "apps/server/src/host/agents/agent-post-repos.ts",
    "apps/server/src/host/backups/backup.ts",
    "apps/server/src/host/http/tailscale.ts",
    "apps/server/src/host/http/web-address.ts",
    "apps/server/src/host/messaging/bridges.ts",
    "apps/server/src/host/settings/settings-gate.ts",
    "apps/server/src/host/watcher/watch-jobs.ts",
  ]);
  expect(importers(["changeSetting"], "settings-gate").toSorted()).toEqual([
    "apps/server/src/host/cards/answer-result.ts",
    "apps/server/src/host/cli.ts",
    "apps/server/src/host/commands/memory-command.ts",
    "apps/server/src/host/commands/settings-command.ts",
    "apps/server/src/host/http/tools/setting-tools.ts",
    "apps/server/src/host/setup/connect-google.ts",
    "apps/server/src/host/setup/setup-languages.ts",
  ]);
});

/** The `file:line`s of server code (and voice's, with `voice`) matching `pattern`, outside the files in `except`. */
const linesMatching = (
  pattern: RegExp,
  except: string[],
  voice = false,
  among = texts()
) =>
  [...among, ...(voice ? codeUnder("apps/voice") : [])].flatMap(([f, text]) =>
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
// Each fold's instants argument, by position; `appendMatterEvent` takes them as `opts.instantOf`, for tests alone.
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
test("every fold of the matter log in production reads its instants from recordInstantsNow", () => {
  const overrides = [...texts()].flatMap(([f, t]) =>
    [...t.matchAll(MATTER_FOLD_CALL)].flatMap((m) => {
      const args = argsAt(t, m.index + m[0].length);
      const at = INSTANTS_AT[m[1] as string];
      const isOther =
        at === undefined
          ? args.some((a) => INSTANT_OF.test(a))
          : !RECORD_INSTANTS.has(args[at] ?? "");
      return isOther ? [`${f}: ${m[0]}${args.join(", ")})`] : [];
    })
  );
  expect(overrides).toEqual([]);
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
      [KIT_SOURCES, "apps/voice/apps/ios/LifeWire/Sources"],
      [".swift"]
    ).map((f) => [f, readFileSync(join(LIFE_CODE_DIR, f), "utf8")] as const)
  );
  expect(kit.size).toBeGreaterThan(0);
  expect(
    linesMatching(
      SWIFT_ISO_INSTANT,
      ["apps/voice/apps/ios/LifeWire/Sources/Wire/WireDates.swift"],
      false,
      kit
    )
  ).toEqual([]);
});

test("a file over 800 lines never grows: its cap in CAPS is its length, lowered as it shrinks", () => {
  // Its exact length (all lines), so a cap is never left above the file; under 800, it leaves CAPS and the biome.json override.
  const over = Object.keys(CAPS).map((path) => {
    const lines = readFileSync(join(LIFE_CODE_DIR, path), "utf8")
      .trimEnd()
      .split(LINE_BREAK).length;
    return [path, lines, lines > 800];
  });
  expect(over).toEqual(
    Object.entries(CAPS).map(([path, cap]) => [path, cap, true])
  );
  const biome = JSON.parse(
    readFileSync(join(LIFE_CODE_DIR, "biome.json"), "utf8")
  ) as { overrides: { includes: string[]; linter?: unknown }[] };
  const off = biome.overrides.find((o) =>
    JSON.stringify(o.linter).includes('"noExcessiveLinesPerFile":"off"')
  );
  expect(off?.includes).toEqual(Object.keys(CAPS).toSorted());
  // Guard total lines (including blanks/comments) on every other server production file, script, voice file and Swift
  // file: none may silently drift past 800.
  const totalCapEntries = Object.keys(TOTAL_LINE_CAPS).map((path) => {
    const lines = readFileSync(join(LIFE_CODE_DIR, path), "utf8")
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
  ].map((f) => [f, readFileSync(join(LIFE_CODE_DIR, f), "utf8")] as const);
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
});

test("no line over 600 characters: LONG_LINES holds each older file's exact count", () => {
  const long = Object.fromEntries(
    repoFiles(LIFE_CODE_DIR, ["apps", "scripts", "packages"], [".ts"]).flatMap(
      (f) => {
        const n = readFileSync(join(LIFE_CODE_DIR, f), "utf8")
          .split(LINE_BREAK)
          .filter((line) => line.length > 600).length;
        return n > 0 ? [[f, n]] : [];
      }
    )
  );
  expect(long).toEqual(LONG_LINES);
});

// The desk is the top layer (.claude/rules/one-way.md): nothing of Life imports it, so the night, the watcher and the connector run the
// same with it stopped (the desk spec's W19). Fallow's zones cover the server; this covers the scripts too.
test("nothing outside the desk imports it", () => {
  expect(
    [...codeOf()]
      .filter(
        ([f, text]) =>
          (f.startsWith("apps/server/src/") || f.startsWith("scripts/")) &&
          !f.startsWith("apps/server/src/desk/") &&
          DESK_IMPORT.test(text)
      )
      .map(([f]) => f)
  ).toEqual([]);
});

// 8 Dec 2026 audit: every read of the desk's store lives in its zone, `desk-store/`, beside the schema it depends on; host
// and events call its readers.
const DESK_TABLES = [
  ...SCHEMA.matchAll(/create table if not exists (\w+)/gi),
].map((m) => m[1]);
const DESK_SQL = new RegExp(
  `\\b(?:from|join|into|update)\\s+(?:${DESK_TABLES.join("|")})\\b`,
  "i"
);
const STRING_LITERAL =
  /`(?:[^`\\]|\\.)*`|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g;
const DESK_WRITE_SQL = new RegExp(
  `\\b(?:insert\\s+(?:or\\s+\\w+\\s+)?into|replace\\s+into|update|delete\\s+from)\\s+(?:${DESK_TABLES.join("|")})\\b`,
  "i"
);
const DESK_DB_WRITE = /\bdb\.(?:run|exec)\(/;
const DESK_STORE_OR_SUPPORT =
  /^apps\/server\/src\/desk\/(?:store|test-support)\//;
const hasDeskWrite = (text: string) =>
  (text.match(STRING_LITERAL) ?? []).some((s) => DESK_WRITE_SQL.test(s)) ||
  DESK_DB_WRITE.test(text);
test("case desk-store-sql-ownership: no SQL in host or events names a desk table, and writable desk SQL lives only in desk/store/", () => {
  expect(DESK_TABLES).toContain("thread_entry");
  expect(hasDeskWrite('db.run("update agent set status = ?")')).toBe(true);
  expect(hasDeskWrite('db.query("select id from agent")')).toBe(false);
  const hostEvents = [
    ...codeUnder("apps/server/src/host"),
    ...codeUnder("apps/server/src/events"),
  ].filter(([, t]) =>
    (t.match(STRING_LITERAL) ?? []).some((s) => DESK_SQL.test(s))
  );
  expect(hostEvents.map(([f]) => f)).toEqual([]);
  const deskWrites = codeUnder("apps/server/src/desk")
    .filter(([f, t]) => !DESK_STORE_OR_SUPPORT.test(f) && hasDeskWrite(t))
    .map(([f]) => f);
  expect(deskWrites).toEqual([]);
});

// Claude Code runs a copy of the plugin (`~/.claude/plugins/cache/life/life/<version>/`), so it imports nothing outside its
// folder but Claude Code's own types; the server reads only its wire contract, door-wire.ts, and hooks/door.ts's door client
// (its tests drive the other hooks too).
test("the Claude plugin is self-contained, and the server imports only its door wire and door client", () => {
  const PLUGIN = "apps/claude-plugin";
  const outside = repoFiles(LIFE_CODE_DIR, [PLUGIN], [".ts"]).flatMap((f) =>
    [...readFileSync(join(LIFE_CODE_DIR, f), "utf8").matchAll(SPEC)]
      .map(([, spec = ""]) =>
        spec.startsWith(".") ? join(dirname(f), spec) : spec
      )
      .filter((to) => to !== "claude-code" && !to.startsWith(`${PLUGIN}/`))
      .map((to) => `${f} → ${to}`)
  );
  expect(outside).toEqual([]);
  const intoPlugin = [...codeUnder("apps/server/src"), ...codeUnder("scripts")]
    .flatMap(([f, text]) =>
      [...text.matchAll(FROM)].map(([, spec = ""]) => join(dirname(f), spec))
    )
    .filter((to) => to.startsWith(`${PLUGIN}/`));
  expect(new Set(intoPlugin)).toEqual(
    new Set([`${PLUGIN}/door-wire`, `${PLUGIN}/hooks/door`])
  );
});

// Test code never sits in a production folder (8 Dec 2026 architecture audit, theme 7): fixtures, fakes and harnesses
// live in test-data/, the desk's own fakes in desk/test-support/, and no production file imports either.
const TEST_CODE_NAME =
  /^(?:test|fake)-|-(?:test|fake)-|-(?:fixtures?|harness)\.ts$/;
const TEST_CODE_DIR = /^apps\/server\/src\/(?:test-data|desk\/test-support)\//;
const TEST_CODE_IMPORT = /from\s+"[^"]*\/(?:test-data|test-support)\//;
test("test fixtures, fakes and harnesses live in test-data/ or desk/test-support/, and no production file imports them", () => {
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

// 19 Nov 2026: a night's spend missed two of its steps, and no call said what it read. Each memory call goes through
// askOnce, which refuses one that names no reads; reads are made only by readsOf, so none is written by hand.
test("every model call is made in a known file, and every memory call goes through askOnce with reads made by readsOf", () => {
  expect(importers(["askOnce"], "llm", withScripts()).toSorted()).toEqual([
    "apps/server/src/memory/runs/run.ts",
    "apps/server/src/memory/runs/tally.ts",
    "scripts/evals/memory-pilot.ts",
    "scripts/evals/prompt-versions.ts",
  ]);
  expect(
    importers(["askRoutes", "ROUTERS"], "api-routes", withScripts())
  ).toEqual(["apps/server/src/models/providers/api-engines.ts"]);
  expect(importers(["startDescriber"], "describer", withScripts())).toEqual([
    "apps/server/src/host/watcher/describe-photos.ts",
  ]);
  expect(
    running(
      MODEL_SPAWN,
      withoutOtaProgram(withoutSdkTypes(withScripts()))
    ).toSorted()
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
      importsOutsideItsRelayOf(f, readFileSync(join(LIFE_CODE_DIR, f), "utf8"))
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
const SUMMARY_READERS = [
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
];
const DAY_WRITERS = [
  "matter-arrival",
  "matter-candidates",
  "matter-catch",
  "matter-filter",
  "matter-observer",
  "matter-observer-actions",
  "matter-reread",
  "matter-sweep",
];
test("case observer-reads-project-entry: no day-time matter writer imports a reader of the night's summaries", () => {
  const all = texts();
  expect(
    DAY_WRITERS.flatMap((w) => {
      const text = all.get(`apps/server/src/memory/matters/${w}.ts`);
      if (text === undefined) {
        return [`${w} is missing`];
      }
      return [...text.matchAll(FROM)]
        .map((m) => basename(m[1] ?? ""))
        .filter((to) => SUMMARY_READERS.includes(to))
        .map((to) => `${w} imports ${to}`);
    })
  ).toEqual([]);
});
