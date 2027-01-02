import { readFileSync } from "node:fs";

import { AddressLabel } from "@life/web-relay/wire";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { renderSVG } from "uqr";
import { z } from "zod";

import mark from "../../../../../assets/brand/life-l.svg" with { type: "file" };
import dmSans from "../../../../../assets/fonts/DMSans.ttf" with { type: "file" };
import googleDriveMark from "../../../../../assets/marks/networks/google-drive.svg" with { type: "file" };
import googleMark from "../../../../../assets/marks/networks/google.svg" with { type: "file" };
import icloudMark from "../../../../../assets/marks/networks/icloud.svg" with { type: "file" };
import onedriveMark from "../../../../../assets/marks/networks/onedrive.svg" with { type: "file" };
import whatsappMark from "../../../../../assets/marks/networks/whatsapp.png" with { type: "file" };
import openrouterMark from "../../../../../assets/marks/products/openrouter.svg" with { type: "file" };
import claudeMark from "../../../../../assets/marks/providers/claude.svg" with { type: "file" };
import deepseekMark from "../../../../../assets/marks/providers/deepseek.svg" with { type: "file" };
import openaiMark from "../../../../../assets/marks/providers/openai.svg" with { type: "file" };
import { clock, MIN, SECOND } from "../../core/clock";
import {
  reportToDeveloper,
  UiFailureEvent,
} from "../../core/developer-reporting";
import { ENGINE_CHOICES } from "../../core/engine";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR } from "../../core/paths";
import { MACHINE_DIR } from "../../core/platform";
import { isObject, settings } from "../../core/settings";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { forgetBridgeChecks } from "../bridges/bridge-check";
import {
  issueActivityConfirmation,
  readActivityConfirmations,
} from "../connector/activity-confirmation";
import {
  AGENT_TOOL_PORT,
  connectorOrigin,
  phonePairProblemOf,
  RUNTIME_APPROVAL_CONTINUE_PATH,
  text,
} from "../connector/connector-http";
import { keyRefusal, localKey } from "../connector/local-key";
import { PAIRING_MS } from "../connector/oauth-store";
import { integrationsNow } from "../integrations/integrations";
import { answerWithResult } from "../owner-requests/answer-result";
import type { SetupRunner } from "../platform/children";
import {
  openInBrowser,
  REFUSED_HELPER,
  runHelper,
  setupPageUrlOf,
} from "../platform/children";
import { WINDOWS_HOST } from "../platform/host-platform-windows";
import { hasPhoneLink } from "../platform/phone-link";
import { isValidBcp47Tag } from "../platform/screen-windows";
import { hasSpeechBundle, isSpeechModel } from "../platform/speech-windows";
import { SETUP_SETTINGS } from "../settings/setup-settings";
import {
  isSetupCursor,
  readSetupCursor,
  writeSetupCursor,
} from "../setup/setup-cursor";
import { parseSetupLanguages } from "../setup/setup-languages";
import type { SetupReporter } from "../setup/setup-reporting";
import { createSetupReporter } from "../setup/setup-reporting";
import { appAnswer, setupCatalogOf } from "../status/app-answer";
import {
  overviewFileOf,
  overviewRoutes,
} from "../status/overview/overview-page";
import type { OverviewPageHost } from "../status/overview/overview-page";
import pageClockJs from "./page-clock.js" with { type: "file" };
import type { NetworkSignInHost } from "./setup-network-sign-in";
import {
  NETWORK_SIGN_IN_HOST,
  networkSignInLines,
} from "./setup-network-sign-in";
import setupHtml from "./setup/index.html" with { type: "file" };
import setupActionsJs from "./setup/setup-actions.js" with { type: "file" };
import setupAddressJs from "./setup/setup-address.js" with { type: "file" };
import setupAgentsJs from "./setup/setup-agents.js" with { type: "file" };
import setupComputerScreenJs from "./setup/setup-computer-screen.js" with { type: "file" };
import setupHandlersJs from "./setup/setup-handlers.js" with { type: "file" };
import setupMessagingJs from "./setup/setup-messaging.js" with { type: "file" };
import setupMoveJs from "./setup/setup-move.js" with { type: "file" };
import setupRunJs from "./setup/setup-run.js" with { type: "file" };
import setupStateJs from "./setup/setup-state.js" with { type: "file" };
import setupStepsJs from "./setup/setup-steps.js" with { type: "file" };
import setupVoiceJs from "./setup/setup-voice.js" with { type: "file" };
import setupWhatsappJs from "./setup/setup-whatsapp.js" with { type: "file" };
import setupJs from "./setup/setup.js" with { type: "file" };
import { speechInstallation } from "./speech-installation";
import { importWhatsappUpload } from "./whatsapp-import";

import tokensCss from "../../../../../assets/brand/tokens.css" with { type: "file" };
import setupCss from "./setup/setup.css" with { type: "file" };

