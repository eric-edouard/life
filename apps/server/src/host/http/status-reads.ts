import { ProtocolError } from "@modelcontextprotocol/server";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { except } from "hono/combine";
import { z } from "zod";

import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import {
  isGoneOf,
  threadEntriesShownOf,
} from "../../agent-service-reads/thread-reads";
import { sha256Hex } from "../../core/hash";
import { off } from "../../core/outputs";
import { isAbortError } from "../../core/proc";
import { notDone, Refused } from "../../core/refused";
import { same } from "../../core/secret";
import { MAX_POLL_WAIT_MS, PollParams } from "../../events/events";
import { deletionsNow } from "../../memory/corrections/corrections";
import { readCurrentSituation } from "../../memory/pages/situation-reads";
import { activityAnswerLineOf } from "../../phone-push/voice-server-push";
import { isoDate } from "../../records/fields";
import {
  readVoiceSecrets,
  secretOf,
} from "../../voice-server/voice-server-call";
import { MatterListQuery } from "../../wire/matter-list-query";
import { NetworkSignIn, signInToNetwork } from "../bridges/network-sign-in";
import {
  ActivityAttempt,
  recordActivityAttempt,
  recordActivityDeletion,
} from "../connector/activity-binding";
import {
  connector,
  HEADERS,
  LOCAL_PORT,
  text,
} from "../connector/connector-http";
import { localAdmission } from "../connector/local-key";
import {
  ensureMacLinkStarted,
  macLinkAddress,
  RELAY,
} from "../connector/mac-link";
import { mintMacAppLink } from "../connector/oauth";
import {
  isPairedPhoneClient,
  withOAuthState,
  isPairedToken,
} from "../connector/oauth-store";
import { dialPeerPair, PeerFrame, sendPeerFrame } from "../connector/peer-link";
import { PEER_ENDPOINT_ID } from "../connector/peer-store";
import { askSecondMac, SecondMacAsk } from "../connector/second-mac";
import { HALF_STARTED, hasGatewayStartFailed } from "../health/gateway-start";
import type { Integration } from "../integrations/integrations";
import { integrationsNow } from "../integrations/integrations";
import {
  latestCallsOf,
  latestMessagesOf,
  LatestMessagesQuery,
} from "../messaging/latest-messages";
import { BrowserUse } from "../platform/browser-use";
import {
  acknowledgeComputerHandoffs,
  clearComputerHandoff,
  readComputerHandoffsReply,
} from "../platform/computer-handoffs";
import { hostPlatform } from "../platform/host-platform";
import { readEmbedderModelStatus } from "../processes/embedder-model";
import {
  matterListInWorker,
  runningMattersInWorker,
} from "../search/search-in-worker";
import { changeSetting } from "../settings/settings-gate";
import { openComputerHandoffAction } from "../setup/open-computer-handoff";
import { checkKeptSite, readKeptSite } from "../site-sign-in/kept-sign-ins";
import { runPublicBrowserUse } from "../site-sign-in/owner-browser-turns";
import { readSignedInSite } from "../site-sign-in/sign-in-by-his-word";
import { SiteUse } from "../site-sign-in/signed-in-site-call";
import {
  ActivityQuery,
  readActivityContent,
  readActivityEvents,
  readActivitySummary,
} from "../status/host-activity";
import {
  overviewFileOf,
  overviewRoutes,
} from "../status/overview/overview-page";
import { createOverview } from "../status/read-overview";
import {
  isBeforeWriteBoundary,
  readMigrationProgress,
} from "../updates/recovery-handshake";
import { pollEventsHeld, waitForEvents } from "./event-poll";
import { createOverviewStatusRoutes } from "./mac-overview-routes";
import { liveFold } from "./tools/messaging-tools";
import { answerSetupAsk, SetupAsk, webAddressStatus } from "./web-address";

