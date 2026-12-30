import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { settings } from "../../core/settings";
import { text } from "../../host/connector/connector-http";
import type { MainSessionLine } from "../../wire/main-session-wire";
import {
  ASSISTANT_ASK_HEADER,
  IN_APP_HEADER,
  isAskOf,
  MainSessionAsk,
} from "../../wire/main-session-wire";
import { admissionOf } from "../runtimes/agent-tool-port-requests";
import type { AgentService } from "../store/agent-service-writes";
import { speakFirstOnOpen } from "./first-message-on-open";
import {
  ALREADY_ENDED,
  askLife,
  cancelMainSessionWake,
  keepMainSession,
  reactToEntry,
  STOP_NEEDS_KEY,
  stopMainSession,
} from "./main-session";
import { stopHandedWork } from "./main-session-handed-work";
import { tapReminder } from "./reminders";

// The main session's path on the agent tool server's port (`agent-tool-port.ts`).

/** What Siri says while his `phone.siri` setting is off: nothing is asked. */
const SIRI_OFF = "Siri is off in Life's settings.";

/**
 * His words to the main session (`MAIN_SESSION_PATH`), from the connector, by the local key: a POST of `MainSessionAsk`.
 * With words, its lines as NDJSON, the last its `answer`, the request never timed out while it runs; with none, his
 * Stop (`{done, ended, why}`, `ended`: its ask had already ended), his reaction to an entry, his tap on a reminder, or his presence (check the provider without a turn): `{done}` and why not; or his
 * app opened on the thread: `{done, spoke}`, whether Life said its first message (`speakFirstOnOpen`).
 */
export async function mainSessionFetch(
  agentService: AgentService,
  req: Request,
  server?: Pick<Bun.Server<undefined>, "timeout">
) {
  const refused = await admissionOf()(req);
  if (refused) {
    return refused;
  }
  if (req.method !== "POST") {
    return text("POST only", 405);
  }
  const ask = MainSessionAsk.safeParse(await req.json().catch(() => null));
  if (
    !ask.success ||
    (ask.data.press && req.headers.get(IN_APP_HEADER) !== "1")
  ) {
    return text("not an ask", 400);
  }
  if (!isAskOf(ask.data)) {
    const { opened, react, reminder, stop } = ask.data;
    if (opened) {
      return Response.json({
        done: true,
        spoke: await speakFirstOnOpen(agentService).catch((error: unknown) => {
          log("agent-service.turn", {
            ok: false,
            what: "first_message.on_open",
            ...errorOf(error),
          });
          return false;
        }),
      });
    }
    if (reminder) {
      return Response.json(tapReminder(agentService.db, reminder));
    }
    let why: string | undefined;
    if (stop) {
      if (ask.data.wakeStart !== undefined) {
        await cancelMainSessionWake(
          agentService,
          ask.data.wakeStart,
          ask.data.wroteAt,
          ask.data.speechStart,
          ask.data.cancelReason
        );
      } else if (ask.data.handed !== undefined) {
        const res = await stopHandedWork(
          agentService,
          ask.data.handed.entry,
          ask.data.handed.kind
        );
        return Response.json(
          "why" in res
            ? { done: false, why: res.why }
            : { done: true, outcome: res.outcome }
        );
      } else {
        why =
          ask.data.key === undefined
            ? STOP_NEEDS_KEY
            : await stopMainSession(
                agentService,
                ask.data.key,
                ask.data.wroteAt
              );
      }
    } else if (react) {
      why = reactToEntry(agentService, react.entry, react.with);
    } else {
      why = await keepMainSession(agentService);
    }
    return Response.json({
      done: (why ?? "") === "",
      // Told apart from an older computer's same words, which also mean it never had the ask.
      ...(why === ALREADY_ENDED ? { ended: true } : {}),
      why,
    });
  }
  server?.timeout(req, 0);
  const encoder = new TextEncoder();
  const left = new AbortController();
  const stream = new ReadableStream<Uint8Array>({
    cancel: () => left.abort(),
    async start(c) {
      const say = (l: MainSessionLine) => {
        try {
          c.enqueue(encoder.encode(`${JSON.stringify(l)}\n`));
        } catch {
          // The connector went: the turn runs on, and a retry under its key hears it.
        }
      };
      const { matter, siri } = ask.data;
      const inApp =
        req.headers.get(IN_APP_HEADER) === "1" && !siri
          ? { inApp: true as const }
          : {};
      const fromConnectedAssistant =
        req.headers.get(ASSISTANT_ASK_HEADER) === "1"
          ? { fromConnectedAssistant: true as const }
          : {};
      say({
        // Every ask goes through Ask Life: on a matter screen, with files, or handed over by Siri (his words, his 19 Dec 2026 ruling).
        answer:
          siri && settings().phone?.siri === false
            ? { kind: "error", what: SIRI_OFF }
            : await askLife(
                agentService,
                matter !== undefined && matter !== ""
                  ? {
                      ...ask.data,
                      ...inApp,
                      ...fromConnectedAssistant,
                      screen: ask.data.screen ?? { open: matter },
                    }
                  : { ...ask.data, ...inApp, ...fromConnectedAssistant },
                say,
                left.signal
              ),
        kind: "answer",
      });
      try {
        c.close();
      } catch {
        // already closed by the connector
      }
    },
  });
  return new Response(stream, {
    headers: { "content-type": "application/x-ndjson" },
  });
}