// Setup's page on Windows: the Mac's setup window, as a page the supervisor serves on 127.0.0.1 alone (`serveSetup`),
// behind the local key (`http/local-key.ts`) and with its own origin checked, so no other page and no rebinding name reaches
// it. The page runs setup's helper commands (`POST /run`, allowlisted below) and reads the integrations, the app's answer
// and the settings in process: nothing of it is read from the source tree, and nothing of it leaves the PC but setup's
// progress report (`setup-reporting.ts`). The page's own
// files are in `setup/`; the processes it starts are `children.ts`.

/** The page itself: Bun types an `.html` import as a bundle, and with `type: "file"` it is the file's path, as the
 * icons' are. */
const PAGE = setupHtml;

/** Setup's page: its static files, embedded in the exe (`with { type: "file" }`) and served as they are. */
const STATIC: Record<string, { file: string; type: string }> = {
  "/": { file: PAGE, type: "text/html; charset=utf-8" },
  "/DMSans.ttf": { file: dmSans, type: "font/ttf" },
  "/marks/networks/google-drive.svg": {
    file: googleDriveMark,
    type: "image/svg+xml",
  },
  "/marks/networks/google.svg": {
    file: googleMark,
    type: "image/svg+xml",
  },
  "/marks/networks/icloud.svg": {
    file: icloudMark,
    type: "image/svg+xml",
  },
  "/marks/networks/onedrive.svg": {
    file: onedriveMark,
    type: "image/svg+xml",
  },
  "/marks/networks/whatsapp.png": {
    file: whatsappMark,
    type: "image/png",
  },
  "/marks/providers/openrouter.svg": {
    file: openrouterMark,
    type: "image/svg+xml",
  },
  "/marks/providers/claude.svg": {
    file: claudeMark,
    type: "image/svg+xml",
  },
  "/marks/providers/deepseek.svg": {
    file: deepseekMark,
    type: "image/svg+xml",
  },
  "/marks/providers/openai.svg": {
    file: openaiMark,
    type: "image/svg+xml",
  },
  "/page-clock.js": {
    file: pageClockJs,
    type: "text/javascript; charset=utf-8",
  },
  "/setup-agents.js": {
    file: setupAgentsJs,
    type: "text/javascript; charset=utf-8",
  },
  "/setup-actions.js": {
    file: setupActionsJs,
    type: "text/javascript; charset=utf-8",
  },
  "/setup-address.js": {
    file: setupAddressJs,
    type: "text/javascript; charset=utf-8",
  },
  "/setup-computer-screen.js": {
    file: setupComputerScreenJs,
    type: "text/javascript; charset=utf-8",
  },
  "/setup-handlers.js": {
    file: setupHandlersJs,
    type: "text/javascript; charset=utf-8",
  },
  "/setup-messaging.js": {
    file: setupMessagingJs,
    type: "text/javascript; charset=utf-8",
  },
  "/setup-move.js": {
    file: setupMoveJs,
    type: "text/javascript; charset=utf-8",
  },
  "/setup-voice.js": {
    file: setupVoiceJs,
    type: "text/javascript; charset=utf-8",
  },
  "/setup-whatsapp.js": {
    file: setupWhatsappJs,
    type: "text/javascript; charset=utf-8",
  },
  "/setup-run.js": { file: setupRunJs, type: "text/javascript; charset=utf-8" },
  "/setup-state.js": {
    file: setupStateJs,
    type: "text/javascript; charset=utf-8",
  },
  "/setup-steps.js": {
    file: setupStepsJs,
    type: "text/javascript; charset=utf-8",
  },
  "/setup.css": { file: setupCss, type: "text/css; charset=utf-8" },
  "/setup.js": { file: setupJs, type: "text/javascript; charset=utf-8" },
};

/** The brand's tokens, as the page reads them: the one source of its colours, less the Google Fonts import (the font is
 * served here instead: no request leaves the PC for the page). */
const TOKENS = readFileSync(tokensCss, "utf-8").replace(/^@import .*$/mu, "");

/** Life's L, in the page's own colour: the page inlines it (`currentColor`), so the mark is cream on black. */
const MARK = readFileSync(mark, "utf-8").replace(
  /fill="[^"]*"/u,
  'fill="currentColor"'
);

/** The setup catalog as the page imports it (`setup/setup-catalog.js` names it for Bun): computed per request so installing Codex and retrying refreshes visibility immediately. */
const catalogJs = () => `export default ${JSON.stringify(setupCatalogOf())};\n`;

const runSetupBody = z.object({
  args: z.array(z.string()).optional(),
  input: z.string().optional(),
});

type StartupRegistration = "checking" | "registered" | "failed" | "off";

