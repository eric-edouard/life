import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { renderSVG } from "uqr";
import { z } from "zod";

import { clock, MIN, SECOND } from "../../core/clock";
import {
  reportToDeveloper,
  UiFailureEvent,
} from "../../core/developer-reporting";
import { isObject } from "../../core/json";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR } from "../../core/paths";
import { MACHINE_DIR } from "../../core/platform";
import { settings } from "../../core/settings";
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
import {
  isOwnLoopbackHost,
  isOwnLoopbackOrigin,
  keyRefusal,
  localAdmission,
  localKey,
} from "../connector/local-key";
import { PAIRING_MS } from "../connector/oauth-store";
import { BRAND_INLINE_ASSETS } from "../design/web-brand-assets";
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
import {
  isSetupCursor,
  readSetupCursor,
  writeSetupCursor,
} from "../setup/setup-cursor";
import type { SetupReporter } from "../setup/setup-reporting";
import { createSetupReporter } from "../setup/setup-reporting";
import { appAnswer } from "../status/app-answer";
import type { OverviewPageHost } from "../status/overview/overview-page";
import {
  overviewFileOf,
  overviewRoutes,
} from "../status/overview/overview-page";
import type { NetworkSignInHost } from "./setup-network-sign-in";
import {
  NETWORK_SIGN_IN_HOST,
  networkSignInLines,
} from "./setup-network-sign-in";
import {
  catalogJs,
  isSetupCommand,
  isSetupSetting,
  isVoiceStepCommand,
  SETUP_STATIC_FILES as STATIC,
} from "./setup-server-commands";
import setupActionsAiJs from "./setup/setup-actions-ai.js" with { type: "file" };
import setupActionsPairJs from "./setup/setup-actions-pair.js" with { type: "file" };
import setupBootNavJs from "./setup/setup-boot-nav.js" with { type: "file" };
import setupBootJs from "./setup/setup-boot.js" with { type: "file" };
import setupCodexJs from "./setup/setup-codex.js" with { type: "file" };
import setupDrawJs from "./setup/setup-draw.js" with { type: "file" };
import setupHandlersAgentsJs from "./setup/setup-handlers-agents.js" with { type: "file" };
import setupHandlersWireJs from "./setup/setup-handlers-wire.js" with { type: "file" };
import setupMoveRenderJs from "./setup/setup-move-render.js" with { type: "file" };
import setupStateDefaultsJs from "./setup/setup-state-defaults.js" with { type: "file" };
import setupStepsDoneJs from "./setup/setup-steps-done.js" with { type: "file" };
import setupStepsHelpersJs from "./setup/setup-steps-helpers.js" with { type: "file" };
import { speechInstallation } from "./speech-installation";
import { importWhatsappUpload } from "./whatsapp-import";

export { isSetupCommand } from "./setup-server-commands";

// Setup's page on Windows: the Mac's setup window, as a page the supervisor serves on 127.0.0.1 alone (`serveSetup`),
// behind the local key (`http/local-key.ts`) and with its own origin checked, so no other page and no rebinding name reaches
// it. The page runs setup's helper commands (`POST /run`, allowlisted below) and reads the integrations, the app's answer
// and the settings in process: nothing of it is read from the source tree, and nothing of it leaves the PC but setup's
// progress report (`setup-reporting.ts`). The page's own
// files are in `setup/`; the processes it starts are `children.ts`.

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

const JS_TYPE = "text/javascript; charset=utf-8";
const SPLIT_STATIC_FILES: Record<string, { file: string; type: string }> = {
  "/setup-actions-ai.js": { file: setupActionsAiJs, type: JS_TYPE },
  "/setup-actions-pair.js": { file: setupActionsPairJs, type: JS_TYPE },
  "/setup-boot.js": { file: setupBootJs, type: JS_TYPE },
  "/setup-boot-nav.js": { file: setupBootNavJs, type: JS_TYPE },
  "/setup-codex.js": { file: setupCodexJs, type: JS_TYPE },
  "/setup-draw.js": { file: setupDrawJs, type: JS_TYPE },
  "/setup-handlers-agents.js": { file: setupHandlersAgentsJs, type: JS_TYPE },
  "/setup-handlers-wire.js": { file: setupHandlersWireJs, type: JS_TYPE },
  "/setup-move-render.js": { file: setupMoveRenderJs, type: JS_TYPE },
  "/setup-state-defaults.js": { file: setupStateDefaultsJs, type: JS_TYPE },
  "/setup-steps-done.js": { file: setupStepsDoneJs, type: JS_TYPE },
  "/setup-steps-helpers.js": { file: setupStepsHelpersJs, type: JS_TYPE },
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
  const file = STATIC[pathname] ?? SPLIT_STATIC_FILES[pathname];
  if (file) {
    return new Response(Bun.file(file.file), {
      headers: { "content-type": file.type },
    });
  }
  const inline = BRAND_INLINE_ASSETS[pathname];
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
    void openInBrowser(opened);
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
  speech: ReturnType<typeof speechInstallation>,
  reporter: SetupReporter,
  turns: ReturnType<typeof createTurns>,
  onMutate?: () => void,
  aroundMove?: <T>(task: () => Promise<T>) => Promise<T>
): Promise<Response> {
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
  const admit = localAdmission(() => port, key, {
    origin: "own-on-mutate",
  });
  const overview = overviewRoutes({
    host: { platform: WINDOWS_HOST, ...overviewHost },
    isOwnPage: (req) => isOwnLoopbackOrigin(req.headers.get("origin"), port),
    onMutate,
    run,
  });
  // The rows are read again right after: never from the check made before he signed in or out.
  const onSignInChanged = () => {
    forgetBridgeChecks();
    onMutate?.();
  };
  const app = new Hono()
    .use(async (c, runNext): Promise<Response | undefined> => {
      const host = c.req.header("host") ?? new URL(c.req.url).host;
      if (!isOwnLoopbackHost(host, port)) {
        return text("not this address", 421);
      }
      const file = fileOf(c.req.path);
      if (file) {
        return file;
      }
      const refused = await admit(c.req.raw);
      if (refused) {
        return refused;
      }
      if (!isAdmitted()) {
        return text("Life is still updating its data. Try again shortly.", 503);
      }
      await runNext();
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
        "/approvals/:id/answer",
        "/approvals/:id/continue",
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
      const body: unknown = await c.req.json().catch(() => null);
      const option =
        isObject(body) && typeof body.option === "string"
          ? body.option
          : undefined;
      if (
        option === undefined ||
        !["allow", "allow_task", "deny"].includes(option)
      ) {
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
        speech,
        reporter,
        turns,
        onMutate,
        aroundMove
      )
    )
    // One step of a messaging network's sign-in, on the Messaging page (`setup-network-sign-in.ts`).
    .post("/network/sign-in", (c) =>
      networkSignInLines(c.req.raw, signInHost, onSignInChanged)
    )
    // The page reached a step: reported while setup is unfinished and `reporting.setup` is on (`setup-reporting.ts`).
    .post("/event", async (c) => {
      const asked: unknown = await c.req.json().catch(() => ({}));
      return reporter.step(isObject(asked) ? asked.step : undefined)
        ? new Response(undefined, { status: 204 })
        : text("not a setup step", 400);
    })
    // Post-setup UI failure/retry observation from the Windows overview page (`reporting.diagnostics`).
    .post("/ui-failure", async (c) => {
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
      void server.stop(true);
    },
    keepSpeech: () => speech.keepSpeech(),
    open: openAt,
    setStartupRegistration: (status) => {
      startupRegistration = status;
    },
    url,
  };
}
