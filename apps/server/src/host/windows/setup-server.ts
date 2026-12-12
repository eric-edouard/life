import { readFileSync } from "node:fs";
import { Hono } from "hono";
import { renderSVG } from "uqr";
import mark from "../../../../../assets/brand/life-l.svg" with { type: "file" };
import tokensCss from "../../../../../assets/brand/tokens.css" with {
  type: "file",
};
import dmSans from "../../../../../assets/fonts/DMSans.ttf" with {
  type: "file",
};
import { settings } from "../../core/settings";

import {
  connectorOrigin,
  phonePairProblemOf,
  text,
} from "../connector/connector-http";
import { keyRefusal, localKey } from "../connector/local-key";
import { integrationsNow } from "../integrations/integrations";
import { SETUP_SETTINGS } from "../settings/setup-settings";
import { ENGINE_CHOICES } from "../setup/init";
import { parseSetupLanguages } from "../setup/setup-languages";
import { appAnswer, setupCatalogOf } from "../status/app-answer";
import type { SetupRunner } from "./children";
import { openInBrowser, runHelper, setupPageUrlOf } from "./children";
import setupHtml from "./setup/index.html" with { type: "file" };
import setupCss from "./setup/setup.css" with { type: "file" };
import setupJs from "./setup/setup.js" with { type: "file" };
import setupRunJs from "./setup/setup-run.js" with { type: "file" };
import setupStateJs from "./setup/setup-state.js" with { type: "file" };
import setupStepsJs from "./setup/setup-steps.js" with { type: "file" };

// Setup's page on Windows: the Mac's setup window, as a page the supervisor serves on 127.0.0.1 alone (`serveSetup`),
// behind the local key (`http/local-key.ts`) and with its own origin checked, so no other page and no rebinding name reaches
// it. The page runs setup's helper commands (`POST /run`, allowlisted below) and reads the integrations, the app's answer
// and the settings in process: nothing of it is read from the source tree, and nothing of it leaves the PC. The page's own
// files are in `setup/`; the processes it starts are `children.ts`.

/** The page itself: Bun types an `.html` import as a bundle, and with `type: "file"` it is the file's path, as the
 * icons' are. */
const PAGE = setupHtml as unknown as string;

/** Setup's page: its static files, embedded in the exe (`with { type: "file" }`) and served as they are. */
const STATIC: Record<string, { file: string; type: string }> = {
  "/": { file: PAGE, type: "text/html; charset=utf-8" },
  "/DMSans.ttf": { file: dmSans, type: "font/ttf" },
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
const TOKENS = readFileSync(tokensCss, "utf8").replace(/^@import .*$/mu, "");

/** Life's L, in the page's own colour: the page inlines it (`currentColor`), so the mark is cream on black. */
const MARK = readFileSync(mark, "utf8").replace(
  /fill="[^"]*"/u,
  'fill="currentColor"'
);

/** The setup catalog as the page imports it (`setup/setup-catalog.js` names it for Bun): the page can't reach `core/`. */
const CATALOG_JS = `export default ${JSON.stringify(setupCatalogOf())};\n`;

/** The page's server: its address (with the key in its fragment), opening it at a step, and its stop. */
interface SetupServer {
  /** Closes the server: the supervisor quitting. */
  close: () => void;
  /** Setup's page, its key in the fragment, and at `step` when the page should start on one. */
  open: (step?: string) => void;
  /** The page's own address, with the key: what a second start of the supervisor opens. */
  url: string;
}

/** The arguments `init` takes, with their values: setup's one command with flags. */
const INIT_FLAGS = new Set([
  "--email",
  "--engine",
  "--language",
  "--name",
  "--phone",
]);
/** What `init --engine` offers (`ENGINE_CHOICES`): memory on one engine, or memory on one and the agent service on the other. */
const ENGINES: readonly string[] = ENGINE_CHOICES;