/** The page's server: its address (with the key in its fragment), opening it at a step, and its stop. */
interface SetupServer {
  setStartupRegistration: (status: StartupRegistration) => void;
  /** Closes the server: the supervisor quitting. */
  close: () => void;
  /** The supervisor looked again: speech is installed or checked when his choice needs it (`speech-installation.ts`). */
  keepSpeech: () => void;
  /** Setup's page, its key in the fragment, and at `step` when the page should start on one. */
  open: (step?: string) => Promise<boolean>;
  /** The page's own address, with the key: what a second start of the supervisor opens. */
  url: string;
}

/** The arguments `init` takes, with their values: setup's one command with flags. */
const INIT_FLAGS = new Set([
  "--agent-access",
  "--draft-replies",
  "--email",
  "--engine",
  "--language",
  "--name",
  "--never-sleep",
  "--phone",
]);
/** What `init --engine` offers (`ENGINE_CHOICES`): memory on one engine, or memory on one and the agent service on the other. */
const ENGINES: readonly string[] = ENGINE_CHOICES;

/** Setup's commands that take no argument, and those whose words are the whole command. */
const NO_ARGUMENT_COMMANDS = new Set(["computer"]);
const WHOLE_COMMANDS = new Set([
  ...ENGINES.map((engine) => `ai ${engine}`),
  "agent-service providers",
  "backup check",
  "backup folders",
  "backup key-saved",
  "backup unsaved-key",
  "bridge restart",
  "computer-screen ocr-status",
  "computer-screen status",
  "pair --link",
  "sign-in codex",
  "sign-in codex install",
  "sign-in codex update",
  "sign-in codex remove",
  "sign-in codex models",
  "sign-in claude",
  "sign-in claude install",
  "sign-in openrouter",
  "sign-in openrouter credits",
  "sign-in openrouter key --stdin",
  "voice status",
]);

/** `init`'s flags and their values, as `cli.ts` takes them: a name, a supported engine, and the rest optional. */
function isInit(rest: readonly string[]): boolean {
  if (rest.length === 0 || rest.length % 2 !== 0) {
    return false;
  }
  const pairs: [string, string][] = Array.from(
    { length: rest.length / 2 },
    (_, i) => [rest[i * 2] ?? "", rest[i * 2 + 1] ?? ""]
  );
  const engine = pairs.filter(([flag]) => flag === "--engine");
  const booleans = pairs.filter(
    ([flag]) => flag === "--never-sleep" || flag === "--draft-replies"
  );
  return (
    pairs.every(
      ([flag, value]) =>
        INIT_FLAGS.has(flag) && !!value && !value.startsWith("--")
    ) &&
    pairs.some(([flag]) => flag === "--name") &&
    engine.length === 1 &&
    engine.every(([, value]) => value === "later" || ENGINES.includes(value)) &&
    booleans.every(([, value]) => value === "true" || value === "false")
  );
}

/** The commands that take one argument: the account, the folder. */
const ONE_ARG: Record<string, (arg: string) => boolean> = {
  "backup start": (arg) => !!arg,
  "computer-screen install-ocr": isValidBcp47Tag,
  "connect-google": (arg) => arg.includes("@"),
  "sign-in codex model": (arg) => {
    const trimmed = arg.trimStart();
    return trimmed.length > 0 && !trimmed.startsWith("-");
  },
};

/** `settings set <key> <json> --setup`, for a key setup changes. */
const isSetupSetting = ([
  command,
  verb,
  key = "",
  value,
  flag,
]: readonly string[]) =>
  command === "settings" &&
  verb === "set" &&
  SETUP_SETTINGS.has(key) &&
  value !== undefined &&
  value !== "" &&
  flag === "--setup";

const isWebAddressCommand = (rest: readonly string[]): boolean => {
  const [op, name] = rest;
  return (
    (rest.length === 1 && (op === "status" || op === "pick")) ||
    (rest.length === 2 &&
      (op === "pick" || op === "check" || op === "change") &&
      AddressLabel.safeParse(name).success)
  );
};

/** The voice step's commands (`life voice owner-…`): the helper checks their words, and only its owner's page runs them. */
const VOICE_STEP_ARGS: Record<string, number> = {
  "owner-clip": 2,
  "owner-confirm": 1,
  "owner-state": 0,
  "owner-turns": 1,
};
const isVoiceStepCommand = ([command, verb = "", ...rest]: readonly string[]) =>
  command === "voice" &&
  rest.length === VOICE_STEP_ARGS[verb] &&
  rest.every((arg) => arg !== "" && !arg.startsWith("-"));

const isSpeechJobCommand = (
  command: string,
  rest: readonly string[]
): boolean =>
  (command === "cancel-speech" || command === "retry-speech") &&
  rest.length === 1 &&
  typeof rest[0] === "string" &&
  /^[a-f0-9-]{36}$/.test(rest[0]);

