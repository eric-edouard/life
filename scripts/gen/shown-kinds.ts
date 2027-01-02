import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { Push } from "@life/push-relay/push";
import { isObject } from "@life/server/src/core/settings";
import { ITEM_STATES } from "@life/server/src/host/life-thread/life-thread";
import { MessageDraft } from "@life/server/src/memory/asks/draft";
import { NEED_KINDS, RequestNeed } from "@life/server/src/memory/asks/needs";
import {
  CHANGES,
  Option,
} from "@life/server/src/memory/owner-requests/request-submission";
import {
  LINE_KINDS,
  MARKS,
  SubmittedRequestEvent,
} from "@life/server/src/memory/owner-requests/submitted-request-events";
import { BLOCKS } from "@life/server/src/wire/answer-blocks";
import {
  MAIN_SESSION_ACT_KINDS,
  MAIN_SESSION_LINE_KINDS,
  PHONE_CHANGE_KEYS,
} from "@life/server/src/wire/main-session-wire";
import {
  SETTING_DEFINITIONS,
  settingDefinitionOf,
} from "@life/server/src/wire/settings/setting-definitions";
import { z } from "zod";

import { RequestForOwnerGroup } from "../../apps/server/src/core/request-for-owner-group";
import shownKindsFile from "../../docs/design/shown-kinds.json" with { type: "json" };

/** One design state of a shown kind's entry (docs/design/shown-kinds.json): an App v4 scene, or another page. */
export interface ShownKindState {
  name: string;
  /** Another design page to draw instead of the prototype, its state in the hash when it takes one. */
  page?: string;
  /** The part of the phone it draws, the latest match; none: the whole phone. */
  part?: string;
  /** Not yet in the app, and what it waits on: "next" (the next batch), "waiting on <who>". */
  planned?: string;
  scene?: string[];
  /** Drawn across the whole row (a page wider than the phone). */
  wide?: boolean;
}

/** A shown kind's entry: the design component that draws it (its Swift name) and its design states. */
export interface ShownKindEntry {
  component?: string;
  states?: ShownKindState[];
}

/** docs/design/shown-kinds.json: each shown kind's entry by its name, the states that draw a whole screen, and the
 *  side-panel scenes no state draws with why. */
export interface ShownKinds {
  about: string;
  entries: Record<string, ShownKindEntry>;
  leftOut: Record<string, string>;
  scenes: ShownKindState[];
}

// The shown kinds (docs/glossary.md): everything Life's host or agent can make the phone show, from the server's and the
// app's own lists, never copied. `ASK_KINDS` are what the server sends as asks and answers, each with a fixture, a decode
// and a view or a line in ask-coverage.json (ask-coverage.test.ts); the rest the phone shows from settings, pushes, a
// network's sign-in, or its own state (Swift-only, read from the Swift source).

export const ASK_KINDS: Record<string, readonly string[]> = {
  "answer block": Object.keys(BLOCKS),
  "card change": CHANGES,
  "draft field": Object.keys(MessageDraft.shape),
  "item state": ITEM_STATES,
  "main-session act": MAIN_SESSION_ACT_KINDS,
  "main-session line": MAIN_SESSION_LINE_KINDS,
  "need kind": NEED_KINDS,
  "option flag": Object.keys(Option.shape),
  "rating mark": MARKS,
  "request group": RequestForOwnerGroup.options,
  "request line": LINE_KINDS,
};

const IOS = join(import.meta.dir, "../../apps/ios");
const swift = (path: string) => readFileSync(join(IOS, path), "utf8");
const SEPARATORS = /[\s,]+/;
const ASSOCIATED = /\([^)]*\)/g;
const CASES = /\bcase[ \t]+([a-z][\w \t,]*)/g;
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
  "phone change": PHONE_CHANGE_KEYS,
  "push kind": Push.options.map((p) => p.shape.kind.value),
  "setting change": SETTING_DEFINITIONS.map((d) => d.key),
};

/** A shown kind's name: its list, then the kind in it. */
export const shownKindOf = (list: string, kind: string) => `${list}: ${kind}`;

