// The connector's reads for the desk's sessions (`READS_SERVER`): served by the door at `/reads/<agt_…>` (`agent-tool-server.ts`),
// given by every runtime the same way (`connectorReadsOf`), and to whom.

import { doorUrlsAt } from "../../../../claude-plugin/agent-tool-wire";
import { isMeasuredCopy } from "../../core/clock";
import { isOwnLife } from "../../core/platform";
import type { Agent } from "./contract";

/**
 * Whether a second Life's agents read that Life (the connector's reads beside their door): only a frozen copy measured
 * (a question case's, `isMeasuredCopy`). A demo's made-up Life keeps its door alone: some reads reach the Mac's own
 * stores (its contacts), which are his, not the demo's.
 */
export const isSecondLifeReading = () => isMeasuredCopy();

/** Whether the door serves the connector's reads at all: his own Life, or a frozen copy measured (`isSecondLifeReading`). */
export const isReadingThisLife = () => isOwnLife() || isSecondLifeReading();

/**
 * Whether a door's agent has the connector's reads beside it on every runtime (`hostReadsOf`, `pi-runtime.ts`), so a
 * tool page it is pointed to opens: his main session's (`isMain`), or a frozen copy's agents, on a Life whose door
 * serves them (`isReadingThisLife`).
 */
export const isReadingAtDoor = (isMain: boolean, isOwn = isOwnLife()) =>
  (isOwn && isMain) || (!isOwn && isSecondLifeReading());

/** Where agent `a`'s session reads the connector, with its door's key: beside its door, at `/reads/`. */
export const connectorReadsOf = (a: Agent) => ({
  key: a.door.key,
  url: doorUrlsAt(a.door.url)?.reads ?? a.door.url,
});

/**
 * Whether agent `a`'s session on Claude or Codex reads the connector beside its door (`connectorReadsOf`): his main session (his
 * other agents there carry his own connector), and a frozen copy's agents (`isSecondLifeReading`). On pi, every agent
 * of his own Life reads it too (`pi-runtime.ts`).
 */
export const hostReadsOf = (a: Agent, isOwn: boolean) =>
  isReadingAtDoor(a.isMainSession === true, isOwn)
    ? connectorReadsOf(a)
    : undefined;