const isSetupLanguagesCommand = (
  rest: readonly string[],
  bundled: () => boolean
): boolean => {
  if (
    rest.length !== 2 ||
    !(
      rest[1] === "mai" ||
      ((rest[1] === "local" || rest[1] === "hybrid") && bundled())
    )
  ) {
    return false;
  }
  try {
    parseSetupLanguages(rest[0] ?? "");
    return true;
  } catch {
    return false;
  }
};

const isMoveCommand = (rest: readonly string[]): boolean => {
  const [verb = "", arg = "", ...flags] = rest;
  if (
    rest.length === 1 &&
    (verb === "discover" ||
      verb === "status" ||
      verb === "summary" ||
      verb === "finish" ||
      verb === "prepare" ||
      verb === "resume")
  ) {
    return true;
  }
  if (verb === "prepare" && rest.length === 2 && arg === "--progress") {
    return true;
  }
  if (
    verb === "discover" &&
    rest.length === 2 &&
    arg.length > 0 &&
    !arg.startsWith("-")
  ) {
    return true;
  }
  if (verb === "restore" && arg.length > 0 && !arg.startsWith("-")) {
    const allowed = new Set(["--key-stdin", "--progress", "--takeover"]);
    return (
      flags.includes("--key-stdin") &&
      flags.length <= 3 &&
      new Set(flags).size === flags.length &&
      flags.every((f) => allowed.has(f))
    );
  }
  return false;
};

/**
 * Whether `args` is one of setup's commands, matched exactly: the page runs these and nothing else (`POST /run` refuses
 * the rest). One function, so the list has one home and one test.
 */
export function isSetupCommand(
  args: readonly string[],
  bundled = hasSpeechBundle
): boolean {
  const [command = "", ...rest] = args;
  if (command === "web-address") {
    return isWebAddressCommand(rest);
  }
  if (command === "move") {
    return isMoveCommand(rest);
  }
  if (
    WHOLE_COMMANDS.has(args.join(" ")) ||
    (rest.length === 0 && NO_ARGUMENT_COMMANDS.has(command))
  ) {
    return true;
  }
  if (isSpeechJobCommand(command, rest) || isVoiceStepCommand(args)) {
    return true;
  }
  if (command === "install-speech") {
    return rest.length === 1 && isSpeechModel(rest[0]) && bundled();
  }
  if (command === "setup-languages") {
    return isSetupLanguagesCommand(rest, bundled);
  }
  if (command === "init") {
    return isInit(rest);
  }
  if (args.length === 5 && isSetupSetting(args)) {
    return true;
  }
  if (args.length === 4 && args[3] === "--until-paired") {
    return command === "backup" && args[1] === "start" && args[2] !== "";
  }
  const one = ONE_ARG[args.slice(0, -1).join(" ")];
  return one?.(args.at(-1) ?? "") === true;
}

/** Whether a request's `Host` is this server's own address: anything else is a name that rebinds to loopback. */
const isOwnHost = (host: string | undefined, port: number) =>
  host === `127.0.0.1:${port}` || host === `localhost:${port}`;

/** Whether a POST comes from the page itself: its own origin, and no other. */
const isOwnOrigin = (origin: string | null, port: number) =>
  origin === `http://127.0.0.1:${port}` ||
  origin === `http://localhost:${port}`;

const INLINE_FILES: Record<string, { body: string; type: string }> = {
  "/tokens.css": { body: TOKENS, type: "text/css; charset=utf-8" },
  "/life-l.svg": { body: MARK, type: "image/svg+xml" },
};

/** The page's own files, as they are served: the tokens without their font import, the mark in the page's colour, the
 * setup catalog, and the rest of the bundle. Null for anything that is not one of them. */
function fileOf(pathname: string): Response | null {
  const window = overviewFileOf(
    pathname === "/status/overview/overview-draw.js"
      ? "/overview-draw.js"
      : pathname
  );
  if (window) {
    return window;
  }
  if (pathname === "/setup-catalog.js") {
    return new Response(catalogJs(), {
      headers: { "content-type": "text/javascript; charset=utf-8" },
    });
  }
  const file = STATIC[pathname];
  if (file) {
    return new Response(Bun.file(file.file), {
      headers: { "content-type": file.type },
    });
  }
  const inline = INLINE_FILES[pathname];
  if (inline) {
    return new Response(inline.body, {
      headers: { "content-type": inline.type },
    });
  }
  if (pathname === "/favicon.ico") {
    return new Response(undefined, { status: 204 });
  }
  return null;
}

/** Setup commands that need not trigger supervisor reconciliation: they only read state, or change only the embedded
 * T3's own (`agent-service providers`), which the supervisor doesn't run. */
const READ_ONLY_COMMANDS = new Set([
  "agent-service providers",
  "backup check",
  "backup folders",
  "backup unsaved-key",
  "computer",
  "computer-screen status",
  "pair --link",
  "sign-in codex models",
  "voice status",
]);

