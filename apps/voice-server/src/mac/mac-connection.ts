import type { MacEngine } from "@voice/db/schema";

/** Transport proof for one socket; durable dictation rules stay in the Mac-watch store. */
export interface ConnectionState {
  engines: MacEngine[] | null;
  heardAt: Date;
  phase: "connected" | "ready" | "failed" | "disconnected";
}
export type ConnectionEvent =
  | { kind: "hello"; engines: MacEngine[] }
  | { kind: "proof"; at: Date }
  | { kind: "refused" }
  | { kind: "closed" };

export const connected = (): ConnectionState => ({
  engines: null,
  heardAt: new Date(0),
  phase: "connected",
});
/** A closed or refused connection cannot add proof; replacing the socket creates new state. */
export function transitionConnection(
  state: ConnectionState,
  event: ConnectionEvent
): ConnectionState {
  if (state.phase === "failed" || state.phase === "disconnected") {
    return state;
  }
  switch (event.kind) {
    case "hello":
      return { ...state, engines: event.engines, phase: "ready" };
    case "proof":
      return event.at > state.heardAt ? { ...state, heardAt: event.at } : state;
    case "refused":
      return { ...state, phase: "failed" };
    case "closed":
      return { ...state, phase: "disconnected" };
    default: {
      return event satisfies never;
    }
  }
}
