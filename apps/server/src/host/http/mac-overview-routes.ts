import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { z } from "zod";

import { notDone, refusalOfWords, Refused } from "../../core/refused";
import { OverviewAction } from "../../wire/overview";
import { HEADERS, text } from "../connector/connector-http";
import { detectFriendlyComputerName } from "../connector/satellite-pair-key";
import { hostPlatform } from "../platform/host-platform";
import type { SetupRunner } from "../platform/host-platform-contract";
import { changeSetting } from "../settings/settings-gate";
import { readSettingsView } from "../setup/settings-view";
import { ActivityWordsQuery, readActivityWords } from "../status/activity-page";
import {
  activityPageForPairedComputer,
  overviewForPairedComputer,
} from "../status/overview-words";
import { overviewRoutes } from "../status/overview/overview-page";
import { createOverview } from "../status/read-overview";
import { readActivityText } from "../status/saved-conversation-text";
import { isBeforeWriteBoundary } from "../updates/recovery-handshake";
import type { Admitted } from "./auth";
import { appKindOfAuth } from "./auth";
import { readJsonBody } from "./owner-route-helpers";
import { webAddressStatus } from "./web-address";

const ActivityContentQuery = z
  .object({
    from: z.coerce.number().int().min(0).optional(),
    id: z.string().min(1).max(200),
  })
  .strict();

const SettingsChangeBody = z
  .object({
    changes: z
      .array(
        z
          .object({ key: z.string().min(1), value: z.unknown() })
          .strict()
          .refine(
            (c) =>
              Object.prototype.hasOwnProperty.call(c, "value") &&
              c.value !== undefined,
            { message: "value is required" }
          )
      )
      .min(1)
      .max(20),
    confirmed: z.boolean().optional(),
  })
  .strict();

const ALLOWED_PRESS_KINDS = new Set<OverviewAction["kind"]>([
  "turn_on",
  "choose",
]);

/**
 * Shared status routes for the computer overview (`GET /status/overview`, `activity`, `words`,
 * `GET|POST /status/settings`), mounted both on `LOCAL_PORT` and behind the Mac app's connector door.
 * When `computerName` is provided (the paired Mac app), visible strings name that computer instead of "this Mac".
 */
export function createOverviewStatusRoutes({
  computerName,
  readOverview = createOverview(webAddressStatus),
}: {
  computerName?: () => Promise<string>;
  readOverview?: ReturnType<typeof createOverview>;
} = {}) {
  const resolveName = async (): Promise<string | undefined> => {
    if (!computerName) {
      return undefined;
    }
    try {
      const raw = (await computerName()).trim();
      if (raw === "" || /^this (mac|pc)$/i.test(raw)) {
        return "your computer";
      }
      return raw;
    } catch {
      return "your computer";
    }
  };
  return new Hono()
    .get("/status/overview", async () => {
      const overview = await readOverview();
      if (overview === null) {
        return text("still reading", 503);
      }
      const name = await resolveName();
      return Response.json(
        name === undefined
          ? overview
          : overviewForPairedComputer(overview, name),
        { headers: HEADERS }
      );
    })
    .get("/status/overview/activity", async (c) => {
      const q = ActivityWordsQuery.safeParse(c.req.query());
      if (!q.success) {
        return text("not an activity query", 400);
      }
      const page = await readActivityWords(q.data);
      const name = await resolveName();
      return Response.json(
        name === undefined ? page : activityPageForPairedComputer(page, name),
        { headers: HEADERS }
      );
    })
    .get("/status/overview/words", async (c) => {
      const q = ActivityContentQuery.safeParse(c.req.query());
      if (!q.success) {
        return text("not a content query", 400);
      }
      const found = await readActivityText(q.data.id, q.data.from);
      return found
        ? Response.json(found, { headers: HEADERS })
        : text("nothing to open by this id", 404);
    })
    .get("/status/settings", async () =>
      Response.json(await readSettingsView(), { headers: HEADERS })
    )
    .post("/status/settings", async (c) => {
      const parsed = SettingsChangeBody.safeParse(await readJsonBody(c));
      if (!parsed.success) {
        return Response.json(
          { error: notDone("invalid settings change request.").message },
          { headers: HEADERS, status: 400 }
        );
      }
      try {
        const results = await changeSetting(
          parsed.data.changes,
          "Life on Mac",
          "tap",
          parsed.data.confirmed === true ? { by: "tap" } : undefined
        );
        return Response.json({ ok: true, results }, { headers: HEADERS });
      } catch (e) {
        const message =
          e instanceof Refused ||
          (e instanceof Error &&
            (refusalOfWords(e.message) !== undefined ||
              e.message.startsWith("Only partly done:")))
            ? e.message
            : notDone("Life couldn't save this setting.").message;
        return Response.json(
          { error: message },
          { headers: HEADERS, status: 400 }
        );
      }
    });
}

