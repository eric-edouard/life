import { ProtocolError } from "@modelcontextprotocol/server";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { except } from "hono/combine";
import { z } from "zod";

import { notDone, Refused } from "../../core/refused";
import { MAX_POLL_WAIT_MS, PollParams } from "../../events/events";
import { readCurrentSituation } from "../../memory/pages/situation-reads";
import { isoDate } from "../../records/fields";
import { MatterListQuery } from "../../wire/matter-list-query";
import { signInToNetwork } from "../bridges/network-sign-in";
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
import { macLinkAddress } from "../connector/mac-link";
import { mintMacAppLink } from "../connector/oauth";
import { HALF_STARTED, hasGatewayStartFailed } from "../health/gateway-start";
import type { Integration } from "../integrations/integrations";
import { integrationsNow } from "../integrations/integrations";
import {
  latestCallsOf,
  latestMessagesOf,
  LatestMessagesQuery,
} from "../messaging/latest-messages";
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
import { readKeptSite } from "../site-sign-in/kept-sign-ins";
import { runPublicBrowserUse } from "../site-sign-in/owner-browser-turns";
import { readSignedInSite } from "../site-sign-in/sign-in-by-his-word";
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
import { createLocalRpcRoutes } from "./local-rpc-routes";
import { createOverviewStatusRoutes } from "./mac-overview-routes";
import { createPairedPhoneRoutes, setupLines } from "./status-reads-paired";
import { liveFold } from "./tools/messaging-tools";
import { SetupAsk, webAddressStatus } from "./web-address";

const LocalEventWaitBody = z
  .object({
    arguments: z.record(z.string(), z.unknown()).optional(),
    cursor: z.string().nullable().optional(),
    name: z.string().min(1),
    wait: z.literal(0).optional(),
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
    .route("/", createLocalRpcRoutes({ browse, readKept, readSite, signIn }));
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
