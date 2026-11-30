import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CheckGroup } from "@life/server/src/core/names";
import { Push } from "@life/server/src/core/push";
import { SettingChange } from "@life/server/src/core/settings";
import { ITEM_STATES } from "@life/server/src/host/life-thread";
import { NetworkSignIn } from "@life/server/src/host/network-sign-in";
import { CHANGES, Option } from "@life/server/src/memory/card-request";
import {
  LINE_KINDS,
  Line,
  MARKS,
} from "@life/server/src/memory/decision-lines";
import { MessageDraft } from "@life/server/src/memory/draft";
import {
  NEED_KINDS,
  Need,
  needDescriptionOf,
} from "@life/server/src/memory/needs";
import { BLOCKS, blockGuideOf } from "@life/server/src/records/answer-blocks";
import {
  MAIN_SESSION_ACT_KINDS,
  MAIN_SESSION_LINE_KINDS,
  MainSessionAskFields,
  PHONE_CHANGE_KEYS,
} from "@life/server/src/records/main-session-wire";
import { z } from "zod";
import type { ShownKindEntry, ShownKinds } from "../apps/design/src/catalog";
import askCoverage from "../apps/lifelog/fixtures/ask-coverage.json";
import shownKindsFile from "../docs/design/shown-kinds.json";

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

// A kind's real rendering call (or act handler), in the file where it is used, never the Debug catalog.
const evidence = (
  file: string,
  view?: string,
  match = new RegExp(`\\b${view}\\(`)
) => ({ file, match, view });
const blockView = (view: string) => evidence("Thread/BlockViews.swift", view);
const itemView = (match: RegExp) =>
  evidence("Items/ItemRow.swift", "ItemRow", match);
const askBody = (view: string, match?: RegExp) =>
  evidence("Items/AskLook.swift", view, match);
const threadView = (view: string, match?: RegExp) =>
  evidence("Thread/ThreadView.swift", view, match);
const settingsView = (view: string) =>
  evidence("Settings/LiveSettingsBlock.swift", view);
const signIn = (match: RegExp) =>
  evidence("Life/NetworkSignInCard.swift", "NetworkSignInSteps", match);