const withNoStore = (res: Response): Response => {
  if (res.headers.get("cache-control") === "no-store") {
    return res;
  }
  const headers = new Headers(res.headers);
  headers.set("cache-control", "no-store");
  return new Response(res.body, { headers, status: res.status });
};

/**
 * The Mac app's overview door on the connector: `overviewRoutes` itself behind `appKindOfAuth === "macApp"`,
 * an exact path+method allowlist, and a press-kind filter (`turn_on` and `choose` alone).
 * Leaves out `key-unsaved` (404), exports, imports, `continue_import`, `pair-link`, and local-screen actions.
 */
export function macOverviewRoutes({
  computerName = detectFriendlyComputerName,
  isBeforeBoundary = () => isBeforeWriteBoundary(),
  readOverview = createOverview(webAddressStatus),
  run = hostPlatform.runHelper,
}: {
  computerName?: () => Promise<string>;
  isBeforeBoundary?: () => boolean;
  readOverview?: ReturnType<typeof createOverview>;
  run?: SetupRunner;
} = {}) {
  const status = createOverviewStatusRoutes({ computerName, readOverview });
  const overview = overviewRoutes({
    host: {
      read: (path, init) =>
        Promise.resolve(
          status.request(new Request(`http://127.0.0.1${path}`, init))
        ),
    },
    includeStatusRoutes: true,
    isOwnPage: () => true,
    onMutate: undefined,
    run,
  });

  const guard: MiddlewareHandler<Admitted> = async (c, next) => {
    if (appKindOfAuth(c.get("auth")) !== "macApp") {
      return text("paired Mac app only", 403);
    }
    if (isBeforeBoundary()) {
      return text("an update is starting, try again in a minute", 503);
    }
    return await next();
  };

  const forward = async (req: Request) =>
    withNoStore(await overview.app.fetch(req));

  const app = new Hono<Admitted>();
  for (const path of [
    "/status/overview",
    "/status/overview/activity",
    "/status/overview/words",
    "/overview/screen",
  ]) {
    app.get(path, guard, (c) => forward(c.req.raw));
  }
  for (const path of [
    "/overview/screen/forget",
    "/overview/satellite/collect",
    "/overview/satellite/disconnect",
  ]) {
    app.post(path, guard, (c) => forward(c.req.raw));
  }
  app.post("/overview/press", guard, async (c) => {
    const rawBody = await c.req.text();
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody);
    } catch {
      return text("not an action", 400);
    }
    const action = OverviewAction.safeParse(parsedJson);
    if (!action.success) {
      return text("not an action", 400);
    }
    if (!ALLOWED_PRESS_KINDS.has(action.data.kind)) {
      return text("not allowed from the Mac app", 403);
    }
    return await forward(
      new Request(c.req.url, {
        body: rawBody,
        headers: c.req.raw.headers,
        method: c.req.method,
        signal: c.req.raw.signal,
      })
    );
  });
  return app;
}