/** Commands that wait on him in a browser: Cancel, or leaving the page, stops them. Every other one that changes something
 * runs to its end once begun, so a tab closed or reloaded half-way never leaves half a setup, or a key nobody saw. */
const STOPS_WITH_PAGE = new Set(["agent-service", "connect-google", "sign-in"]);
/** How long a save may run: just past the page's own wait for it, or 5 minutes for Life's first setup and its AI, where
 * the page has none, so a hung one never holds up his next try. A backup
 * being made has none: its key must reach him, however late. */
const LIMITS_MS = new Map([
  ["ai", 5 * MIN],
  ["bridge", 2 * MIN],
  ["init", 5 * MIN],
  ["settings", MIN + 5 * SECOND],
  ["setup-languages", 2 * MIN + 5 * SECOND],
  ["voice", 50 * SECOND],
]);

const isReadOnlyCommand = (args: readonly string[]): boolean =>
  READ_ONLY_COMMANDS.has(args.join(" ")) ||
  (isVoiceStepCommand(args) && args[1] !== "owner-confirm") ||
  // `finish` ends the move's list alone: nothing for the supervisor to reconcile.
  (args[0] === "move" &&
    ["discover", "finish", "status", "summary"].includes(args[1] ?? "")) ||
  (args[0] === "web-address" && (args[1] === "status" || args[1] === "check"));

/** The last run of each command that finishes without the page, by its first word: a second one waits for it, so a
 * reloaded page never runs two at once. */
const createTurns = () => {
  const last = new Map<string, Promise<unknown>>();
  return async <T>(command: string, run: () => Promise<T>): Promise<T> => {
    const turn = (last.get(command) ?? Promise.resolve()).then(run, run);
    last.set(command, turn);
    return await turn;
  };
};

const forwardCommandLine = (
  line: string,
  send: (line: string) => void
): void => {
  // A line a command prints to open a page: this server opens it, and the page shows that it did.
  const opened = line.startsWith("open: ") ? line.slice(6).trim() : "";
  if (opened.startsWith("https://")) {
    openInBrowser(opened);
  }
  send(line);
};

async function runStreamedCommand(opts: {
  aroundMove?: <T>(task: () => Promise<T>) => Promise<T>;
  args: string[];
  input: string | undefined;
  onMutate: (() => void) | undefined;
  reporter: SetupReporter;
  reportingSaved?: (saved: boolean) => void;
  run: SetupRunner;
  send: (line: string) => void;
  signal: AbortSignal;
}): Promise<void> {
  const reported = opts.reporter.command(opts.args);
  // His "That's me" changes the voice server's own state: nothing for the supervisor to reconcile.
  const isReadOnly =
    isReadOnlyCommand(opts.args) || isVoiceStepCommand(opts.args);
  const isMoveQuiesce =
    opts.args[0] === "move" &&
    (opts.args[1] === "prepare" || opts.args[1] === "restore");
  let ended: Awaited<ReturnType<SetupRunner>> = { code: -1 };
  const execRun = () =>
    opts.run(
      opts.args,
      opts.input,
      (line: string): void => {
        reported.line();
        forwardCommandLine(line, opts.send);
      },
      opts.signal
    );
  try {
    ended =
      isMoveQuiesce && opts.aroundMove
        ? await opts.aroundMove(execRun)
        : await execRun();
  } finally {
    opts.reportingSaved?.(ended.code === 0);
    reported.end({
      ...ended,
      isAborted: opts.signal.aborted,
      isReadOnly,
      isRefused: ended.error === REFUSED_HELPER,
    });
  }
  const { code, error } = ended;
  // Another process changed the bridges: this one's own last check is out of date.
  if (code === 0 && opts.args[0] === "bridge") {
    forgetBridgeChecks();
  }
  if (code === 0 && !isReadOnly) {
    opts.onMutate?.();
  }
  if (error !== undefined && error !== "") {
    opts.send(`error: ${error}`);
  }
  opts.send(`exit: ${code}`);
}

const createCommandStream = (opts: {
  aroundMove?: <T>(task: () => Promise<T>) => Promise<T>;
  args: string[];
  input: string | undefined;
  onMutate: (() => void) | undefined;
  reporter: SetupReporter;
  reqSignal: AbortSignal;
  run: SetupRunner;
  turns: ReturnType<typeof createTurns>;
}): ReadableStream<Uint8Array> => {
  const [command = ""] = opts.args;
  const reportingSaved =
    isSetupSetting(opts.args) && opts.args[2] === "reporting.setup"
      ? opts.reporter.choosing(opts.args[3] === "true")
      : undefined;
  const limit = reportingSaved ? 15 * SECOND : LIMITS_MS.get(command);
  const isKept = !(
    STOPS_WITH_PAGE.has(command) || isReadOnlyCommand(opts.args)
  );
  const encoder = new TextEncoder();
  const abort = new AbortController();
  const onReqAbort = (): void => abort.abort();
  opts.reqSignal.addEventListener("abort", onReqAbort, { once: true });
  let isClosed = false;
  return new ReadableStream({
    cancel(): void {
      isClosed = true;
      abort.abort();
    },
    async start(controller): Promise<void> {
      const send = (line: string): void => {
        if (!isClosed) {
          controller.enqueue(encoder.encode(`${line}\n`));
        }
      };
      try {
        if (!isKept && opts.reqSignal.aborted) {
          return;
        }
        await (isKept
          ? opts.turns(command, () =>
              runStreamedCommand({
                ...opts,
                reportingSaved,
                send,
                signal:
                  limit !== undefined
                    ? AbortSignal.timeout(limit)
                    : new AbortController().signal,
              })
            )
          : runStreamedCommand({ ...opts, send, signal: abort.signal }));
      } finally {
        opts.reqSignal.removeEventListener("abort", onReqAbort);
        if (!isClosed) {
          isClosed = true;
          controller.close();
        }
      }
    },
  });
};

