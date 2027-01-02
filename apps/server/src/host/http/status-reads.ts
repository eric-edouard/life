import { ProtocolError } from "@modelcontextprotocol/server";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { except } from "hono/combine";
import { z } from "zod";

import {
  openTurn,
  readAgentServiceStore,
  resolveActiveWorkerBySession,
} from "../../agent-service-reads/agent-service-read";
import { readOpenAssignmentWork } from "../../agent-service-reads/assignment-power";
import { off } from "../../core/outputs";
import { isAbortError } from "../../core/proc";
import { notDone, Refused } from "../../core/refused";
import { MAX_POLL_WAIT_MS, PollParams } from "../../events/events";
import { readCurrentSituation } from "../../memory/pages/situation-reads";
import { isoDate } from "../../records/fields";
import { MatterListQuery } from "../../wire/matter-list-query";
import { CheckoutRequest } from "../acts/checkout-call";
import { NetworkSignIn, signInToNetwork } from "../bridges/network-sign-in";
import {
  connector,
  HEADERS,
  LOCAL_PORT,
  text,
} from "../connector/connector-http";
import {
  isOwnLoopbackHost,
  isOwnLoopbackOrigin,
  localAdmission,
} from "../connector/local-key";
import {
  ensureMacLinkStarted,
  macLinkAddress,
  RELAY,
} from "../connector/mac-link";
import { mintMacAppLink } from "../connector/oauth";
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
import { inspectPurchase } from "../platform/browser-sessions";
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
import {
  readSignedInSite,
  signInAutomatically,
} from "../site-sign-in/sign-in-by-his-word";
import {
  AutoSignInCall,
  checkAutoSignInTurn,
  SiteUse,
} from "../site-sign-in/signed-in-site-call";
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
import {
  createPairedPhoneRoutes,
  setupLines,
  signInLines,
} from "./status-reads-paired";
import { liveFold } from "./tools/messaging-tools";
import { SetupAsk, webAddressStatus } from "./web-address";

export { setupLines } from "./status-reads-paired";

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

// The Mac app's local port (`LOCAL_PORT`, loopback only, never exposed to any tunnel or MacLink).
// Every route is admitted by `localAdmission` first: the loopback `Host`, no browser `Origin`, and the local key.

const ActivityContentQuery = z
  .object({
    from: z.coerce.number().int().min(0).optional(),
    id: z.string().min(1).max(200),
  })
  .strict();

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
  const admitOverview = localAdmission(port, refusal, { origin: "own" });
  const overview = overviewRoutes({
    includeStatusRoutes: false,
    isOwnPage: (req) => {
      const origin = req.headers.get("origin");
      return req.method === "POST"
        ? isOwnLoopbackOrigin(origin, port)
        : origin === null || isOwnLoopbackOrigin(origin, port);
    },
    onMutate: undefined,
    run: hostPlatform.runHelper,
  });
  const pairedPhones = createPairedPhoneRoutes({
    isBeforeBoundary,
    pairedPhoneCheck,
    port,
  });
  const readHandoffs = handoffOps.read ?? readComputerHandoffsReply;
  const ackHandoffs = handoffOps.ack ?? acknowledgeComputerHandoffs;
  const openHandoff = handoffOps.open ?? openComputerHandoffAction;
  const clearHandoff = handoffOps.clear ?? clearComputerHandoff;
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
    .post("/sign-in/auto", async (c) => {
      const call = AutoSignInCall.safeParse(
        await c.req.json().catch(() => null)
      );
      if (!call.success) {
        return Response.json(
          {
            attempted: false,
            outcome: "skipped",
            why: "invalid automatic sign-in request.",
          },
          { headers: HEADERS, status: 400 }
        );
      }
      return Response.json(
        await signInAutomatically({
          beforeTyping: () =>
            checkAutoSignInTurn({
              assignmentId: call.data.assignmentId,
              turnId: call.data.turnId,
            }),
          cardVersion: call.data.cardVersion,
          ref: call.data.ref,
        }),
        { headers: HEADERS }
      );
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
    .post("/browser/checkout", async (c) => {
      const parsed = CheckoutRequest.safeParse(
        await c.req.json().catch(() => null)
      );
      if (!parsed.success) return c.body(null, 400);
      const { need, assignment, deadline } = parsed.data;
      try {
        if ((await readOpenAssignmentWork(assignment))?.power !== "full")
          return c.body(null, 403);
        return Response.json(
          await inspectPurchase(need, assignment, deadline),
          { headers: HEADERS }
        );
      } catch {
        return c.body(null, 409);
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
        const thread = c.req.header("x-life-thread");
        const worker =
          thread !== undefined && thread !== ""
            ? readAgentServiceStore((db) => {
                const active = resolveActiveWorkerBySession(db, thread);
                const turn = active && openTurn(db, active.agent.id);
                return turn &&
                  turn.session === thread &&
                  turn.assignment_id === active.assignment.id
                  ? turn.assignment_id
                  : undefined;
              }, undefined)
            : undefined;
        const id = worker?.state === "ok" ? worker.value : undefined;
        const assignment =
          id !== undefined &&
          (await readOpenAssignmentWork(id))?.power === "full"
            ? id
            : undefined;
        return Response.json(
          await browse(use.data, undefined, undefined, assignment),
          { headers: HEADERS }
        );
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