// What draws a kind, named by the view code that does (never a label or a generic word): a kind with no entry is not
// drawn, except an item state, whose Swift case has its own name.
export const drawnAs: Record<string, RegExp> = {
  "answer block: contact": /\bContactBlock\(/,
  "answer block: files": /\bSentFiles\(/,
  "answer block: items": /\bCardList\(/,
  "answer block: links": /\bLinkCard\(/,
  "answer block: place": /\bPlaceBlock\(/,
  "answer block: question": /\bQuestionBlock\(/,
  "answer block: settings": /\bSettingsAnswerBlock\(/,
  "answer block: visual": /\bRichVisualView\(/,
  // Kit folds it with `handEditedAt` into `RequestForOwner.isHandEdited`, the draft's "Your own words".
  "card change: edit:hand": /\.editHand\b|\.isHandEdited\b/,
  "card change: edit:tap": /\btap: true\b/,
  "card change: edit:words": /\bcards\.threadScreen\b/,
  "card change: message": /\bDraftView\(/,
  // Kit folds `text` and `bubbles` into `bubbleWords`, and `translation` and `translations` into `bubbleTranslations`.
  "draft field: bubbles": /\bdraft\??\.bubbleWords\b/,
  "draft field: channel": /\bdraft\.channel\b/,
  "draft field: files": /\bdraft\.files\b/,
  "draft field: reaction": /\bdraft\.reaction\b/,
  "draft field: replacesMessage": /\bdraft\.replacesMessage\b/,
  "draft field: subject": /\bdraft\.subject\b/,
  "draft field: text": /\bdraft\??\.bubbleWords\b/,
  "draft field: to": /\bdraft\??\.to\b/,
  "draft field: translation": /\bdraft\??\.bubbleTranslations\b/,
  "draft field: translations": /\bdraft\??\.bubbleTranslations\b/,
  "item state: later": /case \.later:/,
  "item state: needs_you": /case \.needsYou\b/,
  "item state: outdated": /case \.outdated:/,
  "item state: settled": /case \.settled:/,
  "item state: under_way": /case \.underWay:/,
  "item state: waiting_on_someone": /case \.waitingOnSomeone:/,
  "main-session act: setting": /\bPhoneSettings\.apply\(/,
  "main-session line: block": /\bAnswerView\(/,
  "main-session line: block_delta": /\bstreamingHTML:\s*state\.partialHTML\b/,
  "main-session line: block_loading": /\bVisualLoadingCanvas\(/,
  "main-session line: compacting": /\bisCompacting\b/,
  "main-session line: face_id": /\bInlineFaceIDRow\(/,
  "main-session line: reaction": /\blifeReaction\b/,
  "main-session line: status": /\bstage: live\.stage\b/,
  "main-session line: step": /\bStepsLine\(\s*verb:/,
  "main-session line: thinking": /\bUICopy\.thinking\b/,
  "main-session line: words": /\bAnswerView\(/,
  "need kind: account": /\bNeedRows\(/,
  "need kind: amount": /\bNeedRows\(/,
  "need kind: app": /\bNeedRows\(/,
  "need kind: call": /\bCallBox\(/,
  "need kind: browser": /\bBrowserTurnStep\(/,
  "need kind: event": /\bEventBox\(|\.event\)/,
  "need kind: link": /\bLinkCard\(/,
  "need kind: place": /\bNeedRows\(/,
  "need kind: purchase": /\bPurchaseCard\(/,
  "need kind: qr": /\bPayCodeBox\(/,
  // A sign-in's site and account rows, and its form under the card's answers.
  "need kind: signin": /\bSignInForm\(/,
  "need kind: admin": /\bCommandBox\(/,
  "need kind: text": /\bNeedRows\(/,
  "option flag: adds": /\$0\.adds\b|changed\?\.added|AnswerOutcome\.of\(/,
  "option flag: icon": /\$0\.icon\b|\banswer\.icon\b/,
  "option flag: id": /\boption\.id\b/,
  "option flag: label": /\boption\.label\b/,
  // His look is drawn through Kit's `AnswerOutcome` ("Looking in your bank…") on the Ask screen.
  "option flag: looks": /\.looks\b|AnswerOutcome\.of\(/,
  "option flag: pays": /\.pays\b/,
  // Hand-over reports use the ordinary answer labels, with the attempt carried by each purchaseReport.
  "option flag: purchaseReport": /\boption\.label\b/,
  "option flag: signsIn": /\$0\.signsIn\b/,
  "option flag: runsAdmin": /\.runsAdmin\b/,
  "option flag: verifiesOwner": /\.verifiesOwner\b/,
  "option flag: unlocksHost": /\.unlocksHost\b/,
  "option flag: showsComputer": /\.showsComputer\b/,
  "option flag: computerFocus": /\bComputerScreenFocus\(/,
  "option flag: runs": /\$0\.runs\b|changed\?\.ran|AnswerOutcome\.of\(/,
  // His three marks, drawn by the rating row; the mapping from its marks is `RatingMark.of`.
  "rating mark: bad": /\bRatingMark\.of\b/,
  "rating mark: good": /\bRatingMark\.of\b/,
  "rating mark: okay": /\bRatingMark\.of\b/,
  "request group: agent question": /\bCardFullScreenView\(/,
  "request group: at organization": /\.atOrganization\b/,
  "request group: contacts card": /case \.contactsCard\b/,
  "request group: ending": /case [^:\n]*\.ending[,:]/,
  "request group: name": /\.personOrName\b/,
  "request group: same person": /\.samePerson\b/,
  "request group: voice": /case \.voice:/,
  "request line: draft-edited": /\.handEditedAt\b/,
  "request line: purchase-handed": /\boption\.label\b/,
  "request line: purchase-result": /\.purchaseResult\b/,
  "request line: ran": /AnswerOutcome\.of\(|AnswerOutcome\.shown\(/,
  "request line: runtime-approval-continued": /\.canContinueRuntimeApproval\b/,
  "request line: sent": /\bSentLine\(/,
};

/** Kinds the wire never names: the server folds each into a field of the card it reads (`submitted-request-state.ts`),
 * so their fixture and decode are that field's. His hand edit (`draft-edited`) is the card's `handEditedAt`. */
export const foldedInto: Record<string, string> = {
  "request line: draft-edited": "handEditedAt",
  // The hand-over stays on the host. Its browser id reaches the owner only on the report options.
  "request line: purchase-handed": "purchaseReport",
  "request line: purchase-result": "purchaseResult",
  "request line: runtime-approval-continued": "continuedAt",
};

const ROOT = join(import.meta.dir, "../..");
const filesUnder = (root: string, ext: string) =>
  readdirSync(root, { encoding: "utf8", recursive: true })
    .filter((f) => f.endsWith(ext))
    .map((f) => join(root, f));

/** The app's views (with the card UI it shares, `LifeUI/`) as one text, read for `drawnAs`: the Debug catalog's labels never count. */
export const readAppViews = () =>
  ["apps/ios/Life", "apps/ios/LifeUI"]
    .flatMap((folder) => filesUnder(join(ROOT, folder), ".swift"))
    .filter((f) => !f.includes("/DesignSystem/Catalog/"))
    .map((f) => readFileSync(f, "utf8"))
    .join("\n");

/** The lists read from Swift: the app draws each of their kinds by definition. */
const SWIFT_ONLY = new Set(["capture condition"]);

const CARD_GROUP = "Asks & cards";
const THREAD_GROUP = "The thread";

/** Each list's group in the designs app's In code section, in the section's order. */
export const GROUP_OF: Record<string, string> = {
  "answer block": "Answers",
  "capture condition": "Connection",
  "card change": CARD_GROUP,
  "draft field": CARD_GROUP,
  "item state": "Items",
  "main-session act": THREAD_GROUP,
  "main-session line": THREAD_GROUP,
  "need kind": CARD_GROUP,
  "option flag": CARD_GROUP,
  "phone change": "Settings",
  "push kind": "Notifications",
  "rating mark": CARD_GROUP,
  "request group": CARD_GROUP,
  "request line": THREAD_GROUP,
  "setting change": "Settings",
};

const kindOf = (o: z.ZodObject) => {
  const kind: unknown = o.shape.kind;
  return kind instanceof z.ZodLiteral ? kind.value : undefined;
};
const BLOCK_BODIES = new Map<string, z.ZodType>(
  Object.entries(BLOCKS).map(([name, block]) => [name, block.body])
);
/** The kinds whose value is a field of a parent object: their example is that field of a fixture the parent parses. */
const PARENT: Record<string, z.ZodObject> = {
  "draft field": MessageDraft,
  "option flag": Option,
};
/** A kind's real zod schema, where the server has one: its value's, never a copy. */
const SCHEMA_OF: Record<string, (kind: string) => z.ZodType | undefined> = {
  ...Object.fromEntries(
    Object.entries(PARENT).map(([list, parent]) => [
      list,
      (k: string): z.ZodType | undefined => {
        const field: unknown = parent.shape[k];
        return field instanceof z.ZodType ? field : undefined;
      },
    ])
  ),
  "answer block": (k) => BLOCK_BODIES.get(k),
  "need kind": (k) => RequestNeed.options.find((o) => kindOf(o) === k),
  "push kind": (k) => Push.options.find((o) => kindOf(o) === k),
  "request line": (k) =>
    SubmittedRequestEvent.options.find((o) => kindOf(o) === k),
  "setting change": (k) => settingDefinitionOf(k)?.value,
};
/** The field of a fixture's object that names its kind, by list (else `kind`). */
const KEY_OF: Record<string, string> = {
  "card change": "changed",
  "item state": "state",
  "rating mark": "mark",
  "request group": "group",
};

/** A shown kind's name split into its list and its kind (`shownKindOf`, backwards). */
const KIND_NAME = /: (.*)/;
const schemaOf = (kind: string) => {
  const [list = "", k = ""] = kind.split(KIND_NAME);
  return SCHEMA_OF[list]?.(k);
};

type Json = Record<string, unknown>;
/** Every object in a JSON value, itself and nested. */
const objectsIn = (v: unknown): Json[] => {
  if (Array.isArray(v)) {
    return v.flatMap(objectsIn);
  }
  return isObject(v) ? [v, ...Object.values(v).flatMap(objectsIn)] : [];
};

/** A wire value as its kind's input: the fields the schema doesn't know dropped (the wire adds its own, as `line`). */
const fitOf = (schema: z.ZodType, value: unknown) =>
  (schema instanceof z.ZodObject ? z.object(schema.shape) : schema).safeParse(
    value
  ).data;

/** A kind's default example: the first object of the wire fixtures that carries it, as its schema takes it; else none. */
const exampleOf = (list: string, k: string, objects: Json[]) => {
  const parent = PARENT[list];
  if (parent) {
    const fit = (o: Json) => {
      if (!(k in o)) {
        return undefined;
      }
      const parsed = fitOf(parent, o);
      return isObject(parsed) ? parsed : undefined;
    };
    return objects.map(fit).find(Boolean)?.[k];
  }
  if (SWIFT_ONLY.has(list)) {
    return undefined;
  }
  const schema = SCHEMA_OF[list]?.(k);
  const fit = (v: unknown) => (schema ? fitOf(schema, v) : v);
  if (list === "answer block") {
    return objects
      .filter((o) => o.kind === k)
      .map((o) => fit(o.body))
      .find(Boolean);
  }
  const key = KEY_OF[list] ?? "kind";
  return objects
    .filter(
      (o) =>
        (o[key] === k || (Array.isArray(o[key]) && o[key].includes(k))) &&
        (list !== "item state" || "card" in o)
    )
    .map(fit)
    .find(Boolean);
};

/** One shown kind as the designs app shows it (the `virtual:shown-kinds` module). */
export interface ShownKindPage {
  drawn: boolean;
  entry: ShownKindEntry;
  example: unknown;
  group: string;
  kind: string;
  /** Its value's JSON schema, from its zod schema; none when the server has none. */
  schema: unknown;
}

/** Every shown kind with its group, schema, example, whether the app draws it and its entry: read at the designs app's start. */
export const readShownKindPages = (): ShownKindPage[] => {
  const objects = filesUnder(join(ROOT, "fixtures/wire/life"), ".json").flatMap(
    (f) => objectsIn(JSON.parse(readFileSync(f, "utf8")))
  );
  const views = readAppViews();
  const { entries } = shownKindsFile as ShownKinds;
  const order = Object.values(GROUP_OF);
  return Object.entries(SHOWN_KINDS)
    .toSorted(
      ([a], [b]) =>
        order.indexOf(GROUP_OF[a] ?? "") - order.indexOf(GROUP_OF[b] ?? "")
    )
    .flatMap(([list, kinds]) =>
      kinds.map((k) => {
        const kind = shownKindOf(list, k);
        const schema = schemaOf(kind);
        return {
          drawn: SWIFT_ONLY.has(list) || Boolean(drawnAs[kind]?.test(views)),
          entry: entries[kind] ?? {},
          example: exampleOf(list, k, objects),
          group: GROUP_OF[list] ?? list,
          kind,
          schema: schema
            ? z.toJSONSchema(schema, { io: "input", unrepresentable: "any" })
            : null,
        };
      })
    );
};

/** A value checked against its kind's real zod schema: ok, or its issues with their paths. */
export const checkShownKind = (kind: string, value: unknown) => {
  const result = schemaOf(kind)?.safeParse(value);
  return !result || result.success
    ? { issues: [], ok: true }
    : {
        issues: result.error.issues.map((i) => ({
          message: i.message,
          path: i.path.map(String),
        })),
        ok: false,
      };
};
