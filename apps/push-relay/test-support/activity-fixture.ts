// Opaque synthetic bytes for wire tests. Authentication is tested at the two endpoints.
import { z } from "zod";

import { apnsRequestOf, referenceSecondsOf } from "../apns-request";
import type { LifeActivityPush, SealedActivityPush } from "../push";

export const sealedActivity = (
  event: LifeActivityPush["event"]
): SealedActivityPush => ({
  event,
  kind: "liveActivity",
  priority: 10,
  state: {
    box: Buffer.alloc(60, 1).toString("base64"),
    event,
    generation: 7,
    sequence: 3,
    v: 2,
  },
});

const Body = z.object({ aps: z.looseObject({ timestamp: z.number() }) });

/** Historical size and display baseline only. Before cutover, a small spoken state included both readers' fields. */
export function historicalActivityBody(push: LifeActivityPush, older = false) {
  const { event, state } = push;
  const wire = { ...push, state: sealedActivity(event).state };
  const { aps } = Body.parse(
    JSON.parse(apnsRequestOf(wire, "example.test").body)
  );
  if (!("heyLife" in state.lead)) {
    return { aps: { ...aps, "content-state": state } };
  }
  const spoken = state.lead.heyLife.state;
  const whole = older
    ? {
        agentCount: 0,
        agents: [],
        agentsLead: false,
        at: referenceSecondsOf(Date.now()),
        id: spoken.id,
        lead: state.lead,
      }
    : state;
  const both = { ...spoken, ...whole };
  const content =
    Buffer.byteLength(JSON.stringify(both)) <= 3600
      ? both
      : older
        ? spoken
        : whole;
  if (older && event === "start") {
    aps["attributes-type"] = "HeyLifeActivityAttributes";
  }
  return { aps: { ...aps, "content-state": content } };
}
