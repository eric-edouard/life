import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CheckGroup } from "@life/server/src/core/names";
import { Push } from "@life/server/src/core/push";
import { SettingChange } from "@life/server/src/core/settings";
import { ITEM_STATES } from "@life/server/src/host/life-thread";
import { NetworkSignIn } from "@life/server/src/host/network-sign-in";
import { CHANGES, Option } from "@life/server/src/memory/card-request";
import { LINE_KINDS, MARKS } from "@life/server/src/memory/decision-lines";
import { MessageDraft } from "@life/server/src/memory/draft";
import { NEED_KINDS } from "@life/server/src/memory/needs";
import { BLOCKS } from "@life/server/src/records/answer-blocks";
import {
  MAIN_SESSION_ACT_KINDS,
  MAIN_SESSION_LINE_KINDS,
  PHONE_CHANGE_KEYS,
} from "@life/server/src/records/main-session-wire";
import type { BoardRow } from "./parity";

// The shown kinds (docs/glossary.md): everything Life's host or agent can make the phone show, from the server's and the
// app's own lists, never copied. `ASK_KINDS` are what the server sends as asks and answers, each with a fixture, a decode
// and a view or a line in ask-coverage.json (ask-coverage.test.ts); the rest the phone shows from settings, pushes, a
// network's sign-in, or its own state (Swift-only, read from the Swift source).

export const ASK_KINDS: Record<string, readonly string[]> = {
  "answer block": Object.keys(BLOCKS),
  "card change": CHANGES,
  "check group": CheckGroup.options,
  "decision line": LINE_KINDS,
  "draft field": Object.keys(MessageDraft.shape),
  "item state": ITEM_STATES,
  "main-session act": MAIN_SESSION_ACT_KINDS,
  "main-session line": MAIN_SESSION_LINE_KINDS,
  "need kind": NEED_KINDS,
  "option flag": Object.keys(Option.shape),
  "rating mark": MARKS,
};

const IOS = join(import.meta.dir, "../apps/lifelog/apps/ios");
const swift = (path: string) => readFileSync(join(IOS, path), "utf8");
const SEPARATORS = /[\s,]+/;
const ASSOCIATED = /\([^)]*\)/g;
const CASES = /\bcase[ \t]+([a-z][\w \t,]*)/g;
const PHONE_TURN = /case "([^"]+)": PhoneAnswer/g;
/** A Swift enum's case names, its associated values dropped: its body up to the first `}`. */
const swiftCasesOf = (path: string, name: string) => {
  const body =
    new RegExp(`enum ${name}\\b[^{]*\\{([^}]*)`).exec(swift(path))?.[1] ?? "";
  return [...body.replace(ASSOCIATED, "").matchAll(CASES)].flatMap(
    ([, names = ""]) => names.split(SEPARATORS).filter(Boolean)
  );
};

export const SHOWN_KINDS: Record<string, readonly string[]> = {
  ...ASK_KINDS,
  "capture condition": swiftCasesOf(
    "Kit/Sources/Incidents/CaptureCondition.swift",
    "CaptureCondition"
  ),
  "edge state": swiftCasesOf("Lifelog/Edge/EdgeView.swift", "EdgeState"),
  "network sign-in step": NetworkSignIn.shape.type.unwrap().options,
  "phone change": PHONE_CHANGE_KEYS,
  "phone turn": [
    ...swift("Kit/Sources/LifeConnector/Thread/ThreadTurns.swift").matchAll(
      PHONE_TURN
    ),
  ].map(([, words = ""]) => words),
  "push kind": Push.options.map((p) => p.shape.kind.value),
  "setting change": Object.keys(SettingChange.shape),
};

/** A shown kind's name: its list, then the kind in it. */
export const shownKindOf = (list: string, kind: string) => `${list}: ${kind}`;

