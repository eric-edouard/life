/**
 * The word stored for his agent, whatever its name: an ask's `target`, its source's name and its units' sender. Never
 * shown (what Life shows is the agent's name, an ask's `after.agent`).
 */
export const AGENT_WORD = "agent";

/**
 * The line that ends an agent's own post on GitHub, on a repo he listed for it (`desk.agentPostRepos`): the send guard
 * lets no other post through, and the GitHub source reads a post ending with it as his agent's, not his.
 */
export const AGENT_POST_SIGNATURE =
  "— Posted by an AI agent for this account, not reviewed before posting.";

/** The built-in agent his words about his registered agents are asked of (`change_registered_agent`): the agent service, which keeps its own list. */
export const AGENT_SERVICE_ID = "desk";

/** The heading an ask's rules open with in its system prompt (the agent service's `Open`, `isAsk`): its last part, so the question cases' replay keys on it alone (`scripts/evals/model-replay.ts`). */
export const RULES_HEADING = "# Life's rules";

/**
 * Life's developer contact: where a caretaker's feedback mail goes, a card's draft sent only on his Send (his ruling of
 * 22 Nov 2026: "Bug reports should be an email to me"). Public on purpose: the scrub skips it.
 */
export const DEVELOPER_CONTACT = "feedback@ericedouard.com";

/** Who asks Life's own checks (its guesses). */
export const LIFE_ASKER = "life";

/** Who asked a decision from his own app's token (no agent claim): a role, like `LIFE_ASKER`, never an agent's name. */
export const OWNER_ASKER = "owner";

/** The askers that are roles, not agents: none may name one of his agents, or it would read and withdraw their cards. */
export const ROLE_ASKERS = [AGENT_SERVICE_ID, OWNER_ASKER, LIFE_ASKER];