/** `POST /run`: one setup command, its lines streamed as they come, then its errors' last line and its exit. */
async function runSetupCommand(
  req: Request,
  run: SetupRunner,
  port: number,
  speech: ReturnType<typeof speechInstallation>,
  reporter: SetupReporter,
  turns: ReturnType<typeof createTurns>,
  onMutate?: () => void,
  aroundMove?: <T>(task: () => Promise<T>) => Promise<T>
): Promise<Response> {
  if (!isOwnOrigin(req.headers.get("origin"), port)) {
    return text("not our page", 403);
  }
  const body = runSetupBody.safeParse(await req.json().catch(() => ({})));
  const args = body.success ? (body.data.args ?? []) : [];
  if (!isSetupCommand(args)) {
    return text("not a setup command", 403);
  }
  if (
    args[0] === "install-speech" ||
    args[0] === "cancel-speech" ||
    args[0] === "retry-speech"
  ) {
    const error = speech.command(args[0], args[1] ?? "");
    return text(
      error !== undefined && error !== ""
        ? `error: ${error}\nexit: 1\n`
        : "exit: 0\n",
      200
    );
  }
  if (args[0] === "setup-languages" && args[2] === "mai") {
    speech.choseCloud();
  }
  const input = body.success ? body.data.input : undefined;
  const stream = createCommandStream({
    aroundMove,
    args,
    input,
    onMutate,
    reporter,
    reqSignal: req.signal,
    run,
    turns,
  });
  return new Response(stream, {
    headers: {
      "cache-control": "no-store",
      "content-type": "text/plain; charset=utf-8",
    },
  });
}

/**
 * Serves setup's page on 127.0.0.1, on a port of the system's choosing (`port: 0`): its files, the integrations, a QR of
 * the phone's link, `GET /app` and `GET /settings` (the same answers `life app` and `life settings` print, read in this
 * process rather than started as two children), `POST /run`, which runs one setup command and streams its lines, and
 * `POST /event`, the step the page shows (setup's progress report, `setup-reporting.ts`).
 * Every call but the page's own files carries the local key as a bearer, a POST also its own origin, and every request
 * this server's own `Host`.
 */