/** Setup's commands that take no argument, and those whose words are the whole command. */
const NO_ARGUMENT_COMMANDS = new Set(["computer"]);
const WHOLE_COMMANDS = new Set([
  ...ENGINES.map((engine) => `ai ${engine}`),
  "backup folders",
  "pair --link",
  "sign-in codex",
  "sign-in claude",
  "sign-in claude install",
  "sign-in openrouter",
  "voice key elevenLabsKey",
  "voice start",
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
  return (
    pairs.every(
      ([flag, value]) =>
        INIT_FLAGS.has(flag) && !!value && !value.startsWith("--")
    ) &&
    pairs.some(([flag]) => flag === "--name") &&
    engine.every(([, value]) => ENGINES.includes(value))
  );
}

/** The commands that take one argument: the account, the folder. */
const ONE_ARG: Record<string, (arg: string) => boolean> = {
  "backup start": (arg) => !!arg,
  "connect-google": (arg) => arg.includes("@"),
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
  !!value &&
  flag === "--setup";

/**
 * Whether `args` is one of setup's commands, matched exactly: the page runs these and nothing else (`POST /run` refuses
 * the rest). One function, so the list has one home and one test.
 */
export function isSetupCommand(args: readonly string[]): boolean {
  const [command = "", ...rest] = args;
  const words = args.join(" ");
  if (
    WHOLE_COMMANDS.has(words) ||
    (rest.length === 0 && NO_ARGUMENT_COMMANDS.has(command))
  ) {
    return true;
  }
  if (command === "setup-languages" && rest.length === 1) {
    try {
      parseSetupLanguages(rest[0] ?? "");
      return true;
    } catch {
      return false;
    }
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

/** Whether a request's `Host` is this server's own address: anything else is a name that rebinds to loopback. */
const isOwnHost = (host: string | undefined, port: number) =>
  host === `127.0.0.1:${port}` || host === `localhost:${port}`;

/** Whether a POST comes from the page itself: its own origin, and no other. */
const isOwnOrigin = (origin: string | null, port: number) =>
  origin === `http://127.0.0.1:${port}` ||
  origin === `http://localhost:${port}`;

const INLINE_FILES: Record<string, { body: string; type: string }> = {
  "/setup-catalog.js": {
    body: CATALOG_JS,
    type: "text/javascript; charset=utf-8",
  },
  "/tokens.css": { body: TOKENS, type: "text/css; charset=utf-8" },
  "/life-l.svg": { body: MARK, type: "image/svg+xml" },
};

/** The page's own files, as they are served: the tokens without their font import, the mark in the page's colour, the
 * setup catalog, and the rest of the bundle. Null for anything that is not one of them. */
function fileOf(pathname: string): Response | null {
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

/** Setup commands that only read state and need not trigger supervisor reconciliation. */
const READ_ONLY_COMMANDS = new Set([
  "backup folders",
  "computer",
  "pair --link",
  "voice status",
]);

/** `POST /run`: one setup command, its lines streamed as they come, then its errors' last line and its exit. */
async function runSetupCommand(
  req: Request,
  run: SetupRunner,
  port: number,
  onMutate?: () => void
) {
  if (!isOwnOrigin(req.headers.get("origin"), port)) {
    return text("not our page", 403);
  }
  const asked = (await req.json().catch(() => ({}))) as {
    args?: unknown;
    input?: unknown;
  };
  const args = Array.isArray(asked.args) ? (asked.args as string[]) : [];
  if (!isSetupCommand(args)) {
    return text("not a setup command", 403);
  }
  const input = typeof asked.input === "string" ? asked.input : undefined;
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (line: string) =>
        controller.enqueue(encoder.encode(`${line}\n`));
      const { code, error } = await run(args, input, (line) => {
        // A line a command prints to open a page: this server opens it, and the page shows that it did.
        const opened = line.startsWith("open: ") ? line.slice(6).trim() : "";
        if (opened.startsWith("https://")) {
          openInBrowser(opened);
        }
        send(line);
      });
      if (code === 0 && !READ_ONLY_COMMANDS.has(args.join(" "))) {
        onMutate?.();
      }
      if (error) {
        send(`error: ${error}`);
      }
      send(`exit: ${code}`);
      controller.close();
    },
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
 * process rather than started as two children), and `POST /run`, which runs one setup command and streams its lines.
 * Every call but the page's own files carries the local key as a bearer, a POST also its own origin, and every request
 * this server's own `Host`.
 */
export function serveSetup(
  run: SetupRunner = runHelper,
  onMutate?: () => void
): SetupServer {
  const key = keyRefusal();
  // The port the system chose, known once the listener has it: every request comes after that.
  let port = 0;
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
      await next();
      return undefined;
    })
    .get("/app", () =>
      Response.json({
        ...appAnswer(),
        phonePairProblem: phonePairProblemOf(connectorOrigin(), {
          hasMacLink: false,
          windows: true,
        }),
      })
    )
    .get("/settings", () => Response.json(settings()))
    .get("/integrations", async () => Response.json(await integrationsNow()))
    .get("/qr", (c) => {
      const code = c.req.query("text") ?? "";
      return new Response(
        renderSVG(code, {
          blackColor: "black",
          // The page's cream shows between the squares, and stays the quiet zone a camera needs.
          whiteColor: "transparent",
        }),
        { headers: { "content-type": "image/svg+xml" } }
      );
    })
    .post("/run", (c) => runSetupCommand(c.req.raw, run, port, onMutate))
    .notFound(() => text("not found", 404));
  const server = Bun.serve({
    // No stack traces or source in an error page: this answers setup, before any key.
    development: false,
    fetch: app.fetch,
    hostname: "127.0.0.1",
    // A command can be silent for minutes (a sign-in waiting for his browser, `voice start`, a backup): never cut it.
    idleTimeout: 0,
    port: 0,
  });
  port = server.port ?? 0;
  const url = `http://127.0.0.1:${port}/#${localKey()}`;
  return {
    close: () => server.stop(true),
    open: (step) => openInBrowser(setupPageUrlOf(url, step)),
    url,
  };
}
