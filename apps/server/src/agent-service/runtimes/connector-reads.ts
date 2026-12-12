// The connector's reads for the agent service's sessions (`READS_SERVER`): served by the agent tool server at `/reads/<agt_…>` (`agent-tool-server.ts`),
// given by every runtime the same way (`connectorReadsOf`), and to whom.

import { agentToolUrlsAt } from "../../../../claude-plugin/agent-tool-wire";
import { isMeasuredCopy } from "../../core/clock";
import { isOwnLife } from "../../core/platform";
import type { Agent } from "./contract";

/**
 * Whether a second Life's agents read that Life (the connector's reads beside their agent tool server): only a frozen copy measured
 * (a question case's, `isMeasuredCopy`). A demo's made-up Life keeps its agent tool server alone: some reads reach the Mac's own
 * stores (its contacts), which are his, not the demo's.
 */
export const isSecondLifeReading = () => isMeasuredCopy();

/** Whether the agent tool server serves the connector's reads at all: his own Life, or a frozen copy measured (`isSecondLifeReading`). */
export const isReadingThisLife = () => isOwnLife() || isSecondLifeReading();

/**
 * Whether an agent tool server's agent has the connector's reads beside it on every runtime (`hostReadsOf`, `pi-runtime.ts`), so a
 * tool page it is pointed to opens: his main session's (`isMain`), or a frozen copy's agents, on a Life whose agent tool server
 * serves them (`isReadingThisLife`).
 */
export const isReadingViaAgentTools = (isMain: boolean, isOwn = isOwnLife()) =>
  (isOwn && isMain) || (!isOwn && isSecondLifeReading());

/** Where agent `a`'s session reads the connector, with its agent tool server's key: beside its agent tool server, at `/reads/`. */
export const connectorReadsOf = (a: Agent) => ({
  key: a.agentToolConnection.key,
  url:
    agentToolUrlsAt(a.agentToolConnection.url)?.reads ??
    a.agentToolConnection.url,
});

/**
 * Whether agent `a`'s session on Claude or Codex reads the connector beside its agent tool server (`connectorReadsOf`): his main session (his
 * other agents there carry his own connector), and a frozen copy's agents (`isSecondLifeReading`). On pi, every agent
 * of his own Life reads it too (`pi-runtime.ts`).
 */
export const hostReadsOf = (a: Agent, isOwn: boolean) =>
  isReadingViaAgentTools(a.isMainSession === true, isOwn)
    ? connectorReadsOf(a)
    : undefined;