// What draws a kind, named by the view code that does (never a label or a generic word): a kind with no entry is not
// drawn, except an item state, whose Swift case has its own name.
export const drawnAs: Record<string, RegExp> = {
  "answer block: document": /\bDocumentBlock\(/,
  "answer block: items": /\bItemsBlock\(/,
  "answer block: phrase": /\bPhraseBlock\(/,
  "answer block: place": /\bPlaceBlock\(/,
  "answer block: question": /\bQuestionBlock\(/,
  "answer block: settings": /\bLiveSettingsBlock\(/,
  "answer block: table": /\bTableBlock\(/,
  "answer block: which_person": /\bWhichPersonBlock\(/,
  "card change: edit:tap": /\btap: true\b/,
  "card change: edit:words": /\blife\.opened\b/,
  "card change: message": /\bDraftBlock\(/,
  "check group: at organization": /\.atOrganization\b/,
  "check group: contacts card": /case \.contactsCard\b/,
  "check group: decision": /\bAskCard\(/,
  "check group: ending": /case \.ending:/,
  "check group: name": /\.personOrName\b/,
  "check group: new matter": /case \.newMatter:/,
  "check group: same person": /\.samePerson\b/,
  "check group: voice": /case \.voice:/,
  "decision line: sent": /\bSentLine\(/,
  "draft field: channel": /\bdraft\.channel\b/,
  "draft field: file": /\bdraft\.file\b/,
  "draft field: reaction": /\bdraft\.reaction\b/,
  "draft field: subject": /\bdraft\.subject\b/,
  "draft field: text": /\bdraft\.text\b/,
  "draft field: to": /\bdraft\.to\b/,
  "item state: later": /case \.later:/,
  "item state: needs_you": /case \.needsYou\b/,
  "item state: outdated": /case \.outdated:/,
  "item state: settled": /case \.settled:/,
  "item state: under_way": /case \.underWay:/,
  "item state: waiting_on_someone": /case \.waitingOnSomeone:/,
  "main-session line: block": /\bAnswerView\(/,
  "main-session line: reaction": /\blifeReaction\b/,
  "main-session line: step": /\bStepsLine\(\s*verb:/,
  "main-session line: thinking": /\bStepsLine\(\)/,
  "main-session line: words": /\bAnswerView\(/,
  "need kind: account": /\bNeedRows\(/,
  "need kind: amount": /\bNeedRows\(/,
  // The outcome rows of a calendar add, a paid run and a look for it done (`ItemRow.outcome`) and the cards' own parts.
  "need kind: apify": /\bSpendLine\(|\.kind == \.apify|\.apify\)/,
  "need kind: app": /\bNeedRows\(/,
  "need kind: event": /\bEventBox\(|\.event\)/,
  "need kind: link": /\bLinkCard\(/,
  "need kind: place": /\bNeedRows\(/,
  "need kind: qr": /\bPayCodeBox\(/,
  "need kind: text": /\bNeedRows\(/,
  "option flag: adds": /\$0\.adds\b|changed\?\.added/,
  "option flag: icon": /\$0\.icon\b/,
  "option flag: id": /\boption\.id\b/,
  "option flag: label": /\boption\.label\b/,
  "option flag: looks": /\.looks\b|\.looks == true/,
  "option flag: runs": /\$0\.runs\b|changed\?\.ran/,
  // His three marks, drawn by the rating row; the mapping from its marks is `RatingMark.of`.
  "rating mark: bad": /\bRatingMark\.of\b/,
  "rating mark: good": /\bRatingMark\.of\b/,
  "rating mark: okay": /\bRatingMark\.of\b/,
};

export type SyncStatus =
  | "designed, not built"
  | "can't show"
  | "no design"
  | "not compared"
  | "differs"
  | "matches";

/**
 * A shown kind's sync status (docs/glossary.md), never typed: `designed`, a design state draws it; `drawn`, the app has a
 * view for it; `rows`, its parity board rows. Its worst row decides. A kind the app can't draw is "designed, not built"
 * once a design exists, else "can't show".
 */
export const syncStatusOf = ({
  designed,
  drawn,
  rows,
}: {
  designed: boolean;
  drawn: boolean;
  rows: Pick<BoardRow, "green" | "status">[];
}): SyncStatus => {
  if (!drawn) {
    return designed ? "designed, not built" : "can't show";
  }
  if (!designed) {
    return "no design";
  }
  if (rows.some((r) => r.status === "not built")) {
    return "designed, not built";
  }
  if (rows.length === 0) {
    return "not compared";
  }
  return rows.every((r) => r.green) ? "matches" : "differs";
};

/**
 * A component link (docs/glossary.md): opens the Debug app on one shown kind, drawn from `props` in `state`, in the thread
 * `layout` (`ComponentLink`, Kit). Each value is percent-encoded on its own: a `+` stays a `+`, as the app reads it.
 */
export const componentLinkOf = (
  kind: string,
  {
    layout,
    props,
    state,
  }: {
    layout?: "threaded" | "pager" | "mix";
    props?: unknown;
    state?: string;
  } = {}
) => {
  const query = Object.entries({
    layout,
    props: props === undefined ? undefined : JSON.stringify(props),
    state,
  })
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${encodeURIComponent(value as string)}`)
    .join("&");
  return `lifelog://component/${encodeURIComponent(kind)}${query ? `?${query}` : ""}`;
};
