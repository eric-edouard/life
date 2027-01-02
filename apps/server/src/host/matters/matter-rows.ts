import { clipWords } from "../../core/clip-words";
import {
  HOW_ASKED,
  isListedRequest,
  waitingCountOf,
} from "../../memory/asks/what-waits";
import { readMailStyleNow } from "../../memory/communication-styles/record-style-wants";
import { hiddenSourcesNow } from "../../memory/corrections/hidden-sources";
import { needsYouOf, openMatters } from "../../memory/needs-owner/matter-list";
import { requestsOnMatterOf } from "../../memory/needs-owner/owner-request-model";
import type { RequestForOwner } from "../../memory/owner-requests/requests-for-owner";
import { sentDraftsNow } from "../../memory/owner-requests/submitted-requests";
import { readHiddenSubjectsNow } from "../../memory/reads/hidden-visibility";
import { deepLinkOf } from "../../memory/refs/refs";
import { readPerson } from "../../personal/person-parts";
import { MatterListRow } from "../../wire/matter-list-query";
import type { MatterListQuery } from "../../wire/matter-list-query";
import {
  answerVersionOf,
  readOpenRequestsAndKey,
  requestWithEventZones,
  SHOWN_NAMING_WAIT_MS,
} from "../open-requests/open-requests";

// A matter row as every reader gives it (`read_matters`, `read_matter`, the agent service's count, a person's read): the row with
// how many of its open requests for the owner wait on him now and whether it needs him, over his open requests for the owner read once (`readOpenRequests`).

/** Each row with `pendingOwnerRequestCount` (those of its open requests that wait on him now, `requestsOnMatterOf`) and `needsYou` (`needsYouOf`, the one rule): a check on its page only (`isListedRequest`) counts in neither. Pure. */
export const matterRowsNowOf = <
  R extends { id: string; nextStep?: { kind: string }; status: string },
>(
  rows: readonly R[],
  open: readonly Pick<
    RequestForOwner,
    | "deadline"
    | "group"
    | typeof HOW_ASKED
    | "matter"
    | "ref"
    | "ridesOn"
    | "subject"
  >[]
) =>
  rows.map((m) => {
    const on = requestsOnMatterOf(open.filter(isListedRequest), m.id);
    const pendingOwnerRequestCount = waitingCountOf(on);
    const isYourMove = on.some(
      (c) => c.group === "your move" && c[HOW_ASKED]?.isQuiet !== true
    );
    const deepLink = deepLinkOf(m.id);
    return {
      ...m,
      ...(deepLink !== null && deepLink !== "" ? { deepLink } : {}),
      needsYou: needsYouOf(m, pendingOwnerRequestCount, isYourMove),
      pendingOwnerRequestCount,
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

/** The rows read for `keptFor` (the owner request key: its moving drops them all), by the query and the agents. */
let kept:
  | { keptFor: string; rows: Map<string, ReturnType<typeof readRows>> }
  | undefined;

/**
 * The matters as rows now (`openMatters`: running, or open or closed as asked, of one person, project or area when given), over his open requests for the owner read
 * once; each with its icon (`iconNow`) and `agentOf`'s agent: `read_matters` and a person's
 * read alike. Of one project, its page's head too (`project`). Read again only when its key changed: the owner request key
 * (`ownerRequestsAndKeyNow`: it covers the matter book's files and his day), the query, and the agents' stamp. `version` is the answer's own digest
 * (`answerVersionOf`): two processes giving the same version give the same rows.
 */
export const readMatterRowsNow = async (
  q: Parameters<typeof openMatters>[0] = {},
  agentOf?: NonNullable<Parameters<typeof openMatters>[1]> & { stamp: string }
) => (await readRowsAndRequestsNow(q, agentOf, true)).rows;

/** The matter rows (`readMatterRowsNow`) and the open requests for the owner they were read over, one read of each. */
async function readRowsAndRequestsNow(
  q: Parameters<typeof openMatters>[0] = {},
  agentOf?: NonNullable<Parameters<typeof openMatters>[1]> & { stamp: string },
  isCountingMatters = false
) {
  const {
    generation,
    requestsForOwner: open,
    key,
  } = await readOpenRequestsAndKey({
    ...(isCountingMatters ? {} : { coldNamingWaitMs: SHOWN_NAMING_WAIT_MS }),
    forMatters: isCountingMatters,
  });
  const keptFor = `${generation}:${key}`;
  // What he hides from memory changes the rows (`visibleMatterBookOf`), so it is part of their key.
  const { state = "running", ...filters } = q;
  const rest = JSON.stringify([
    state,
    filters,
    agentOf?.stamp ?? null,
    hiddenSourcesNow(),
  ]);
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
  return { requestsForOwner: open, rows: await read };
}

/**
 * `read_people_and_organizations` and `bun life memory person`: the person read (`readPerson`) with the matter rows and
 * his open requests for the owner read now (the same list `read_pending_owner_requests` reads). A mail address no paged person has carries the style a
 * mail to it takes (`readMailStyleNow`): in its person's `now` when someone goes by it, else as the whole answer.
 */
export async function readPeopleAndOrganizations(
  name?: string,
  o: Parameters<typeof readPerson>[1] = {}
) {
  const read = await readPerson(name, o, async () => {
    const { requestsForOwner, rows } = await readRowsAndRequestsNow();
    return {
      // Only the main session's digest tells a row's last words.
      matters: rows.matters.map((m) => ({ ...m, lastWords: undefined })),
      requestsForOwner: requestsForOwner.map(requestWithEventZones),
    };
  });
  if (typeof read !== "object") {
    return read;
  }
  const isNoOne = "noOne" in read;
  const isNow = "communicationStyleState" in read;
  const mail =
    name !== undefined && name !== "" && (isNoOne || isNow)
      ? await readMailStyleNow(name, sentDraftsNow)
      : undefined;
  if (mail === undefined) {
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

/** One visible list for both a compact tool read and the owner's linked answer. */
export async function readMatterList(query: MatterListQuery) {
  const { matters } = await readMatterRowsNow(query);
  const visibility = await readHiddenSubjectsNow(undefined, undefined, {
    mustBeCurrent: true,
  });
  return matters
    .filter((row) => !visibility.isMatterHidden(row))
    .map(({ areas, id, name, needsYou, nextStep, projects, status }) =>
      MatterListRow.parse({
        areas,
        id,
        name,
        needsYou,
        next:
          needsYou && nextStep?.text !== undefined
            ? clipWords(nextStep.text, 12)
            : undefined,
        projects,
        status,
      })
    );
}
