import { readFileSync } from "node:fs";
import { renderSVG } from "uqr";
import manrope from "../../../../../apps/mac/Fonts/Manrope.ttf" with {
  type: "file",
};
import mark from "../../../../../assets/brand/life-l.svg" with { type: "file" };
import tokensCss from "../../../../../assets/brand/tokens.css" with {
  type: "file",
};
import { IS_COMPILED_HELPER } from "../../core/paths";
import { readSettings } from "../../core/settings";
import { appAnswer } from "../app-answer";
import { text } from "../http/http";
import { keyRefusal, localKey } from "../http/local-key";
import { integrationsNow } from "../integrations";
import setupHtml from "./setup/index.html" with { type: "file" };
import setupCss from "./setup/setup.css" with { type: "file" };
import setupJs from "./setup/setup.js" with { type: "file" };

// Setup's page on Windows: the Mac's setup window, as a page the supervisor serves on 127.0.0.1 alone (`serveSetup`),
// behind the local key (`http/local-key.ts`) and with its own origin checked, so no other page and no rebinding name reaches
// it. The page runs setup's helper commands (`POST /run`, one at a time, allowlisted below) and reads the integrations, the
// app's answer and the settings in process:
// nothing of it is read from the source tree, and nothing of it leaves the PC. The task's own page is `setup/index.html`.

/** The page itself: Bun types an `.html` import as a bundle, and with `type: "file"` it is the file's path, as the
 * icons' are. */
const PAGE = setupHtml as unknown as string;

/** Setup's page: its static files, embedded in the exe (`with { type: "file" }`) and served as they are. */
const STATIC: Record<string, { file: string; type: string }> = {
  "/": { file: PAGE, type: "text/html; charset=utf-8" },
  "/Manrope.ttf": { file: manrope, type: "font/ttf" },
  "/setup.css": { file: setupCss, type: "text/css; charset=utf-8" },
  "/setup.js": { file: setupJs, type: "text/javascript; charset=utf-8" },
};

/** The brand's tokens, as the page reads them: the one source of its colours, less the Google Fonts import (the font is
 * served here instead: no request leaves the PC for the page). */
const TOKENS = readFileSync(tokensCss, "utf8").replace(/^@import .*$/m, "");

/** Life's L, in the page's own colour: the page inlines it (`currentColor`), so the mark is cream on black. */
const MARK = readFileSync(mark, "utf8").replace(
  /fill="[^"]*"/,
  'fill="currentColor"'
);

/** What a setup command answers, line by line, and the last line of its errors. */
export type SetupRunner = (
  args: string[],
  input: string | undefined,
  onLine: (line: string) => void
) => Promise<{ code: number; error?: string }>;

/** The page's server: its address (with the key in its fragment), opening it at a step, and its stop. */
export interface SetupServer {
  /** Closes the server: the supervisor quitting. */
  close: () => void;
  /** Setup's page, its key in the fragment, and at `step` when the page should start on one. */
  open: (step?: string) => void;
  /** The page's own address, with the key: what a second start of the supervisor opens. */
  url: string;
}

/** This program: the compiled `life.exe`, or a checkout's bun and its entry. */
const SELF = process.execPath;
const ENTRY = process.argv[1] as string;

/** Arguments for `args` run by this same program, never a second copy of Life's code. */
export const helperArgsOf = (args: string[]) =>
  IS_COMPILED_HELPER ? [SELF, ...args] : [SELF, ENTRY, ...args];

/**
 * Opens `url` in his browser: `explorer.exe` hands it to the default one and leaves, so a start that leaves at once
 * (`superviseCommand`) waits until the browser has been told.
 */
export const openInBrowser = (
  url: string,
  spawn: (args: string[]) => { exited: Promise<unknown> } = (args) =>
    Bun.spawn(args, { windowsHide: true })
) => spawn(["explorer.exe", url]).exited;

/** The arguments `init` takes, with their values: setup's one command with flags. */
const INIT_FLAGS = new Set(["--email", "--engine", "--language", "--name"]);
/** What `init --engine` offers (`ENGINE_CHOICES`): memory on one engine, or memory on one and the desk on the other. */
const ENGINES = ["both", "claude", "openrouter"];

/** Setup's commands that take no argument, and those whose arguments are fixed, as their words. */
const PLAIN = new Set(["computer"]);
const WHOLE = new Set([
  "ai both",
  "ai claude",
  "ai openrouter",
  "backup folders",
  "pair --link",
  "sign-in claude",
  "sign-in claude install",
  "sign-in openrouter",
  "voice key elevenLabsKey",
  "voice language-mode scribe",
  "voice start",
  "voice status",
]);

/** `init`'s flags and their values, as `cli.ts` takes them: a name, an engine of the three, and the rest optional. */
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

/** The commands that take one argument: the account, the folder, the JSON a settings write carries. */
const ONE_ARG: Record<string, (arg: string) => boolean> = {
  "backup start": (arg) => !!arg,
  "connect-google": (arg) => arg.includes("@"),
  "settings set": (arg) => !!arg,
};