const ratingView = evidence(
  "DesignSystem/ThreadComponents.swift",
  "RatingRow",
  /\bRatingMark\.of\b/
);
const applySettings = evidence(
  "LifelogApp.swift",
  undefined,
  /\bPhoneSettings\.apply\(/
);
const draftField = (field: string) =>
  evidence(
    "DesignSystem/DraftBlock.swift",
    "DraftBlock",
    new RegExp(`\\bdraft\\.${field}\\b`)
  );
const drawnAs: Record<string, ReturnType<typeof evidence>> = {
  "answer block: document": blockView("DocumentBlock"),
  "answer block: items": blockView("ItemsBlock"),
  "answer block: phrase": blockView("PhraseBlock"),
  "answer block: place": blockView("PlaceBlock"),
  "answer block: question": blockView("QuestionBlock"),
  "answer block: settings": blockView("LiveSettingsBlock"),
  "answer block: table": blockView("TableBlock"),
  "answer block: which_person": blockView("WhichPersonBlock"),
  "card change: edit:tap": itemView(/\btap: true\b/),
  "card change: edit:words": evidence("Items/ItemRow.swift", "EarlierDraftRow"),
  "card change: message": evidence("Items/ItemRow.swift", "DraftBlock"),
  "check group: at organization": askBody("ItemRow", /\.atOrganization\b/),
  "check group: contacts card": askBody("ItemRow", /case \.contactsCard\b/),
  "check group: decision": evidence("Items/ItemRow.swift", "AskCard"),
  "check group: ending": askBody("AskBody", /case \.ending:/),
  "check group: name": itemView(/\.personOrName\b/),
  "check group: new matter": askBody("AskBody", /case \.newMatter:/),
  "check group: same person": askBody("ItemRow", /\.samePerson\b/),
  "check group: voice": askBody("AskBody", /case \.voice:/),
  "decision line: sent": evidence("Items/ItemRow.swift", "SentLine"),
  "draft field: channel": draftField("channel"),
  "draft field: file": draftField("file"),
  "draft field: reaction": draftField("reaction"),
  "draft field: subject": draftField("subject"),
  "draft field: text": draftField("text"),
  "draft field: to": draftField("to"),
  "item state: later": itemView(/case \.later\b/),
  "item state: needs_you": itemView(/case \.needsYou\b/),
  "item state: outdated": itemView(/case \.outdated\b/),
  "item state: settled": itemView(/case \.settled\b/),
  "item state: under_way": itemView(/case \.underWay\b/),
  "item state: waiting_on_someone": itemView(/case \.waitingOnSomeone\b/),
  "main-session act: aura": applySettings,
  "main-session act: setting": applySettings,
  "main-session line: block": threadView("AnswerView"),
  "main-session line: reaction": threadView(
    "ThreadTurnQuestion",
    /\blifeReaction\b/
  ),
  "main-session line: step": threadView("StepsLine", /\bStepsLine\(\s*verb:/),
  "main-session line: thinking": threadView("StepsLine", /\bStepsLine\(\)/),
  "main-session line: words": threadView("AnswerView"),
  "need kind: account": askBody("NeedRows"),
  "need kind: amount": askBody("AmountBox"),
  "need kind: apify": askBody("SpendLine"),
  "need kind: app": askBody("NeedRows"),
  "need kind: event": askBody("EventBox"),
  "need kind: link": askBody("LinkCard"),
  "need kind: place": askBody("NeedRows"),
  "need kind: qr": askBody("PayCodeBox"),
  "need kind: text": askBody("NeedRows"),
  "network sign-in step: cookies": signIn(/\bstep\.cookies\b/),
  "network sign-in step: display_and_wait": signIn(
    /case \.waiting\(let step\):/
  ),
  "network sign-in step: user_input": signIn(/case \.step\(let step\):/),
  "option flag: adds": itemView(/changed\?\.added/),
  "option flag: icon": itemView(/\$0\.icon\b/),
  "option flag: id": itemView(/\boption\.id\b/),
  "option flag: label": askBody("ItemRow", /\boption\.label\b/),
  "option flag: looks": itemView(/\.looks == true/),
  "option flag: runs": itemView(/changed\?\.ran/),
  "phone turn: backup": settingsView("BackupView"),
  "phone turn: connection": settingsView("ConnectionPage"),
  "phone turn: diagnostics": settingsView("DiagnosticsView"),
  "phone turn: pair": settingsView("PairingCard"),
  "phone turn: settings": blockView("LiveSettingsBlock"),
  // His three marks, drawn by the rating row; the mapping from its marks is `RatingMark.of`.
  "rating mark: bad": ratingView,
  "rating mark: good": ratingView,
  "rating mark: okay": ratingView,
};

const LIFELOG = join(import.meta.dir, "../apps/lifelog");
const filesUnder = (root: string, ext: string) =>
  (readdirSync(root, { recursive: true }) as string[])
    .filter((f) => f.endsWith(ext))
    .map((f) => join(root, f));

/** The app's views by file; the Debug catalog's labels never count. */
export const readAppViews = () => {
  const root = join(IOS, "Lifelog");
  return Object.fromEntries(
    filesUnder(root, ".swift")
      .filter((f) => !f.endsWith("Catalog.swift"))
      .map((f) => [f.slice(root.length + 1), readFileSync(f, "utf8")])
  );
};

/** The lists read from Swift, whose kinds share a renderer. */
const SWIFT_ONLY: Record<string, ReturnType<typeof evidence>> = {
  "capture condition": evidence(
    "Pendant/PendantView.swift",
    "PendantScreen",
    /\bcondition\.means\b/
  ),
  "edge state": evidence(
    "Edge/EdgeView.swift",
    "EdgeView",
    /\bstruct EdgeView: View\b/
  ),
};

// The phone dispatches these kinds, but the view cannot render the wire example (see ask-coverage.json).
const partialViews: Record<string, ReturnType<typeof evidence>> = {
  "answer block: pictures": blockView("PicturesBlock"),
};

/** The same Swift evidence for the coverage gate and the catalog. */
export const swiftEvidenceOf = (
  kind: string,
  views: Record<string, string>
) => {
  const [list = ""] = kind.split(KIND_NAME);
  const supported = drawnAs[kind] ?? SWIFT_ONLY[list];
  const found = supported ?? partialViews[kind];
  const matched = found?.match.test(views[found.file] ?? "");
  return {
    drawn: Boolean(supported && matched),
    swiftView: matched ? found?.view : undefined,
  };
};

/** Each list's group in the designs app's In code section, in the section's order. */
export const GROUP_OF: Record<string, string> = {
  "answer block": "Answers",
  "capture condition": "Connection",
  "card change": "Asks & cards",
  "check group": "Asks & cards",
  "decision line": "The thread",
  "draft field": "Asks & cards",
  "edge state": "The edge",
  "item state": "Items",
  "main-session act": "The thread",
  "main-session line": "The thread",
  "need kind": "Asks & cards",
  "network sign-in step": "Connection",
  "option flag": "Asks & cards",
  "phone change": "Settings",
  "phone turn": "The thread",
  "push kind": "Notifications",
  "rating mark": "Asks & cards",
  "setting change": "Settings",
};

const kindOf = (o: z.ZodObject) => (o.shape.kind as z.ZodLiteral).value;
/** The kinds whose value is a field of a parent object: their example is that field of a fixture the parent parses. */
const PARENT: Record<string, z.ZodObject> = {
  "draft field": MessageDraft,
  "option flag": Option,
  "setting change": SettingChange,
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
  "decision line": (k) => Line.options.find((o) => kindOf(o) === k),
  "need kind": (k) => Need.options.find((o) => kindOf(o) === k),
  "network sign-in step": () => NetworkSignIn,
  "phone change": () =>
    MainSessionAskFields.shape.phoneChanges.unwrap().element,
  "push kind": (k) => Push.options.find((o) => kindOf(o) === k),
};
/** The field of a fixture's object that names its kind, by list (else `kind`). */
const KEY_OF: Record<string, string> = {
  "card change": "changed",
  "check group": "group",
  "item state": "state",
  "network sign-in step": "type",
  "phone change": "key",
  "rating mark": "mark",
};

/** A shown kind's name split into its list and its kind (`shownKindOf`, backwards). */
const KIND_NAME = /: (.*)/;
const schemaOf = (kind: string) => {
  const [list = "", k = ""] = kind.split(KIND_NAME);
  return SCHEMA_OF[list]?.(k);
};

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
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
  if (list === "edge state") {
    return { state: k };
  }
  if (list === "phone turn" || Object.hasOwn(SWIFT_ONLY, list)) {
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

// The capture conditions and needs already have owner-facing words.
const captureDescriptions = Object.fromEntries(
  [
    ...(
      swift("Lifelog/Pendant/CaptureCondition+Copy.swift").split(
        "var todo:"
      )[0] ?? ""
    ).matchAll(/case \.([A-Za-z]+):\s*"([^"\n]+)"/g),
  ]
    .filter(([, , copy]) => !copy?.includes("\\("))
    .map(([, k, copy]) => [k, copy])
);
const descriptionOf = (list: string, k: string) => {
  const name = k
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_:]/g, " ")
    .toLowerCase();
  switch (list) {
    case "capture condition":
      return captureDescriptions[k] ?? `A Pendant capture condition: ${name}.`;
    case "card change":
      return `What changed when a card was asked again: ${name}.`;
    case "check group":
      return `The kind of question on a card: ${name}.`;
    case "decision line":
      return `A recorded event in a card's history: ${name}.`;
    case "draft field":
      return `The draft's ${name} field.`;
    case "edge state":
      return `The phone's halo in its ${name} state.`;
    case "item state":
      return `An item in the ${name} state.`;
    case "main-session act":
      return `An act recorded during an answer: ${name}.`;
    case "main-session line":
      return `A streamed line during an answer: ${name}.`;
    case "need kind":
      return (
        needDescriptionOf(k) ?? `Something needed to do a card's step: ${name}.`
      );
    case "network sign-in step":
      return `A step in a network sign-in: ${name}.`;
    case "option flag":
      return `An option's ${name} field.`;
    case "phone change":
      return `Reports a change in ${name} on the phone with its next ask.`;
    case "phone turn":
      return `Opens ${name} in the phone's own thread.`;
    case "push kind":
      return `A notification or background signal: ${name}.`;
    case "rating mark":
      return `The owner's ${name} rating for Life's work.`;
    case "setting change":
      return `A change to Life's ${name} setting.`;
    default:
      return `No description yet for ${shownKindOf(list, k)}.`;
  }
};

