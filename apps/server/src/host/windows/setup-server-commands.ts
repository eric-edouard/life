import { readFileSync } from "node:fs";

import { AddressLabel } from "@life/web-relay/wire";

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
import { ENGINE_CHOICES } from "../../core/engine";
import { isValidBcp47Tag } from "../platform/bcp47";
import { hasSpeechBundle, isSpeechModel } from "../platform/speech-windows";
import { SETUP_SETTINGS } from "../settings/setup-settings";
import { parseSetupLanguages } from "../setup/setup-languages";
import { setupCatalogOf } from "../status/app-answer";
import pageClockJs from "./page-clock.js" with { type: "file" };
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

import tokensCss from "../../../../../assets/brand/tokens.css" with { type: "file" };
import setupCss from "./setup/setup.css" with { type: "file" };

/** The page itself: Bun types an `.html` import as a bundle, and with `type: "file"` it is the file's path, as the
 * icons' are. */
const PAGE = setupHtml as unknown as string;

/** Setup's page: its static files, embedded in the exe (`with { type: "file" }`) and served as they are. */
export const SETUP_STATIC_FILES: Record<
  string,
  { file: string; type: string }
> = {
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
export const SETUP_TOKENS_CSS = readFileSync(tokensCss, "utf-8").replace(
  /^@import .*$/mu,
  ""
);

/** Life's L, in the page's own colour: the page inlines it (`currentColor`), so the mark is cream on black. */
export const SETUP_MARK_SVG = readFileSync(mark, "utf-8").replace(
  /fill="[^"]*"/u,
  'fill="currentColor"'
);

/** The setup catalog as the page imports it (`setup/setup-catalog.js` names it for Bun): computed per request so installing Codex and retrying refreshes visibility immediately. */
export const catalogJs = () =>
  `export default ${JSON.stringify(setupCatalogOf())};\n`;

/** The arguments `init` takes, with their values: setup's one command with flags. */
const INIT_FLAGS = new Set([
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
export const isSetupSetting = ([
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
export const isVoiceStepCommand = ([
  command,
  verb = "",
  ...rest
]: readonly string[]) =>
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
  const one = ONE_ARG[args.slice(0, -1).join(" ")];
  return one?.(args.at(-1) ?? "") === true;
}
