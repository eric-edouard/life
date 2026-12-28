import { Hono } from "hono";

import type { OverviewNode } from "../../wire/overview";
import { HEADERS, text } from "../connector/connector-http";
import { createOverview } from "../status/read-overview";
import type { Admitted } from "./auth";
import { isOwnersApp } from "./sign-in-routes";
import { webAddressStatus } from "./web-address";

// Only sources that can move to a helper have a collector, even while collected on the host.
// Excludes free-text `status` (which can contain account email addresses).
function flowNodeOf({
  arrived,
  collectedOn,
  group,
  health,
  hostComputer,
  icon,
  id,
  line,
  name,
}: OverviewNode) {
  return {
    arrived,
    collectedOn,
    group,
    health,
    ...(hostComputer !== undefined ? { hostComputer } : {}),
    hostOnly: collectedOn === undefined,
    icon,
    id,
    line,
    name,
  };
}

export function liveFlowRoute() {
  const readOverview = createOverview(webAddressStatus);
  return new Hono<Admitted>().get("/live-flow", async (c) => {
    if (!isOwnersApp(c)) {
      return text("paired phone or Mac app only", 403);
    }
    const overview = await readOverview();
    if (overview === null) {
      return text("overview not ready", 503);
    }
    const { computer, life, satellite, sources } = overview;
    return Response.json(
      {
        computer: flowNodeOf(computer),
        life: life.map(flowNodeOf),
        satellite: satellite
          ? {
              health: satellite.health,
              ...(satellite.hostComputer !== undefined
                ? { hostComputer: satellite.hostComputer }
                : {}),
              line: satellite.line,
              name: satellite.name,
              state: satellite.state,
            }
          : null,
        sources: sources.map(flowNodeOf),
      },
      { headers: HEADERS }
    );
  });
}