const LocalEventWaitBody = z
  .object({
    arguments: z.record(z.string(), z.unknown()).optional(),
    cursor: z.string().nullable().optional(),
    name: z.string().min(1),
    wait: z.literal(0).optional(),
  })
  .strict();

const PeerPairLocalBody = z
  .object({
    code: z.string().min(1).max(200),
    myName: z.string().min(1).max(120),
    remoteId: z.string().regex(PEER_ENDPOINT_ID),
  })
  .strict();

const PeerSendLocalBody = z
  .object({
    frame: PeerFrame,
    remoteId: z.string().regex(PEER_ENDPOINT_ID),
  })
  .strict();

const HandoffAckBody = z
  .object({ ids: z.array(z.string().min(1)).max(100) })
  .strict();
const HandoffIdBody = z.object({ id: z.string().min(1).max(200) }).strict();
const EmbedderToggleBody = z.object({ enabled: z.boolean() }).strict();

// The Mac app's local port (`LOCAL_PORT`, loopback only, never exposed to any tunnel or MacLink):
// - `GET /status/integrations`: the integrations (`host/integrations/integrations.ts`), as JSON for Life.app's setup window and menu.
// - `GET /status/activity` (one day by the hour), `/status/activity/events` (every line), `/status/activity/content` (the
//   words behind one): everything this host does (`host/status/host-activity.ts`), for the app on this computer alone.
// - `GET /status/overview` (Life's window: every node with its words, state and button), `/status/overview/activity` (the
//   log in plain words), `/status/overview/words` (one saved conversation, for reading): `wire/overview.ts`, same readers.
// - `GET /status/embedder`, `POST /status/embedder`: disk-derived on-demand semantic search model download status and tap-initiated Pause/Resume via `settings-gate.ts`.
// - `GET /status/settings`, `POST /status/settings`: every setting with its sections, values and info (`setup/settings-view.ts`), and tap-initiated changes via `settings-gate.ts`.
// - `POST /network/sign-in`: one local bridge sign-in step (`host/bridges/network-sign-in.ts`), never on `/mcp`.
// - `GET /web-address`, `POST /web-address`: the web address's status and setup's asks (`web-address.ts`): only the
//   gateway holds the Mac link the relay is asked through.
// - `POST /sign-in/use`: the agent tool server's use of a card's signed-in browser (`readSignedInSite`), which lives here;
//   the card is checked again before each use.
// - `POST /browser/use`: `life browser`'s use of an isolated browser kept open between its commands (`runPublicBrowserUse`).
// - `POST /second-mac`: the agent tool server's read-only commands on his second Mac (`askSecondMac`), whose queue lives
//   here; the tool checks the turn's power at each call.
// - `GET /running-matters`: the agent service's read of the running matters (`callRunningMatters`), in a worker
//   (`runningMattersInWorker`): read cold on this thread they freeze every request of his phone for seconds.
// - `GET /owner-situation`: its read of his situation (`callOwnerSituation`), as his own page shows it now.
// - `POST /latest-messages`: its read of the newest chat messages and phone calls (`callLatestMessages`), on the shared warm `liveFold`.
// Every route is admitted by `localAdmission` first: the loopback `Host`, no browser `Origin`, and the local key. Sign-in answers are never echoed in errors or logged.

const ActivityContentQuery = z
  .object({
    from: z.coerce.number().int().min(0).optional(),
    id: z.string().min(1).max(200),
  })
  .strict();

const BEARER = /^Bearer /;

/** Life's own row in the menu while it is half started. */
const HALF_STARTED_ROW: Integration = {
  group: "ai",
  icon: "life",
  id: "life-start",
  isHiddenInSetup: true,
  name: "Life",
  privacy: "Life keeps trying on its own.",
  requirements: [],
  state: "broken",
  value: { answer: "", ask: "" },
  why: HALF_STARTED,
};