export function serveSetup(
  run: SetupRunner = runHelper,
  onMutate?: () => void,
  reporter: SetupReporter = createSetupReporter(),
  isAdmitted: () => boolean = () => true,
  overviewHost?: OverviewPageHost,
  signInHost: NetworkSignInHost = NETWORK_SIGN_IN_HOST,
  aroundMove?: <T>(task: () => Promise<T>) => Promise<T>,
  cursorDir: string = MACHINE_DIR
): SetupServer {
  let startupRegistration: StartupRegistration = "checking";
  const key = keyRefusal();
  // Never send the QR proofs as text to the page or let them enter a request URL.
  let qr: { handle: string; svg: string; expires: number } | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  const setupRun: SetupRunner = (args, input, onLine, signal) => {
    if (args.join(" ") !== "pair --link")
      return run(args, input, onLine, signal);
    const expires = clock().getTime() + PAIRING_MS;
    return run(
      args,
      input,
      (line) => {
        if (!line.startsWith("life://pair?")) return;
        const code = new URL(line).searchParams.get("code");
        if (code === null || code === "") return;
        const handle = crypto.randomUUID();
        const svg = renderSVG(line, {
          blackColor: "black",
          whiteColor: "transparent",
        });
        qr = { handle, svg, expires };
        clearTimeout(expiry);
        expiry = setTimeout(() => {
          qr = undefined;
        }, PAIRING_MS);
        onLine(`life://pair?${new URLSearchParams({ code, qr: handle })}`);
      },
      signal
    );
  };
  const speech = speechInstallation(run, reporter, onMutate, () => {
    openAt("langs").catch((error: unknown) => {
      log("run.error", { ...errorOf(error), step: "open_page" });
    });
  });
  const turns = createTurns();
  // The port the system chose, known once the listener has it: every request comes after that.
  let port = 0;
  const overview = overviewRoutes({
    host: { platform: WINDOWS_HOST, ...overviewHost },
    isOwnPage: (req) => isOwnOrigin(req.headers.get("origin"), port),
    onMutate,
    run,
  });
  // The rows are read again right after: never from the check made before he signed in or out.
  const onSignInChanged = () => {
    forgetBridgeChecks();
    onMutate?.();
  };
  const app = new Hono()
    .use(async (c, next): Promise<Response | undefined> => {
      if (!isOwnHost(c.req.header("host"), port)) {
        return text("not this address", 421);
      }
      const file = fileOf(c.req.path);
      if (file) {
        return file;
      }
      const refused = await key(c.req.raw);
      if (refused) {
        return refused;
      }
      if (!isAdmitted()) {
        return text("Life is still updating its data. Try again shortly.", 503);
      }
      await next();
      if (c.req.path === "/status/overview") {
        const consent = settings().reporting?.diagnostics;
        if (Array.isArray(consent))
          c.header("Life-Diagnostics-Since", String(consent[1]));
      }
      return undefined;
    })
    // What the page asks is small. An upload counts its own bytes (`whatsapp-import.ts`, `export-upload.ts`).
    .on(
      "POST",
      [
        "/run",
        "/event",
        "/setup-cursor",
        "/activity-confirm",
        "/ui-failure",
        "/network/sign-in",
        "/overview/press",
        "/overview/import",
        "/status/settings",
      ],
      bodyLimit({
        maxSize: 1024 * 1024,
        onError: () => text("too large", 413),
      })
    )
    .post("/whatsapp/import", async (c) => {
      if (!isOwnOrigin(c.req.header("origin") ?? null, port)) {
        return text("not this page", 403);
      }
      try {
        const result = await importWhatsappUpload(c.req.raw);
        if (result.ok) {
          onMutate?.();
        }
        return result;
      } catch {
        return text("Could not import WhatsApp chat.", 500);
      }
    })
    .get("/app", async () => {
      const answer = appAnswer();
      const activityConfirmations = readActivityConfirmations();
      reporter.progress();
      return Response.json({
        ...answer,
        activityConfirmations,
        startupRegistration,
        speechJob: speech.status(),
        phonePairProblem: phonePairProblemOf(connectorOrigin(), {
          hasMacLink: await hasPhoneLink(),
          windows: true,
        }),
      });
    })
    .post("/activity-confirm", async (c) => {
      if (!isOwnOrigin(c.req.header("origin") ?? null, port))
        return text("not our page", 403);
      const asked = z
        .strictObject({ clientId: z.string().min(1) })
        .safeParse(await c.req.json().catch(() => null));
      if (!asked.success) return text("not a phone", 400);
      try {
        const qr = issueActivityConfirmation(asked.data.clientId);
        if (!qr) return text("confirmation unavailable", 409);
        const svg = renderSVG(qr.link, {
          blackColor: "black",
          whiteColor: "transparent",
        });
        return Response.json(
          { svg, expiresAt: qr.expiresAt },
          { headers: { "cache-control": "no-store" } }
        );
      } catch {
        return text("confirmation unavailable", 503);
      }
    })
    .get("/settings", () => Response.json(settings()))
    .get("/approvals", () => {
      const now = clock().getTime();
      const approvals = [...readAll().values()]
        .filter((d) => d.runtimeApproval !== undefined)
        .map((d) => ({
          context: d.context,
          continuedAt: d.continuedAt,
          deadline: d.deadline,
          id: d.id,
          options: d.options.map((o) => ({ id: o.id, label: o.label })),
          question: d.question,
          runtimeApproval: d.runtimeApproval,
          state:
            d.withdrawn !== undefined
              ? "withdrawn"
              : d.answer !== undefined
                ? "answered"
                : Date.parse(d.deadline) <= now
                  ? "lapsed"
                  : "open",
        }));
      return Response.json({ approvals });
    })
    .post("/approvals/:id/answer", async (c) => {
      if (!isOwnOrigin(c.req.header("origin") ?? null, port)) {
        return text("not our page", 403);
      }
      const body: unknown = await c.req.json().catch(() => null);
      const option =
        isObject(body) && typeof body.option === "string"
          ? body.option
          : undefined;
      if (!option || !["allow", "allow_task", "deny"].includes(option)) {
        return text("invalid approval option", 400);
      }
      const id = c.req.param("id");
      if (readAll().get(id)?.runtimeApproval === undefined) {
        return text("approval request not found", 404);
      }
      try {
        const result = await answerWithResult(
          id,
          { options: [option] },
          {
            isMacApp: true,
            reader: { kind: "owner" },
            report: () => undefined,
          }
        );
        return Response.json({ done: true, result });
      } catch (error) {
        return text(
          error instanceof Error ? error.message : "approval failed",
          400
        );
      }
    })
    .post("/approvals/:id/continue", async (c) => {
      if (!isOwnOrigin(c.req.header("origin") ?? null, port)) {
        return text("not our page", 403);
      }
      const id = c.req.param("id");
      try {
        const res = await fetch(
          `http://127.0.0.1:${AGENT_TOOL_PORT}${RUNTIME_APPROVAL_CONTINUE_PATH}`,
          {
            body: JSON.stringify({ id }),
            headers: {
              authorization: `Bearer ${localKey()}`,
              "content-type": "application/json",
            },
            method: "POST",
            signal: AbortSignal.timeout(5000),
          }
        );
        return new Response(await res.text(), {
          headers: {
            "content-type":
              res.headers.get("content-type") ?? "application/json",
          },
          status: res.status,
        });
      } catch {
        return text("Agent service is unavailable right now.", 503);
      }
    })
    .get("/setup-cursor", () =>
      Response.json({ step: readSetupCursor(cursorDir) })
    )
    .post("/setup-cursor", async (c) => {
      if (!isOwnOrigin(c.req.header("origin") ?? null, port)) {
        return text("not our page", 403);
      }
      const asked: unknown = await c.req.json().catch(() => null);
      if (!isObject(asked) || !("step" in asked)) {
        return text("not a setup cursor", 400);
      }
      const { step } = asked;
      if (step !== null && !isSetupCursor(step)) {
        return text("not a setup cursor", 400);
      }
      writeSetupCursor(step, cursorDir);
      return new Response(undefined, { status: 204 });
    })
    .get("/integrations", async () => Response.json(await integrationsNow()))
    .get("/qr", (c) => {
      if (
        !qr ||
        qr.expires <= clock().getTime() ||
        c.req.header("Life-QR") !== qr.handle
      )
        return text("pairing code unavailable", 404);
      return new Response(qr.svg, {
        headers: {
          "content-type": "image/svg+xml",
          "cache-control": "no-store",
        },
      });
    })
    .post("/run", (c) =>
      runSetupCommand(
        c.req.raw,
        setupRun,
        port,
        speech,
        reporter,
        turns,
        onMutate,
        aroundMove
      )
    )
    // One step of a messaging network's sign-in, on the Messaging page (`setup-network-sign-in.ts`).
    .post("/network/sign-in", (c) =>
      isOwnOrigin(c.req.header("origin") ?? null, port)
        ? networkSignInLines(c.req.raw, signInHost, onSignInChanged)
        : text("not our page", 403)
    )
    // The page reached a step: reported while setup is unfinished and `reporting.setup` is on (`setup-reporting.ts`).
    .post("/event", async (c) => {
      if (!isOwnOrigin(c.req.header("origin") ?? null, port)) {
        return text("not our page", 403);
      }
      const asked: unknown = await c.req.json().catch(() => ({}));
      return reporter.step(isObject(asked) ? asked.step : undefined)
        ? new Response(undefined, { status: 204 })
        : text("not a setup step", 400);
    })
    // Post-setup UI failure/retry observation from the Windows overview page (`reporting.diagnostics`).
    .post("/ui-failure", async (c) => {
      if (!isOwnOrigin(c.req.header("origin") ?? null, port)) {
        return text("not our page", 403);
      }
      const asked: unknown = await c.req.json().catch(() => null);
      const parsed = UiFailureEvent.extend({
        at: z.int().nonnegative(),
      }).safeParse(isObject(asked) ? { ...asked, platform: "windows" } : null);
      if (!parsed.success || parsed.data.at > clock().getTime()) {
        return text("not a ui failure", 400);
      }
      const { at, ...report } = parsed.data;
      reportToDeveloper(LIFE_STATE_DIR, report, at);
      return new Response(undefined, { status: 204 });
    })
    .route("/", overview.app)
    .notFound(() => text("not found", 404));
  const server = Bun.serve({
    // No stack traces or source in an error page: this answers setup, before any key.
    development: false,
    fetch: app.fetch,
    hostname: "127.0.0.1",
    // A command can be silent for minutes (a sign-in waiting for his browser, a backup): never cut it.
    idleTimeout: 0,
    // Each route has its own limit: an assistant's export is far over Bun's.
    maxRequestBodySize: Number.MAX_SAFE_INTEGER,
    port: 0,
  });
  port = server.port ?? 0;
  const url = `http://127.0.0.1:${port}/#${localKey()}`;
  const openAt = (step?: string) => openInBrowser(setupPageUrlOf(url, step));
  return {
    close: () => {
      clearTimeout(expiry);
      qr = undefined;
      speech.cancel();
      overview.close();
      return server.stop(true);
    },
    keepSpeech: () => speech.keepSpeech(),
    open: openAt,
    setStartupRegistration: (status) => {
      startupRegistration = status;
    },
    url,
  };
}