/** One shown kind as the designs app shows it (the `virtual:shown-kinds` module). */
export interface ShownKindPage {
  block?: { brief: string; fence: string };
  description: string;
  drawn: boolean;
  entry: ShownKindEntry;
  example: unknown;
  group: string;
  kind: string;
  missingViewReason?: string;
  /** Its value's JSON schema, from its zod schema; none when the server has none. */
  schema: unknown;
  swiftView?: string;
}

/** Every shown kind with its group, schema, example, whether the app draws it and its entry: read at the designs app's start. */
export const readShownKindPages = (): ShownKindPage[] => {
  const objects = filesUnder(
    join(LIFELOG, "fixtures/wire/life"),
    ".json"
  ).flatMap((f) => objectsIn(JSON.parse(readFileSync(f, "utf8"))));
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
        const block =
          list === "answer block"
            ? BLOCKS[k as keyof typeof BLOCKS]
            : undefined;
        return {
          ...swiftEvidenceOf(kind, views),
          block: block
            ? {
                brief: blockGuideOf(k, block),
                fence: `\`\`\`life:${k}\n${JSON.stringify(block.example, null, 2)}\n\`\`\``,
              }
            : undefined,
          description:
            block?.description ?? schema?.description ?? descriptionOf(list, k),
          entry: entries[kind] ?? {},
          example: exampleOf(list, k, objects),
          group: GROUP_OF[list] ?? list,
          kind,
          missingViewReason: askCoverage.notYetDrawn.find(
            (e) => e.kind === kind && e.lacks.includes("view")
          )?.reason,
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
