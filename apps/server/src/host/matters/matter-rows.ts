import { readMailStyleNow } from "../../memory/communication-styles/record-style-wants";
import { needsYouOf, openMatters } from "../../memory/matters/matter-list";
import { requestsOnMatterOf } from "../../memory/owner-requests/owner-request-model";
import type { RequestForOwner } from "../../memory/owner-requests/requests-for-owner";
import { sentDraftsNow } from "../../memory/owner-requests/submitted-requests";
import {
  HOW_ASKED,
  isInboxRequestForOwner,
  nowCountOf,
} from "../../memory/reads/opening-part";
import { deepLinkOf } from "../../memory/refs/refs";
import { readPerson } from "../../personal/person-parts";
import {
  answerVersionOf,
  checkWithEventZones,
  readOpenRequestsAndKey,
} from "../owner-requests/inbox";

// A matter row as every reader gives it (`read_matters`, `read_matter`, the agent service's count, a person's read): the row with
// how many of its open checks are in his `now` part and whether it needs him, over his open checks read once (`readOpenRequests`).

/** Each row with `nowDecisions` (its inbox checks in the `now` part, `requestsOnMatterOf`) and `needsYou` (`needsYouOf`, the one rule): a check on its page only (`isInboxRequestForOwner`) counts in neither. Pure. */
export const matterRowsNowOf = <
  R extends { id: string; nextStep?: { kind: string }; status: string },
>(
  rows: readonly R[],
  open: readonly Pick<
    RequestForOwner,
    "deadline" | "group" | typeof HOW_ASKED | "matter" | "ridesOn" | "subject"
  >[]
) =>
  rows.map((m) => {
    const on = requestsOnMatterOf(open.filter(isInboxRequestForOwner), m.id);
    const nowDecisions = nowCountOf(on);
    const isYourMove = on.some(
      (c) => c.group === "your move" && !c[HOW_ASKED]?.isQuiet
    );
    const deepLink = deepLinkOf(m.id);
    return {
      ...m,
      ...(deepLink && { deepLink }),
      needsYou: needsYouOf(m, nowDecisions, isYourMove),
      nowDecisions,
    };
  });

async function readRows(
  q: Parameters<typeof openMatters>[0],
  agentOf: Parameters<typeof openMatters>[1],
  open: Parameters<typeof matterRowsNowOf>[1]
) {
  const { matters, nextBefore, project } = await openMatters(q, agentOf);
  const answer = {
    matters: matterRowsNowOf(matters, open),
    nextBefore,
    project,
  };
  return { ...answer, version: answerVersionOf(JSON.stringify(answer)) };
}

/** The rows read for `keptFor` (the checks' key: its moving drops them all), by the query and the agents. */
let kept:
  | { keptFor: string; rows: Map<string, ReturnType<typeof readRows>> }
  | undefined;

/**
 * The matters as rows now (`openMatters`: running, or open or closed as asked, of one person, project or area when given), over his open checks read
 * once; each with its icon (`iconNow`) and `agentOf`'s agent: `read_matters` and a person's
 * read alike. Of one project, its page's head too (`project`). Read again only when its key changed: the checks' key
 * (`ownerRequestsAndKeyNow`: it covers the matter book's files and his day), the query, and the agents' stamp. `version` is the answer's own digest
 * (`answerVersionOf`): two processes giving the same version give the same rows.
 */
export const readMatterRowsNow = async (
  ...args: Parameters<typeof readRowsAndChecksNow>
) => (await readRowsAndChecksNow(...args)).rows;

/** The matter rows (`readMatterRowsNow`) and the open checks they were read over, one read of each. */
async function readRowsAndChecksNow(
  q: Parameters<typeof openMatters>[0] = {},
  agentOf?: NonNullable<Parameters<typeof openMatters>[1]> & { stamp: string }
) {
  const { checks: open, key } = await readOpenRequestsAndKey();
  const keptFor = key;
  const rest = JSON.stringify([q, agentOf?.stamp ?? null]);
  if (kept?.keptFor !== keptFor) {
    kept = { keptFor, rows: new Map() };
  }
  const { rows } = kept;
  let read = rows.get(rest);
  if (!read) {
    read = readRows(q, agentOf, open);
    rows.set(rest, read);
    read.catch(() => rows.delete(rest));
  }
  return { checks: open, rows: await read };
}

/**
 * `read_people_and_organizations` and `bun life memory person`: the person read (`readPerson`) with the matter rows and
 * his open checks read now (the same list `read_pending_owner_requests` reads). A mail address no paged person has carries the style a
 * mail to it takes (`readMailStyleNow`): in its person's `now` when someone goes by it, else as the whole answer.
 */
export async function readPeopleAndOrganizations(
  name?: string,
  o: Parameters<typeof readPerson>[1] = {}
) {
  const read = await readPerson(name, o, async () => {
    const { checks, rows } = await readRowsAndChecksNow();
    return {
      decisions: checks.map(checkWithEventZones),
      matters: rows.matters,
    };
  });
  const isNoOne = typeof read === "object" && "noOne" in read;
  const isNow = typeof read === "object" && "communicationStyleState" in read;
  const mail =
    name && (isNoOne || isNow) && (await readMailStyleNow(name, sentDraftsNow));
  if (!mail) {
    return read;
  }
  return isNoOne
    ? mail
    : {
        ...read,
        communicationStyle: mail.communicationStyle,
        communicationStyleState: mail.communicationStyleState,
      };
}