/**
 * Whether `args` is one of setup's commands, matched exactly: the page runs these and nothing else (`POST /run` refuses
 * the rest). One function, so the list has one home and one test.
 */
export function isSetupCommand(args: readonly string[]): boolean {
  const [command = "", ...rest] = args;
  const words = args.join(" ");
  if (WHOLE.has(words) || (rest.length === 0 && PLAIN.has(command))) {
    return true;
  }
  if (command === "init") {
    return isInit(rest);
  }
  const one = ONE_ARG[args.slice(0, -1).join(" ")];
  return one?.(args.at(-1) ?? "") === true;
}

/** Whether a request's `Host` is this server's own address: anything else is a name that rebinds to loopback. */
const isOwnHost = (host: string | null, port: number) =>
  host === `127.0.0.1:${port}` || host === `localhost:${port}`;

/** Whether a POST comes from the page itself: its own origin, and no other. */
const isOwnOrigin = (origin: string | null, port: number) =>
  origin === `http://127.0.0.1:${port}` ||
  origin === `http://localhost:${port}`;

/** Lines of a stream, each handed to `onLine` as it comes: a command's output, the tray's clicks. */
export async function onLines(
  stream: ReadableStream<Uint8Array>,
  onLine: (line: string) => void
) {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      onLine(line);
    }
  }
  if (buffer) {
    onLine(buffer);
  }
}

/** One helper command of setup's, its stdout lines as they come and the last line of its errors. */
const runHelper: SetupRunner = async (args, input, onLine) => {
  const child = Bun.spawn(helperArgsOf(args), {
    env: process.env,
    stderr: "pipe",
    stdin: input === undefined ? "ignore" : "pipe",
    stdout: "pipe",
    windowsHide: true,
  });
  if (input !== undefined && child.stdin) {
    child.stdin.write(input);
    await child.stdin.end();
  }
  let error = "";
  const errors = onLines(child.stderr, (line) => {
    if (line.trim()) {
      error = line;
    }
  });
  await onLines(child.stdout, onLine);
  await errors;
  return { code: await child.exited, ...(error ? { error } : {}) };
};

/** The page's own files, as they are served: the tokens without their font import, the mark in the page's colour, and
 * the rest of the bundle. Null for anything that is not one of them. */
function fileOf(pathname: string): Response | null {
  const file = STATIC[pathname];
  if (file) {
    return new Response(Bun.file(file.file), {
      headers: { "content-type": file.type },
    });
  }
  if (pathname === "/tokens.css") {
    return new Response(TOKENS, {
      headers: { "content-type": "text/css; charset=utf-8" },
    });
  }
  if (pathname === "/life-l.svg") {
    return new Response(MARK, {
      headers: { "content-type": "image/svg+xml" },
    });
  }
  if (pathname === "/favicon.ico") {
    return new Response(null, { status: 204 });
  }
  return null;
}

/** `POST /run`: one setup command, its lines streamed as they come, then its errors' last line and its exit. */
async function runSetupCommand(req: Request, run: SetupRunner, port: number) {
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
export function serveSetup(run: SetupRunner = runHelper): SetupServer {
  const key = keyRefusal();
  const server = Bun.serve({
    fetch: async (req): Promise<Response> => {
      const port = server.port ?? 0;
      if (!isOwnHost(req.headers.get("host"), port)) {
        return text("not this address", 421);
      }
      const { pathname, searchParams } = new URL(req.url);
      const file = fileOf(pathname);
      if (file) {
        return file;
      }
      const refused = await key(req);
      if (refused) {
        return refused;
      }
      if (pathname === "/app") {
        return Response.json(appAnswer());
      }
      if (pathname === "/settings") {
        // Read fresh: setup's `init` and `settings set` run in their own processes and write it.
        return Response.json(readSettings());
      }
      if (pathname === "/integrations") {
        return Response.json(await integrationsNow());
      }
      if (pathname === "/qr") {
        const code = searchParams.get("text") ?? "";
        return new Response(
          renderSVG(code, {
            blackColor: "black",
            // The page's cream shows between the squares, and stays the quiet zone a camera needs.
            whiteColor: "transparent",
          }),
          { headers: { "content-type": "image/svg+xml" } }
        );
      }
      return pathname === "/run" && req.method === "POST"
        ? await runSetupCommand(req, run, port)
        : text("not found", 404);
    },
    hostname: "127.0.0.1",
    // A command can be silent for minutes (a sign-in waiting for his browser, `voice start`, a backup): never cut it.
    idleTimeout: 0,
    port: 0,
  });
  const url = `http://127.0.0.1:${server.port ?? 0}/#${localKey()}`;
  return {
    close: () => server.stop(true),
    open: (step) => openInBrowser(step ? `${url}&step=${step}` : url),
    url,
  };
}