/** Constant-time bearer check against voice's dedicated `pairedPhoneCheckToken` (never `localKey`). */
function defaultPairedPhoneCheckRefusal(
  req: Request
): Promise<Response | null> {
  const expected = secretOf(readVoiceSecrets(), "pairedPhoneCheckToken");
  const given = req.headers.get("authorization")?.replace(BEARER, "") ?? "";
  return Promise.resolve(
    expected !== undefined && expected !== "" && same(given, expected)
      ? null
      : text("local only", 401)
  );
}

const LOOPBACK_HOST = /^(?:127\.0\.0\.1|localhost)(?::(\d+))?$/;

const isOwnLoopbackHost = (host: string | undefined, port: number) => {
  const match = LOOPBACK_HOST.exec(host ?? "");
  return match !== null && match[1] === String(port);
};

const isOwnLoopbackOrigin = (origin: string | null, port: number) =>
  origin === `http://127.0.0.1:${port}` ||
  origin === `http://localhost:${port}`;

/** Life's own bodies on either port. */
export const BODY = 256 * 1024;

const isOverviewStatusPath = (path: string) =>
  path === "/status/overview" ||
  path === "/status/overview/activity" ||
  path === "/status/overview/words" ||
  path === "/status/settings";

/** The Mac app's local routes behind `refusal` (`keyRefusal`: the local key the app holds). */
export function createStatusReads(
  refusal: (req: Request) => Promise<Response | null>,
  deps: {
    browse?: typeof runPublicBrowserUse;
    handoffOps?: {
      ack?: typeof acknowledgeComputerHandoffs;
      clear?: typeof clearComputerHandoff;
      open?: typeof openComputerHandoffAction;
      read?: typeof readComputerHandoffsReply;
    };
    isBeforeBoundary?: () => boolean;
    pairedPhoneCheck?: {
      isPaired?: (clientId: string) => boolean;
      refusal?: (req: Request) => Promise<Response | null>;
    };
    port?: number;
    readEmbedder?: typeof readEmbedderModelStatus;
    readIntegrations?: typeof integrationsNow;
    readOverview?: ReturnType<typeof createOverview>;
    readKept?: typeof readKeptSite;
    readSite?: typeof readSignedInSite;
    signIn?: typeof signInToNetwork;
    toggleEmbedder?: (enabled: boolean) => Promise<void>;
  } = {}
) {
  const {
    browse = runPublicBrowserUse,
    handoffOps = {},
    isBeforeBoundary = () => isBeforeWriteBoundary(),
    pairedPhoneCheck = {},
    port = LOCAL_PORT,
    readEmbedder = readEmbedderModelStatus,
    readIntegrations = integrationsNow,
    readOverview = createOverview(webAddressStatus),
    readKept = readKeptSite,
    readSite = readSignedInSite,
    signIn = signInToNetwork,
    toggleEmbedder = async (enabled: boolean) => {
      await changeSetting(
        [{ key: "search.semanticModel", value: enabled }],
        "menu: semantic search model",
        "tap",
        { by: "tap" }
      );
    },
  } = deps;
  const admit = localAdmission(port, refusal);
  const admitOverview = async (req: Request) => {
    const host = req.headers.get("host") ?? new URL(req.url).host;
    const origin = req.headers.get("origin");
    if (
      !isOwnLoopbackHost(host, port) ||
      (origin !== null && !isOwnLoopbackOrigin(origin, port))
    ) {
      return text("local only", 403);
    }
    return await refusal(req);
  };
  const overview = overviewRoutes({
    includeStatusRoutes: false,
    isOwnPage: (req) => {
      const origin = req.headers.get("origin");
      if (req.method === "POST") {
        return origin !== null && isOwnLoopbackOrigin(origin, port);
      }
      return origin === null || isOwnLoopbackOrigin(origin, port);
    },
    onMutate: undefined,
    run: hostPlatform.runHelper,
  });
  const pairedAdmit = localAdmission(
    port,
    pairedPhoneCheck.refusal ?? defaultPairedPhoneCheckRefusal
  );
  const isPairedPhone = pairedPhoneCheck.isPaired ?? isPairedPhoneClient;
  const readHandoffs = handoffOps.read ?? readComputerHandoffsReply;
  const ackHandoffs = handoffOps.ack ?? acknowledgeComputerHandoffs;
  const openHandoff = handoffOps.open ?? openComputerHandoffAction;
  const clearHandoff = handoffOps.clear ?? clearComputerHandoff;
  const pairedPhones = new Hono()
    .use(
      "*",
      async (c, next) => (await pairedAdmit(c.req.raw)) ?? (await next())
    )
    .post("/dismiss/:askId", (c) => {
      if (isBeforeBoundary()) return text("update in progress", 503);
      const id = z.uuid().safeParse(c.req.param("askId"));
      if (!id.success) return text("invalid activity", 400);
      try {
        withOAuthState(() => ({ result: recordActivityDeletion(id.data) }));
        return new Response(null, { status: 204, headers: HEADERS });
      } catch {
        return text("activity delivery unavailable", 503);
      }
    })
    .post("/:clientId", async (c) => {
      if (isBeforeBoundary()) return text("update in progress", 503);
      const clientId = c.req.param("clientId");
      const parsed = ActivityAttempt.safeParse(
        await c.req.json<unknown>().catch(() => null)
      );
      if (!parsed.success) return text("not an activity destination", 400);
      try {
        return withOAuthState((s) => {
          const pairingId = s.grants?.[clientId]?.id;
          const paired = isPairedToken(clientId, { phone: true, pairingId }, s);
          const { entry, askId, dismiss, answerDigest } = parsed.data;
          if (paired && entry !== undefined && !dismiss) {
            // A late token can arrive after the host has closed its delivery cursor.
            const visible = readAgentServiceStore(
              (db) => {
                const shown = threadEntriesShownOf(db, [entry])[0];
                const gone = deletionsNow().refs;
                if (!shown || isGoneOf(gone, shown.entry)) return false;
                if (answerDigest === undefined) return true;
                const { reply } = shown;
                if (!reply || isGoneOf(gone, reply)) return false;
                const line = activityAnswerLineOf(reply.answer ?? "");
                return line !== undefined && sha256Hex(line) === answerDigest;
              },
              null,
              true
            );
            if (visible.state !== "ok" || visible.value === null)
              return { result: text("activity entry unavailable", 503) };
            if (!visible.value) recordActivityDeletion(askId);
          }
          const binding = paired
            ? recordActivityAttempt(clientId, pairingId, parsed.data)
            : undefined;
          return {
            result: Response.json({ paired, ...binding }, { headers: HEADERS }),
          };
        });
      } catch {
        return text("activity delivery unavailable", 503);
      }
    })
    // Older voice workers treat the former GET as permission to send readable activity content.
    .get("/status/:clientId", (c) =>
      Response.json(
        { paired: isPairedPhone(c.req.param("clientId")) },
        { headers: HEADERS }
      )
    );
  const localRoutes = new Hono()
    .use(
      "*",
      async (c, next) =>
        (await (isOverviewStatusPath(c.req.path) ? admitOverview : admit)(
          c.req.raw
        )) ?? (await next())
    )
    // Until an update that stores data differently may write, nothing here may convert or write first.
    .use("*", async (c, next) =>
      c.req.path !== "/status/migration" && isBeforeBoundary()
        ? text("an update is starting, try again in a minute", 503)
        : await next()
    )
    // Native host only, under localAdmission. Never put the link in a URL, a log or a notification.
    .post("/mac-app/pair-link", async () =>
      Response.json(
        { link: mintMacAppLink(connector().origin, await macLinkAddress()) },
        { headers: HEADERS }
      )
    )
    // Read-only owner event wait (`life-wake` / local scripts): shares the gateway's process instead of spawning a Bun
    // binary per watcher. `wait: 0` returns immediately with an initial cursor; otherwise holds until news or disconnect.
    .post("/events/wait", async (c) => {
      const parsed = LocalEventWaitBody.safeParse(
        await c.req.json().catch(() => null)
      );
      if (!parsed.success) {
        return Response.json(
          { error: "invalid event wait request" },
          { headers: HEADERS, status: 400 }
        );
      }
      let poll: Parameters<typeof waitForEvents>[0];
      try {
        poll = PollParams.parse({
          arguments: parsed.data.arguments ?? {},
          cursor: parsed.data.cursor ?? null,
          name: parsed.data.name,
        });
      } catch (e: unknown) {
        return Response.json(
          { error: e instanceof Error ? e.message : String(e) },
          { headers: HEADERS, status: 400 }
        );
      }
      const { signal } = c.req.raw;
      try {
        const news =
          parsed.data.wait === 0
            ? await pollEventsHeld(
                { ...poll, wait: undefined },
                undefined,
                { kind: "owner" },
                signal
              )
            : await waitForEvents(
                poll,
                MAX_POLL_WAIT_MS,
                () => !signal.aborted,
                signal
              );
        if (!news) {
          return new Response(null, { headers: HEADERS, status: 204 });
        }
        return Response.json(news, { headers: HEADERS });
      } catch (e) {
        if (e instanceof ProtocolError) {
          return Response.json(
            { error: e.message },
            { headers: HEADERS, status: 400 }
          );
        }
        if (e instanceof Refused) {
          return Response.json(
            { error: e.message },
            { headers: HEADERS, status: 503 }
          );
        }
        throw e;
      }
    })
    .get("/status/integrations", async () => {
      const rows = await readIntegrations();
      return Response.json(
        hasGatewayStartFailed() ? [HALF_STARTED_ROW, ...rows] : rows,
        { headers: HEADERS }
      );
    })
    .get("/status/migration", () =>
      Response.json(readMigrationProgress(), { headers: HEADERS })
    )
    .get("/status/activity", async (c) => {
      const day = isoDate.optional().safeParse(c.req.query("day"));
      return day.success
        ? Response.json(await readActivitySummary(day.data), {
            headers: HEADERS,
          })
        : text("not a day", 400);
    })
    .get("/status/activity/events", async (c) => {
      const q = ActivityQuery.safeParse(c.req.query());
      return q.success
        ? Response.json(await readActivityEvents(q.data), { headers: HEADERS })
        : text("not an activity query", 400);
    })
    .get("/status/activity/content", async (c) => {
      const q = ActivityContentQuery.safeParse(c.req.query());
      if (!q.success) {
        return text("not a content query", 400);
      }
      const found = await readActivityContent(q.data.id, q.data.from);
      return found
        ? Response.json(found, { headers: HEADERS })
        : text("nothing to open by this id", 404);
    })
    .route("/", createOverviewStatusRoutes({ readOverview }))
    .get("/status/embedder", () =>
      Response.json(readEmbedder(), { headers: HEADERS })
    )
    .post("/status/embedder", async (c) => {
      const parsed = EmbedderToggleBody.safeParse(
        await c.req.json().catch(() => null)
      );
      if (!parsed.success) {
        return Response.json(
          { error: notDone("invalid semantic model request.").message },
          { headers: HEADERS, status: 400 }
        );
      }
      try {
        await toggleEmbedder(parsed.data.enabled);
        return Response.json(readEmbedder(), { headers: HEADERS });
      } catch (e) {
        const message =
          e instanceof Refused
            ? e.message
            : notDone("Life couldn't update semantic search download.").message;
        return Response.json(
          { error: message },
          { headers: HEADERS, status: 400 }
        );
      }
    })
    .get("/status/handoffs", async (c) => {
      const after = c.req.query("after");
      const rawWait = c.req.query("wait");
      const waitMs =
        rawWait !== undefined && /^\d+$/.test(rawWait)
          ? Number.parseInt(rawWait, 10)
          : 0;
      return Response.json(
        await readHandoffs(after, waitMs, c.req.raw.signal),
        { headers: HEADERS }
      );
    })
    .post("/status/handoffs/ack", async (c) => {
      const parsed = HandoffAckBody.safeParse(
        await c.req.json().catch(() => null)
      );
      if (!parsed.success) {
        return Response.json(
          { error: notDone("invalid handoff acknowledgement.").message },
          { headers: HEADERS, status: 400 }
        );
      }
      return Response.json(
        { acknowledged: ackHandoffs(parsed.data.ids) },
        { headers: HEADERS }
      );
    })
    .post("/status/handoffs/open", async (c) => {
      const parsed = HandoffIdBody.safeParse(
        await c.req.json().catch(() => null)
      );
      if (!parsed.success) {
        return Response.json(
          { error: notDone("invalid menu-bar step.").message },
          { headers: HEADERS, status: 400 }
        );
      }
      try {
        return Response.json(await openHandoff(parsed.data.id), {
          headers: HEADERS,
        });
      } catch (e) {
        const message =
          e instanceof Refused
            ? e.message
            : notDone("Life couldn't open that step.").message;
        return Response.json(
          { error: message },
          { headers: HEADERS, status: 400 }
        );
      }
    })
    .post("/status/handoffs/dismiss", async (c) => {
      const parsed = HandoffIdBody.safeParse(
        await c.req.json().catch(() => null)
      );
      if (!parsed.success) {
        return Response.json(
          { error: notDone("invalid menu-bar step.").message },
          { headers: HEADERS, status: 400 }
        );
      }
      return Response.json(
        { cleared: clearHandoff(parsed.data.id), id: parsed.data.id },
        { headers: HEADERS }
      );
    })
    .get(
      "/running-matters",
      async () =>
        new Response(await runningMattersInWorker(), {
          headers: { ...HEADERS, "content-type": "application/json" },
        })
    )
    .post("/running-matters", async (c) => {
      const query = MatterListQuery.safeParse(
        await c.req.json().catch(() => null)
      );
      if (!query.success) return text("Invalid matter list", 400);
      try {
        return new Response(await matterListInWorker(query.data), {
          headers: { ...HEADERS, "content-type": "application/json" },
        });
      } catch {
        return text("Could not read that matter list", 400);
      }
    })
    .get("/owner-situation", async () =>
      Response.json(await readCurrentSituation(), { headers: HEADERS })
    )
    .post("/latest-messages", async (c) => {
      const body: unknown = await c.req.json().catch(() => ({}));
      const parsed = LatestMessagesQuery.safeParse(body);
      if (!parsed.success) {
        return text("not a latest messages query", 400);
      }
      const { known } = parsed.data;
      const { calls, seen } = latestCallsOf(known);
      const latest = latestMessagesOf(await liveFold(), { known });
      return Response.json(
        { ...latest, calls, seen: { ...latest.seen, ...seen } },
        { headers: HEADERS }
      );
    })
    .get("/web-address", () =>
      Response.json(webAddressStatus(), { headers: HEADERS })
    )
    .post("/web-address", async (c) => {
      const ask = SetupAsk.safeParse(await c.req.json().catch(() => null));
      if (!ask.success) {
        return text("not a web address ask", 400);
      }
      return setupLines(ask.data);
    })
    .post("/sign-in/use", async (c) => {
      const use = SiteUse.safeParse(await c.req.json().catch(() => null));
      if (!use.success) {
        return Response.json(
          { error: notDone("invalid use of a signed-in site.").message },
          { headers: HEADERS, status: 400 }
        );
      }
      try {
        return Response.json(
          {
            page: await ("ref" in use.data
              ? readSite(use.data)
              : "checkKept" in use.data
                ? checkKeptSite(use.data)
                : readKept(use.data)),
          },
          { headers: HEADERS }
        );
      } catch (e) {
        const message =
          e instanceof Refused
            ? e.message
            : notDone(
                `the signed-in site: ${e instanceof Error ? e.message : "failed"}`
              ).message;
        return Response.json(
          { error: message },
          { headers: HEADERS, status: 400 }
        );
      }
    })
    .post("/browser/use", async (c) => {
      const use = BrowserUse.safeParse(await c.req.json().catch(() => null));
      if (!use.success) {
        return Response.json(
          { error: notDone("not a use of Life’s browser.").message },
          { headers: HEADERS, status: 400 }
        );
      }
      try {
        return Response.json(await browse(use.data), { headers: HEADERS });
      } catch (e) {
        return Response.json(
          { error: e instanceof Error ? e.message : "The browser failed." },
          { headers: HEADERS, status: 400 }
        );
      }
    })
    .post("/second-mac", async (c) => {
      const ask = SecondMacAsk.safeParse(await c.req.json().catch(() => null));
      if (!ask.success) {
        return Response.json(
          { error: "give a `command`, or `wait` with a running one's id." },
          { headers: HEADERS, status: 400 }
        );
      }
      try {
        return Response.json(
          {
            result: await askSecondMac(ask.data, { signal: c.req.raw.signal }),
          },
          { headers: HEADERS }
        );
      } catch (e) {
        return Response.json(
          { error: e instanceof Error ? e.message : "failed" },
          { headers: HEADERS, status: 400 }
        );
      }
    })
    .post("/network/sign-in", async (c) => {
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return Response.json(
          { error: notDone("invalid sign-in request.").message },
          { headers: HEADERS, status: 400 }
        );
      }
      const parsed = NetworkSignIn.safeParse(body);
      if (!parsed.success) {
        return Response.json(
          { error: notDone("invalid sign-in request.").message },
          { headers: HEADERS, status: 400 }
        );
      }
      const wantsStream = (c.req.header("accept") ?? "").includes(
        "application/x-ndjson"
      );
      if (wantsStream) {
        return signInLines(parsed.data, signIn, c.req.raw.signal);
      }
      try {
        return Response.json(
          await signIn(parsed.data, undefined, undefined, {
            signal: c.req.raw.signal,
          }),
          {
            headers: HEADERS,
          }
        );
      } catch (e) {
        if (isAbortError(e)) {
          return new Response(null, { headers: HEADERS, status: 499 });
        }
        const message =
          e instanceof Refused
            ? e.message
            : notDone("Life couldn't sign in right now.").message;
        return Response.json(
          { error: message },
          { headers: HEADERS, status: 400 }
        );
      }
    })
    .post("/peer/pair", async (c) => {
      if (off("connector") !== undefined) {
        return Response.json(
          { connectorOff: true, error: "connector is off", ok: false },
          { headers: HEADERS, status: 503 }
        );
      }
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return Response.json(
          { error: "invalid peer pair request", ok: false },
          { headers: HEADERS, status: 400 }
        );
      }
      const parsed = PeerPairLocalBody.safeParse(body);
      if (!parsed.success) {
        return Response.json(
          { error: "invalid peer pair request", ok: false },
          { headers: HEADERS, status: 400 }
        );
      }
      const result = await dialPeerPair(
        {
          code: parsed.data.code,
          myName: parsed.data.myName,
          relay: RELAY,
          remoteId: parsed.data.remoteId,
        },
        ensureMacLinkStarted
      );
      return Response.json(result, {
        headers: HEADERS,
        status: result.ok ? 200 : 502,
      });
    })
    .post("/peer/send", async (c) => {
      if (off("connector") !== undefined) {
        return Response.json(
          { connectorOff: true, error: "connector is off", ok: false },
          { headers: HEADERS, status: 503 }
        );
      }
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return Response.json(
          { error: "invalid peer send request", ok: false },
          { headers: HEADERS, status: 400 }
        );
      }
      const parsed = PeerSendLocalBody.safeParse(body);
      if (!parsed.success) {
        return Response.json(
          { error: "invalid peer send request", ok: false },
          { headers: HEADERS, status: 400 }
        );
      }
      const result = await sendPeerFrame(
        {
          frame: parsed.data.frame,
          relay: RELAY,
          remoteId: parsed.data.remoteId,
        },
        ensureMacLinkStarted
      );
      return Response.json(result, {
        headers: HEADERS,
        status: result.ok ? 200 : 502,
      });
    });
  const sharedOverview = new Hono().use("*", async (c, next) => {
    if (c.req.method === "GET") {
      const file = overviewFileOf(c.req.path);
      if (file) {
        const host = c.req.header("host") ?? new URL(c.req.url).host;
        return isOwnLoopbackHost(host, port) ? file : text("local only", 403);
      }
    }
    if (c.req.path.startsWith("/overview/")) {
      const refused = await admitOverview(c.req.raw);
      if (refused) {
        return refused;
      }
      if (isBeforeBoundary()) {
        return text("an update is starting, try again in a minute", 503);
      }
      return await overview.app.fetch(c.req.raw);
    }
    return await next();
  });
  // The listener takes any size, for an assistant's export, which is streamed to disk and counted there
  // (`export-upload.ts`). Everything else is held here, known route or not.
  return new Hono()
    .use(
      "*",
      except(
        (c) => c.req.method === "POST" && c.req.path === "/overview/export",
        bodyLimit({ maxSize: BODY })
      )
    )
    .route("/", sharedOverview)
    .route("/paired-phones", pairedPhones)
    .route("/", localRoutes);
}

