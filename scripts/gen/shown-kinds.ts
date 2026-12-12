import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Push } from "@life/push-relay/push";
import { isObject } from "@life/server/src/core/settings";
import { ITEM_STATES } from "@life/server/src/host/owner-requests/life-thread";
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
import type { ShownKindEntry, ShownKinds } from "../../apps/design/src/catalog";
import { RequestForOwnerGroup } from "../../apps/server/src/core/request-for-owner-group";
import shownKindsFile from "../../docs/design/shown-kinds.json";

// The shown kinds (docs/glossary.md): everything Life's host or agent can make the phone show, from the server's and the
// app's own lists, never copied. `ASK_KINDS` are what the server sends as asks and answers, each with a fixture, a decode
// and a view or a line in ask-coverage.json (ask-coverage.test.ts); the rest the phone shows from settings, pushes, a
// network's sign-in, or its own state (Swift-only, read from the Swift source).

export const ASK_KINDS: Record<string, readonly string[]> = {
  "answer block": Object.keys(BLOCKS),
  "card change": CHANGES,
  "decision group": RequestForOwnerGroup.options,
  "decision line": LINE_KINDS,
  "draft field": Object.keys(MessageDraft.shape),
  "item state": ITEM_STATES,
  "main-session act": MAIN_SESSION_ACT_KINDS,
  "main-session line": MAIN_SESSION_LINE_KINDS,
  "need kind": NEED_KINDS,
  "option flag": Object.keys(Option.shape),
  "rating mark": MARKS,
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
  "answer block: document": /\bDocumentBlock\(/,
  "answer block: items": /\bCardList\(/,
  "answer block: phrase": /\bPhraseBlock\(/,
  "answer block: place": /\bPlaceBlock\(/,
  "answer block: question": /\bQuestionBlock\(/,
  "answer block: settings": /\bSettingsAnswerBlock\(/,
  "answer block: table": /\bTableBlock\(/,
  "answer block: which_person": /\bWhichPersonBlock\(/,
  "card change: edit:hand": /\.editHand\b/,
  "card change: edit:tap": /\btap: true\b/,
  "card change: edit:words": /\blife\.cards\.threadScreen\b/,
  "card change: message": /\bDraftBlock\(/,
  "decision group: agent question": /\bCardFullScreenView\(/,
  "decision group: at organization": /\.atOrganization\b/,
  "decision group: contacts card": /case \.contactsCard\b/,
  "decision group: ending": /case [^:\n]*\.ending[,:]/,
  "decision group: name": /\.personOrName\b/,
  "decision group: new matter": /case \.newMatter:/,
  "decision group: same person": /\.samePerson\b/,
  "decision group: voice": /case \.voice:/,
  "decision line: sent": /\bSentLine\(/,
  // Kit folds `text` and `bubbles` into `bubbleWords`, and `translation` and `translations` into `bubbleTranslations`.
  "draft field: bubbles": /\bdraft\??\.bubbleWords\b/,
  "draft field: channel": /\bdraft\.channel\b/,
  "draft field: files": /\bdraft\.files\b/,
  "draft field: reaction": /\bdraft\.reaction\b/,
  "draft field: subject": /\bdraft\.subject\b/,
  "draft field: text": /\bdraft\??\.bubbleWords\b/,
  "draft field: to": /\bdraft\.to\b/,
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
  "main-session line: reaction": /\blifeReaction\b/,
  "main-session line: status": /\bstage: live\.stage\b/,
  "main-session line: step": /\bStepsLine\(\s*verb:/,
  "main-session line: thinking": /\bUICopy\.thinking\b/,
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
  "option flag: adds": /\$0\.adds\b|changed\?\.added|AnswerOutcome\.of\(/,
  "option flag: icon": /\$0\.icon\b|\.isPutOff\b/,
  "option flag: id": /\boption\.id\b/,
  "option flag: label": /\boption\.label\b/,
  // His look is drawn through Kit's `AnswerOutcome` ("Looking in your bank…") on the Ask screen.
  "option flag: looks": /\.looks\b|AnswerOutcome\.of\(/,
  "option flag: runs": /\$0\.runs\b|changed\?\.ran|AnswerOutcome\.of\(/,
  // His three marks, drawn by the rating row; the mapping from its marks is `RatingMark.of`.
  "rating mark: bad": /\bRatingMark\.of\b/,
  "rating mark: good": /\bRatingMark\.of\b/,
  "rating mark: okay": /\bRatingMark\.of\b/,
};

const ROOT = join(import.meta.dir, "../..");
const filesUnder = (root: string, ext: string) =>
  (readdirSync(root, { recursive: true }) as string[])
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

/** Each list's group in the designs app's In code section, in the section's order. */
export const GROUP_OF: Record<string, string> = {
  "answer block": "Answers",
  "capture condition": "Connection",
  "card change": "Asks & cards",
  "decision group": "Asks & cards",
  "decision line": "The thread",
  "draft field": "Asks & cards",
  "item state": "Items",
  "main-session act": "The thread",
  "main-session line": "The thread",
  "need kind": "Asks & cards",
  "option flag": "Asks & cards",
  "phone change": "Settings",
  "push kind": "Notifications",
  "rating mark": "Asks & cards",
  "setting change": "Settings",
};

const kindOf = (o: z.ZodObject) => (o.shape.kind as z.ZodLiteral).value;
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
      (k: string) => parent.shape[k] as z.ZodType | undefined,
    ])
  ),
  "answer block": (k) => BLOCKS[k as keyof typeof BLOCKS]?.body,
  "decision line": (k) =>
    SubmittedRequestEvent.options.find((o) => kindOf(o) === k),
  "need kind": (k) => RequestNeed.options.find((o) => kindOf(o) === k),
  "push kind": (k) => Push.options.find((o) => kindOf(o) === k),
  "setting change": (k) => settingDefinitionOf(k)?.value,
};
/** The field of a fixture's object that names its kind, by list (else `kind`). */
const KEY_OF: Record<string, string> = {
  "card change": "changed",
  "decision group": "group",
  "item state": "state",
  "rating mark": "mark",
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
    const fit = (o: Json) => (k in o ? (fitOf(parent, o) as Json) : undefined);
    return objects.map(fit).find(Boolean)?.[k];
  }
  if (SWIFT_ONLY.has(list)) {
    return;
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
