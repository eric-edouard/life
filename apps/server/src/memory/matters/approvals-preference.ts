import { readOwnerName } from "../../models/prompt-parts";

/** The scope of the owner's Approvals preference: when an agent acts and when it asks first. */
export const APPROVALS_SCOPE = "Life approvals";

/** An approvals text as an agent reads it. */
export const approvalsBlockOf = (text: string) =>
  `${readOwnerName()}'s Approvals preference (scope \`${APPROVALS_SCOPE}\`), subject to more specific instructions:\n${text}`;