/**
 * Streams a local messaging sign-in step as NDJSON (`{"stage":…}` lines followed by the final reply or `{"error":…}`).
 * Aborts the underlying bridge operation immediately when the client disconnects or cancels the response stream.
 */
function signInLines(
  input: z.infer<typeof NetworkSignIn>,
  signIn: typeof signInToNetwork,
  requestSignal: AbortSignal
): Response {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (requestSignal.aborted) {
    controller.abort();
  } else {
    requestSignal.addEventListener("abort", abort, { once: true });
  }
  const stream = new ReadableStream<Uint8Array>({
    cancel() {
      controller.abort();
    },
    start(streamController) {
      const encoder = new TextEncoder();
      const send = (value: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        try {
          streamController.enqueue(
            encoder.encode(`${JSON.stringify(value)}\n`)
          );
        } catch {
          controller.abort();
        }
      };
      const run = async () => {
        try {
          const reply = await signIn(input, undefined, undefined, {
            onStage: (stage) => send({ stage }),
            signal: controller.signal,
          });
          send(reply);
        } catch (e: unknown) {
          if (!isAbortError(e)) {
            const message =
              e instanceof Refused
                ? e.message
                : notDone("Life couldn't sign in right now.").message;
            send({ error: message });
          }
        } finally {
          requestSignal.removeEventListener("abort", abort);
          try {
            streamController.close();
          } catch {
            // Client already closed or cancelled the stream.
          }
        }
      };
      void run();
    },
  });
  return new Response(stream, {
    headers: { ...HEADERS, "content-type": "application/x-ndjson" },
  });
}

/**
 * A setup ask's answer as JSON lines: one per stage as it passes, then the answer's (or `{"error":…}`). A caller that
 * hangs up only stops the lines: the ask runs on, and no write to the closed stream throws.
 */
export function setupLines(ask: SetupAsk) {
  const lines = new TransformStream<string, string>();
  const writer = lines.writable.getWriter();
  const line = (value: unknown) =>
    writer.write(`${JSON.stringify(value)}\n`).catch(() => undefined);
  answerSetupAsk(ask, (stage) => line({ stage }))
    .then(line, (e: unknown) =>
      line({ error: e instanceof Error ? e.message : String(e) })
    )
    .finally(() => writer.close().catch(() => undefined));
  return new Response(lines.readable.pipeThrough(new TextEncoderStream()), {
    headers: { ...HEADERS, "content-type": "application/x-ndjson" },
  });
}
