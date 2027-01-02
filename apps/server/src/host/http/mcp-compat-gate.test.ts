import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { rowsOf } from "../../core/jsonl";
import { LIFE_CODE_DIR } from "../../core/paths";
import { readSettings, SETTINGS, writeSettings } from "../../core/settings";
import { OwnerChange } from "../../records/owner-change";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import {
  extractLifeApiCallArgs,
  findUnsupportedArgs,
  readSwiftSources,
} from "../../test-data/connector/swift-mcp-source";
import { OWNER_CHANGES } from "../health/owner-changes";

// Bidirectional cross-version iPhone <-> Host MCP compatibility gate:
//   Direction A (Shipped older iPhone -> Current Host): replays actual shipped TestFlight 0.14.0
//     payloads (including `read_registered_agents` `{ limit: 100 }`) against the current MCP server.
//   Direction B (Upcoming iPhone Kit source -> Current Host AND truthful `v0.14.0` Released Host schema):
//     parses every `readPages("<tool>")` and `client.call("<tool>", ...)` — including both inline dictionary keys
//     and local `Encodable` payload struct fields — in `apps/ios/Kit/Sources/LifeTransport/LifeAPI.swift`,
//     validating every argument key against BOTH live `tools/list` AND the pinned `V0_14_0_HOST_CONTRACT`
//     (where `read_registered_agents` truthfully accepts only `["ifNot"]`, reproducing the pilot mismatch).

const ToolCallBody = z.object({
  error: z.object({ message: z.string().optional() }).optional(),
  result: z
    .object({
      content: z.array(z.object({ text: z.string().optional() })).optional(),
      isError: z.boolean().optional(),
    })
    .optional(),
});

const ToolsListBody = z.object({
  result: z
    .object({
      tools: z
        .array(
          z.object({
            inputSchema: z
              .object({
                properties: z.record(z.string(), z.unknown()).optional(),
              })
              .optional(),
            name: z.string(),
          })
        )
        .optional(),
    })
    .optional(),
});

interface ShippedPhoneCall {
  args: Record<string, unknown>;
  name: string;
  note: string;
}

const SHIPPED_IPHONE_CALLS: ShippedPhoneCall[] = [
  {
    args: { limit: 100 },
    name: "read_registered_agents",
    note: "TestFlight 0.14.0 Settings › Your agents paged call",
  },
  {
    args: {},
    name: "read_registered_agents",
    note: "Unpaged agent list call",
  },
  {
    args: { limit: 100 },
    name: "read_people_and_organizations",
    note: "Shipped iPhone People list paged call",
  },
  {
    args: {},
    name: "read_people_and_organizations",
    note: "Shipped iPhone People default call",
  },
  {
    args: { limit: 100 },
    name: "read_instructions",
    note: "Shipped iPhone Instructions paged call",
  },
  {
    args: {},
    name: "read_instructions",
    note: "Shipped iPhone Instructions default call",
  },
  {
    args: {},
    name: "read_settings",
    note: "Shipped iPhone Settings call",
  },
  {
    args: {},
    name: "read_life_status",
    note: "Shipped iPhone home/status probe",
  },
  {
    args: { query: "dinner" },
    name: "search",
    note: "Shipped iPhone search call",
  },
];

/**
 * Truthful argument-key contract snapshot of every tool in the actual `v0.14.0` release tag.
 * Notice `read_registered_agents` truthfully accepts ONLY `["ifNot"]` on `v0.14.0`
 * (its schema was `z.object({})` + `versioned: true`; `limit`/`cursor` paging was added in #4075).
 */
const V0_14_0_HOST_CONTRACT: Record<
  string,
  { args: readonly string[]; paged: boolean }
> = {
  act_in_chat: {
    args: ["act", "chat", "confirmed", "key", "message", "typing"],
    paged: false,
  },
  adapt_message_to_chat_language: {
    args: ["chat", "into", "text"],
    paged: false,
  },
  answer_request_for_owner: {
    args: [
      "cardVersion",
      "edit",
      "name",
      "note",
      "options",
      "person",
      "rate",
      "ref",
      "revise",
      "undo",
      "until",
    ],
    paged: false,
  },
  apply_owner_instruction: {
    args: [
      "about",
      "alert",
      "alsoReplaces",
      "effect",
      "home",
      "replaces",
      "restore",
      "said",
      "scope",
      "text",
      "times",
      "until",
      "via",
    ],
    paged: false,
  },
  ask_life: {
    args: [
      "catalog",
      "continues",
      "files",
      "matter",
      "phoneChanges",
      "react",
      "screen",
      "siri",
      "stop",
      "tap",
      "words",
      "wroteAt",
    ],
    paged: false,
  },
  change_design: { args: ["change", "said"], paged: false },
  change_directory_entry: {
    args: [
      "action",
      "aliases",
      "area",
      "called",
      "domains",
      "goal",
      "handles",
      "id",
      "kind",
      "languages",
      "name",
      "number",
      "order",
      "people",
      "pictureFrom",
      "projects",
      "relation",
      "repos",
      "said",
      "status",
      "text",
    ],
    paged: false,
  },
  change_local_chat_state: {
    args: [
      "archived",
      "chats",
      "filter",
      "hide",
      "markedUnread",
      "mutedUntil",
      "notify",
      "person",
      "pinned",
      "source",
      "unhide",
    ],
    paged: false,
  },
  change_registered_agent: {
    args: [
      "action",
      "agent",
      "folder",
      "model",
      "name",
      "options",
      "runtime",
      "said",
      "step",
    ],
    paged: false,
  },
  change_setting: { args: ["changes", "confirmed", "said"], paged: false },
  change_todo_item: {
    args: [
      "due",
      "kind",
      "list",
      "notes",
      "obs",
      "priority",
      "prompt",
      "recurrence",
      "said",
      "section",
      "subtasks",
      "target",
      "title",
      "urgent",
    ],
    paged: false,
  },
  correct_memory: {
    args: [
      "aliases",
      "correction",
      "id",
      "jobId",
      "kind",
      "label",
      "name",
      "newName",
      "personId",
      "title",
      "to",
      "turnIndex",
    ],
    paged: false,
  },
  delete_from_memory: {
    args: ["confirm", "cuts", "refs", "said"],
    paged: false,
  },
  fetch: { args: ["at", "fromTurn", "id", "limit", "until"], paged: false },
  mint_pairing_code: { args: [], paged: false },
  open_mac_setup_step: { args: ["said", "step"], paged: false },
  read_chat_history: {
    args: ["before", "chat", "from", "to", "who"],
    paged: false,
  },
  read_chat_list: {
    args: [
      "archived",
      "before",
      "filter",
      "ifNot",
      "limit",
      "merged",
      "sources",
    ],
    paged: false,
  },
  read_day: { args: ["cursor", "date", "sections", "view"], paged: false },
  read_design_catalog: { args: ["ifNot"], paged: false },
  read_events_since_cursor: {
    args: ["arguments", "cursor", "event", "limit"],
    paged: false,
  },
  read_instructions: {
    args: ["cursor", "history", "ifNot", "limit", "query"],
    paged: true,
  },
  read_integrations: { args: [], paged: false },
  read_life_calendar_appointment: {
    args: ["appointment", "pushId"],
    paged: false,
  },
  read_life_conversation: {
    args: ["before", "beforeId", "ifNot", "pushId"],
    paged: false,
  },
  read_life_status: { args: [], paged: false },
  read_matter: { args: ["id"], paged: false },
  read_matters: {
    args: [
      "area",
      "before",
      "ifNot",
      "noProject",
      "person",
      "project",
      "state",
    ],
    paged: true,
  },
  read_message_versions: { args: ["message"], paged: false },
  read_messaging_chat_page: {
    args: ["after", "around", "before", "chat", "limit", "person", "watch"],
    paged: false,
  },
  read_model_spending: { args: ["month"], paged: false },
  read_next_calendar_event: { args: [], paged: false },
  read_pending_owner_requests: {
    args: ["after", "ifNot", "limit", "pushId"],
    paged: true,
  },
  read_people_and_organization_pictures: { args: ["ids"], paged: false },
  read_people_and_organizations: {
    args: ["before", "cursor", "ifNot", "limit", "name", "query"],
    paged: true,
  },
  read_registered_agents: { args: ["ifNot"], paged: false },
  read_screen_words_today: { args: [], paged: false },
  read_settings: { args: ["ifNot", "key", "section"], paged: false },
  read_system_resource_samples: { args: [], paged: false },
  read_voice_note_transcript: { args: ["message"], paged: false },
  reconnect_messaging_network: {
    args: ["answers", "flow", "loginId", "network", "stepId", "type"],
    paged: false,
  },
  remove_or_restore_life_appointment: {
    args: ["action", "appointment"],
    paged: false,
  },
  revoke_paired_app: { args: ["client", "confirmed", "said"], paged: false },
  save_owner_words_to_memory: { args: ["asked", "said"], paged: false },
  search: { args: ["from", "query", "to"], paged: false },
  search_chat_messages: {
    args: ["before", "chat", "limit", "q", "sources"],
    paged: false,
  },
  search_phone: {
    args: ["limit", "query", "tier"],
    paged: false,
  },
  submit_request_for_owner: {
    args: [
      "acknowledgeRecentMail",
      "ask",
      "changed",
      "context",
      "deadline",
      "doneSeenBy",
      "draft",
      "edits",
      "gathered",
      "keep",
      "links",
      "merges",
      "multiSelect",
      "needs",
      "onSilence",
      "options",
      "plan",
      "push",
      "question",
      "recommended",
      "revises",
      "subject",
      "title",
      "typed",
      "why",
      "withdraw",
    ],
    paged: false,
  },
};

/**
 * Explicitly acknowledged `<tool>.<arg>` compatibility gaps between current iPhone `LifeAPI.swift` and `v0.14.0` hosts.
 * Any NEW argument added to any `LifeAPI.swift` call fails the gate unless accepted by `v0.14.0` or explicitly recorded here.
 */
/** iPhone LifeAPI tools v0.14.0 never had, each with why an older host is acceptable. */
const KNOWN_V0_14_0_TOOL_GAPS: Record<string, string> = {
  change_ai_account:
    "added with the AI usage page's saved reset (#4659); an older host answers an unknown tool and the phone says to update Life on the computer.",
  manage_connected_life:
    "added in #5774 (Connected Lives UI); an older host answers an unknown tool and the phone shows the failure.",
  sleep_host:
    "added in #4277 (Settings' Sleep now); an older host answers an unknown tool and the phone shows the failure.",
  read_connected_lives:
    "added in #5774 (Connected Lives UI); an older host answers an unknown tool and the phone shows the failure on Connected Lives.",
  read_next_calendar_event:
    "added with the Home Screen widget; an older host answers an unknown tool and the widget shows no event.",
  read_agent_work:
    "added with the agent work overview; an older host answers an unknown tool and the phone shows no pill.",
  read_chat_notification:
    "added in #6427 (rich incoming chat message notifications); an older host answers an unknown tool and the notification falls back to the basic alert.",
  read_hey_life_readiness:
    "added in #4349 (owner voice teaching); an older host answers an unknown tool and the phone hides the clip teaching flow.",
  read_hey_life_request_end:
    "added in #4664; an older host answers an unknown tool, the phone reads that as no answer, and quiet alone ends the ask.",
  estimate_history:
    "added for Settings history time/cost preview; an older host answers an unknown tool and History shows the no-estimate state.",
  remove_messaging_network:
    "added for removing a messaging network from Settings; an older host answers an unknown tool and the app shows the failure.",
};

const KNOWN_V0_14_0_ARG_GAPS: Record<string, string> = {
  "change_setting.initialReporting":
    "Only sent after the host advertises reportingUnanswered on a fresh owner app read.",
  "change_setting.acceptsRetention":
    "Only sent for a model the host marked as potentially keeping a copy. Older hosts do not advertise retention.",
  "answer_request_for_owner.approvedEdit":
    "Only sent on approval of an edit proposal, which older hosts cannot create.",
  "answer_request_for_owner.excludeVoices":
    "v0.14.0 did not accept excludeVoices; omitted when nil and only sent on mixed voice cards where the host emitted clip.voiceKey.",
  "answer_request_for_owner.ownerVerified":
    "v0.14.0 did not accept ownerVerified; sent only on verifiesOwner cards from host >= 0.14.x (omitted when nil).",
  "answer_request_for_owner.sendAtOnce":
    "added in #6862 (scheduled sends); sent only when the owner taps Send now on a scheduled card (omitted otherwise); older hosts never emit scheduled cards.",
  "answer_request_for_owner.stopRevise":
    "added in #4768; sent alone, only when he taps Stop on a draft being changed: an older host refuses it, the change goes on, and answers are unaffected.",
  "answer_request_for_owner.unschedule":
    "added in #6862 (scheduled sends); sent only when the owner cancels a scheduled card's send time (omitted otherwise); older hosts never emit scheduled cards.",
  "apply_owner_instruction.skillChange":
    "added in #5462 (learned skills); sent only when managing a learned skill returned by a newer host (omitted when nil); normal instruction changes are unaffected.",
  "ask_life.byTap":
    "added for explicit Hey Life preview Send taps; sent only with wakeStart and words from his phone to skip redundant intent screening (omitted otherwise); normal asks are unaffected.",
  "ask_life.cancelReason":
    "added with live spoken wake cancellation; sent only with stop and wakeStart when live previews detect a spoken cancel (omitted on manual cancel and normal asks).",
  "ask_life.closed":
    "v0.14.0 MainSessionAskFields was .strict() and rejected closed; sent only with wakeStart on a Hey Life request that ended because he turned to something else (omitted otherwise); normal asks are unaffected.",
  "ask_life.confirmVoice":
    'added in #6748; sent alone only from his paired phone on "That was me" for a refused wake (omitted otherwise); an older host refuses it and normal asks are unaffected.',
  "ask_life.fromNotification":
    "v0.14.0 MainSessionAskFields was .strict() and rejects fromNotification; sent only with a tap on a question's answer in a notification: an older host refuses that tap and the phone keeps it to send from the app; normal asks are unaffected.",
  "ask_life.handed":
    "v0.14.0 MainSessionAskFields was .strict() and rejects handed (#1415); sent only with stop: true when tapping Undo on an under-way handed work row (omitted otherwise); normal asks and main-session stops are unaffected.",
  "ask_life.input":
    "v0.14.0 MainSessionAskFields was .strict() and rejects input (#5337); sent on typed or dictated Ask Life composer messages (omitted when nil, tapped, or Hey Life wake).",
  "ask_life.isPartlyUnconfirmed":
    "v0.14.0 MainSessionAskFields was .strict() and rejects isPartlyUnconfirmed (#5496); sent only with wakeStart on Hey Life wake-verified requests when some kept words after his greeting were not in a confirmed owner turn (omitted otherwise); normal asks are unaffected.",
  "ask_life.opened":
    "v0.14.0 and v0.17.0 MainSessionAskFields was .strict() and rejects opened (#4751); sent alone, once when he opens the app on the thread: the phone ignores the refusal and never repeats it, so Life's first message doesn't appear there; normal asks are unaffected.",
  "ask_life.press":
    "v0.14.0 MainSessionAskFields was .strict() and rejects press (#6377); sent only on a pendant button press (omitted otherwise); an older host refuses the press while normal asks are unaffected.",
  "ask_life.reminder":
    "added with timed reminders; sent only for a ring's Done or Later, which only a host that rings them shows; normal asks are unaffected.",
  "ask_life.ringing":
    "added in #5138; sent alone, when the phone asks what to ring by itself or says what it holds: an older host refuses it, the phone sets no ring of its own and the computer's pushes still ring; normal asks are unaffected.",
  "ask_life.speechStart":
    "v0.14.0 MainSessionAskFields was .strict() and rejected speechStart; sent only with wakeStart on Hey Life tap/verified sends (omitted when nil); normal asks are unaffected.",
  "ask_life.wakeStart":
    "v0.14.0 MainSessionAskFields was .strict() and rejected wakeStart; sent only when tapping Send on a Hey Life live bubble (#4327/#4332, omitted when nil); an older host rejects that tap with invalid arguments while normal asks are unaffected.",
  "change_directory_entry.goalsShown":
    "added on iPhone in #5854 (matching #5097); sent only on goal edit/remove/reorder to prevent overwriting concurrent goal changes (omitted on other directory edits).",
  "change_local_chat_state.hiddenInLife":
    "added with V10 Hide in Life; sent only when tapping Hide in Life / Show again (omitted when nil); an older host refuses that tap while all other chat marks stay unaffected.",
  "change_local_chat_state.matter":
    "added with V10 Hide in Life; sent only when hiding or showing a Matter (omitted when nil); an older host refuses that tap while all other chat marks stay unaffected.",
  "read_agent_work.includeHidden":
    "added with V10 temporary Show hidden reveal; omitted unless temporary reveal is active.",
  "read_chat_list.includeHidden":
    "added with V10 temporary Show hidden reveal; omitted unless temporary reveal is active.",
  "read_life_conversation.includeHidden":
    "added with V10 temporary Show hidden reveal; omitted unless temporary reveal is active.",
  "read_messaging_chat_page.includeHidden":
    "added with V10 temporary Show hidden reveal; omitted unless temporary reveal is active.",
  "read_people_and_organizations.includeHidden":
    "added with V10 temporary Show hidden reveal; omitted unless temporary reveal is active.",
  "read_registered_agents.cursor":
    "v0.14.0 accepted only { ifNot }; cursor/limit paging added in #4075 (host >= 0.14.1).",
  "read_registered_agents.limit":
    "v0.14.0 accepted only { ifNot }; cursor/limit paging added in #4075 (host >= 0.14.1).",
};

/** What v0.17.0's app can't decode `read_settings` without (`SettingsView.swift`, `SettingsParts.swift`, `SettingEditor.swift` at that tag). */
const V0_17_0_EDITOR: z.ZodType = z.lazy(() =>
  z.union([
    z.object({ choices: z.array(z.string()), kind: z.literal("choice") }),
    z.object({
      fields: z.array(
        z.object({
          editor: V0_17_0_EDITOR,
          key: z.string(),
          label: z.string(),
          required: z.boolean(),
        })
      ),
      kind: z.literal("object"),
    }),
    z.object({
      items: V0_17_0_EDITOR,
      keys: z.array(z.string()).nullish(),
      kind: z.enum(["map", "list"]),
    }),
    z.object({ kind: z.literal("union"), variants: z.array(V0_17_0_EDITOR) }),
    z.object({ kind: z.enum(["text", "number", "boolean"]) }),
  ])
);
const bounds = { max: z.number().nullish(), min: z.number().nullish() };
const V0_17_0_PLAIN_KINDS = [
  "pills",
  "switch",
  "text",
  "date",
  "list",
  "page",
] as const;
const V0_17_0_KINDS = new Set<string>([
  ...V0_17_0_PLAIN_KINDS,
  "multi",
  "stepper",
  "number",
]);
const V0_17_0_SETTINGS = z.object({
  aiOverview: z.object({
    agents: z.object({ configured: z.string(), effective: z.string() }),
    askLife: z.object({
      configured: z.string(),
      effective: z.string(),
      source: z.string(),
    }),
    at: z.string(),
    memory: z.object({ provider: z.string() }),
  }),
  hostPower: z.object({ isHeld: z.boolean(), state: z.string() }).nullish(),
  hostScreen: z
    .object({
      givesStills: z.boolean(),
      isLocked: z.boolean().nullable(),
    })
    .nullish(),
  hostUnlock: z
    .object({
      isLocked: z.boolean().nullable(),
    })
    .nullish(),
  macSteps: z.array(
    z.object({
      canOpen: z.boolean(),
      id: z.string(),
      label: z.string(),
      section: z.string(),
    })
  ),
  macStepWords: z.object({
    button: z.string(),
    buttonCaption: z.string(),
    statuses: z.record(z.string(), z.string()),
  }),
  pairedApps: z.array(
    z.object({ client: z.string(), isPhone: z.boolean(), name: z.string() })
  ),
  profile: z
    .object({
      goals: z.array(
        z.object({
          number: z.int(),
          projects: z.array(z.string()),
          text: z.string(),
        })
      ),
      languages: z.array(z.string()),
    })
    .nullish(),
  sections: z.array(z.object({ id: z.string(), title: z.string() })),
  settings: z.array(
    z.object({
      choices: z
        .array(z.object({ label: z.string(), value: z.unknown() }))
        .nullish(),
      // The kinds it draws, each as it must be; it reads any other as `unknown`.
      control: z.union([
        z.object({
          kind: z.string().refine((kind) => !V0_17_0_KINDS.has(kind)),
        }),
        z.object({ kind: z.literal("multi"), options: z.array(z.string()) }),
        z.object({ kind: z.literal("stepper"), ...bounds }),
        z.object({ kind: z.literal("number"), ...bounds }),
        z.object({
          editor: V0_17_0_EDITOR.optional(),
          kind: z.enum(V0_17_0_PLAIN_KINDS),
        }),
      ]),
      info: z
        .object({
          default: z.string(),
          effect: z.string(),
          title: z.string(),
          what: z.string(),
        })
        .nullish(),
      isChanged: z.boolean(),
      key: z.string(),
      label: z.string(),
      section: z.string(),
      unit: z.object({ isBefore: z.boolean(), word: z.string() }).nullish(),
      value: z.unknown(),
    })
  ),
});

const callAsHisPhone = async (name: string, args: object) => {
  const phone = await token({
    agent: undefined,
    client_id: "phone",
    phone: true,
  });
  const reply = await rpc(phone, "tools/call", { arguments: args, name });
  const { result } = ToolCallBody.parse(reply.json);
  return {
    isError: result?.isError === true,
    text: result?.content?.[0]?.text ?? "",
  };
};

const loadLifeApiSources = () => {
  const swiftSources = readSwiftSources([
    join(LIFE_CODE_DIR, "apps/ios/Kit/Sources"),
    join(LIFE_CODE_DIR, "apps/ios/LifeWire/Sources"),
  ]);
  const lifeApiPath = join(
    LIFE_CODE_DIR,
    "apps/ios/Kit/Sources/LifeTransport/LifeAPI.swift"
  );
  const lifeApi =
    swiftSources.get(lifeApiPath) ?? readFileSync(lifeApiPath, "utf8");
  return { lifeApi, swiftSources };
};

describe("bidirectional cross-version iPhone <-> host MCP compatibility gate", () => {
  test("Direction A: every shipped iPhone client tool payload succeeds without Unknown argument errors", async () => {
    const auth = await token();
    for (const call of SHIPPED_IPHONE_CALLS) {
      const reply = await rpc(auth, "tools/call", {
        arguments: call.args,
        name: call.name,
      });
      expect(reply.res.status, `${call.name} (${call.note}) HTTP status`).toBe(
        200
      );
      const body = ToolCallBody.parse(reply.json);
      expect(
        body.error,
        `${call.name} (${call.note}) JSON-RPC error`
      ).toBeUndefined();
      const text = (body.result?.content ?? [])
        .map((c) => c.text ?? "")
        .join("\n");
      expect(
        text.trim().length,
        `${call.name} (${call.note}) returned non-empty payload`
      ).toBeGreaterThan(0);
      expect(
        text,
        `${call.name} (${call.note}) must not reject shipped client arguments`
      ).not.toContain("Invalid arguments");
      expect(
        text,
        `${call.name} (${call.note}) must not reject unknown argument`
      ).not.toContain("Unknown argument");
      expect(
        body.result?.isError,
        `${call.name} (${call.note}) isError`
      ).not.toBe(true);
    }
  });

  test("Direction A: v0.17.0's app decodes today's settings, and shows a level it never knew by its label", async () => {
    const before = readSettings();
    try {
      writeSettings(SETTINGS, {
        ...before,
        preferences: { minInterruptImpact: "asked" },
      });
      const read = V0_17_0_SETTINGS.parse(
        JSON.parse((await callAsHisPhone("read_settings", {})).text)
      );
      const level = read.settings.find(
        (s) => s.key === "preferences.minInterruptImpact"
      );
      expect(level?.value).toBe("asked");
      expect(level?.choices?.find((c) => c.value === "asked")?.label).toBe(
        "Only what I ask"
      );
    } finally {
      writeSettings(SETTINGS, before);
    }
  });

  test("Direction A: a choice an old app still shows and Life dropped is refused in words, and nothing is written", async () => {
    const before = readFileSync(SETTINGS, "utf-8");
    const changes = rowsOf(OWNER_CHANGES, OwnerChange).length;
    const retired = [
      "askWithinDays",
      "autoAddDaily",
      "cardMaxHoldHours",
      "eventWakeGapMinutes",
      "notNowHoldHours",
      "ownPromiseWaitHours",
      "urgentWithinHours",
      "wakeSettleSeconds",
    ].map((name) => ({ key: `preferences.${name}`, value: 5 }));
    const everything = {
      key: "preferences.minInterruptImpact",
      value: "low",
    };
    for (const change of [everything, ...retired]) {
      const answer = await callAsHisPhone("change_setting", {
        changes: [
          { key: "preferences.calendarReminderMinutes", value: 5 },
          change,
        ],
      });
      expect(answer.isError, change.key).toBe(true);
      expect(answer.text).toContain(
        change === everything ? '"asked"|"high"|"medium"' : "no setting"
      );
      expect(answer.text).toContain(`Not done: `);
      expect(answer.text).toContain(change.key);
    }
    expect(readFileSync(SETTINGS, "utf-8")).toBe(before);
    expect(rowsOf(OWNER_CHANGES, OwnerChange)).toHaveLength(changes);
  });

  test("Direction B & C: every iPhone LifeAPI.swift tool and argument key matches current host schema and truthful v0.14.0 contract", async () => {
    const { lifeApi, swiftSources } = loadLifeApiSources();
    const directCalls = [
      ...new Set(
        [...lifeApi.matchAll(/client\.call\(\s*"(?<tool>[a-z_]+)"/gu)].map(
          (m) => m.groups?.tool ?? ""
        )
      ),
    ].filter((name) => name !== "");
    const callPayloads = extractLifeApiCallArgs(lifeApi, swiftSources);

    expect(directCalls.length).toBeGreaterThanOrEqual(25);
    expect(callPayloads.length).toBeGreaterThanOrEqual(30);

    // Every single `client.call` site in LifeAPI.swift must be extracted with zero unresolved sites.
    const uncovered = callPayloads.flatMap((p) => p.uncovered);
    expect(
      uncovered,
      "every LifeAPI.swift client.call site must resolve its payload keys"
    ).toStrictEqual([]);
    const extractedTools = new Set(callPayloads.map((p) => p.tool));
    for (const toolName of directCalls) {
      expect(
        extractedTools.has(toolName),
        `client.call("${toolName}") must be covered by payload extractor`
      ).toBe(true);
    }

    const auth = await token({
      agent: undefined,
      client_id: "phone",
      phone: true,
    });
    const reply = await rpc(auth, "tools/list", {});
    expect(reply.res.status).toBe(200);
    const body = ToolsListBody.parse(reply.json);
    const byName = new Map((body.result?.tools ?? []).map((t) => [t.name, t]));

    // Every tool referenced in LifeAPI.swift must exist on BOTH current host and v0.14.0 contract.
    for (const toolName of directCalls) {
      expect(
        byName.has(toolName),
        `iPhone LifeAPI tool ${toolName} must be registered on current host`
      ).toBe(true);
      expect(
        Object.hasOwn(V0_14_0_HOST_CONTRACT, toolName) ||
          Object.hasOwn(KNOWN_V0_14_0_TOOL_GAPS, toolName),
        `iPhone LifeAPI tool ${toolName} must be accounted for in V0_14_0_HOST_CONTRACT`
      ).toBe(true);
    }

    // Every extracted argument key sent by LifeAPI.swift (inline dict, Encodable struct across Kit/LifeWire, switch dict, or readPages)
    // must be accepted by (1) live current host `tools/list`, AND (2) pinned `V0_14_0_HOST_CONTRACT` (or KNOWN_V0_14_0_ARG_GAPS).
    for (const payload of callPayloads) {
      const liveProps = Object.keys(
        byName.get(payload.tool)?.inputSchema?.properties ?? {}
      );
      expect(
        findUnsupportedArgs(payload.tool, payload.argKeys, liveProps, {}),
        `${payload.tool} (${payload.source}) sent args rejected by current host`
      ).toStrictEqual([]);

      // A tool v0.14.0 never had has no v0.14.0 args to match; its gap is recorded whole.
      if (Object.hasOwn(KNOWN_V0_14_0_TOOL_GAPS, payload.tool)) {
        continue;
      }
      const v0140Args = V0_14_0_HOST_CONTRACT[payload.tool]?.args ?? [];
      expect(
        findUnsupportedArgs(
          payload.tool,
          payload.argKeys,
          v0140Args,
          KNOWN_V0_14_0_ARG_GAPS
        ),
        `${payload.tool} (${payload.source}) sent args unsupported by v0.14.0 and missing from KNOWN_V0_14_0_ARG_GAPS`
      ).toStrictEqual([]);
    }
  });

  test("Direction B & C mutation self-tests: LifeAPI and Encodable struct regressions are caught", () => {
    const { lifeApi, swiftSources } = loadLifeApiSources();

    // 1. Mutating LifeAPI.swift `read_settings` call to pass `limit: 100` on `ReadPageRequest` is caught immediately!
    const mutatedLifeApi = lifeApi.replace(
      'client.call("read_settings", ReadPageRequest(ifNot: ifNot))',
      'client.call("read_settings", ReadPageRequest(ifNot: ifNot, limit: 100))'
    );
    expect(mutatedLifeApi).not.toBe(lifeApi);
    const mutatedSettingsPayload = extractLifeApiCallArgs(
      mutatedLifeApi,
      swiftSources
    ).find((p) => p.tool === "read_settings");
    expect(mutatedSettingsPayload?.argKeys).toContain("limit");
    expect(
      findUnsupportedArgs(
        "read_settings",
        mutatedSettingsPayload?.argKeys ?? [],
        V0_14_0_HOST_CONTRACT.read_settings?.args ?? [],
        KNOWN_V0_14_0_ARG_GAPS
      )
    ).toStrictEqual(["limit"]);

    // 2. Mutating MainSessionRequest in MainSessionWire.swift to add an unsupported field is caught on `ask_life`!
    const mainWirePath = join(
      LIFE_CODE_DIR,
      "apps/ios/LifeWire/Sources/LifeWire/Thread/MainSessionWire.swift"
    );
    const mutatedMainWire = new Map([
      ...swiftSources,
      [
        mainWirePath,
        (swiftSources.get(mainWirePath) ?? "").replace(
          "public struct MainSessionRequest: Encodable, Sendable, Equatable {",
          "public struct MainSessionRequest: Encodable, Sendable, Equatable {\n    public var unsupportedFutureFlag: Bool?"
        ),
      ],
    ]);
    const mutatedAskPayload = extractLifeApiCallArgs(
      lifeApi,
      mutatedMainWire
    ).find((p) => p.tool === "ask_life");
    expect(mutatedAskPayload?.argKeys).toContain("unsupportedFutureFlag");
    expect(
      findUnsupportedArgs(
        "ask_life",
        mutatedAskPayload?.argKeys ?? [],
        V0_14_0_HOST_CONTRACT.ask_life?.args ?? [],
        KNOWN_V0_14_0_ARG_GAPS
      )
    ).toStrictEqual(["unsupportedFutureFlag"]);
  });

  test("Direction B & C mutation self-tests: ReadPages defaults and v0.14.0 contract gaps are caught", () => {
    const { lifeApi, swiftSources } = loadLifeApiSources();

    // 3. Mutating ReadPages.swift `history: Bool? = nil` -> `history: Bool? = false` is caught on `read_people_and_organizations`!
    const readPagesPath = join(
      LIFE_CODE_DIR,
      "apps/ios/Kit/Sources/LifeTransport/ReadPages.swift"
    );
    const mutatedReadPages = new Map(swiftSources);
    const originalReadPages = swiftSources.get(readPagesPath) ?? "";
    const brokenReadPages = originalReadPages.replace(
      "history: Bool? = nil",
      "history: Bool? = false"
    );
    expect(brokenReadPages).not.toBe(originalReadPages);
    mutatedReadPages.set(readPagesPath, brokenReadPages);
    const mutatedPeoplePayload = extractLifeApiCallArgs(
      lifeApi,
      mutatedReadPages
    ).find((p) => p.tool === "read_people_and_organizations");
    expect(mutatedPeoplePayload?.argKeys).toContain("history");
    expect(
      findUnsupportedArgs(
        "read_people_and_organizations",
        mutatedPeoplePayload?.argKeys ?? [],
        V0_14_0_HOST_CONTRACT.read_people_and_organizations?.args ?? [],
        KNOWN_V0_14_0_ARG_GAPS
      )
    ).toStrictEqual(["history"]);

    // 4. Truthful v0.14.0 contract rejects `{ limit, cursor }` on `read_registered_agents` when not in gaps.
    expect(V0_14_0_HOST_CONTRACT.read_registered_agents?.paged).toBe(false);
    expect(
      findUnsupportedArgs(
        "read_registered_agents",
        ["limit", "cursor", "ifNot"],
        V0_14_0_HOST_CONTRACT.read_registered_agents?.args ?? [],
        {}
      )
    ).toStrictEqual(["limit", "cursor"]);

    // 5. Mutated dict extraction unions initial literal keys + assignments, ignores `==`, and stays unresolved on unknown initializers.
    const withInitKey = lifeApi.replace(
      "var arguments: [String: String] = [:]",
      'var arguments: [String: String] = ["unsupportedInitial": "x"]\n        _ = arguments["notAssigned"] == "y"'
    );
    expect(withInitKey).not.toBe(lifeApi);
    const mutatedChatPayload = extractLifeApiCallArgs(
      withInitKey,
      swiftSources
    ).find((p) => p.tool === "read_chat_notification");
    expect(mutatedChatPayload?.argKeys.toSorted()).toStrictEqual([
      "chat",
      "pushId",
      "unsupportedInitial",
    ]);

    const withUnknownInit = lifeApi.replace(
      "var arguments: [String: String] = [:]",
      "var arguments = baseArguments"
    );
    const unresolvedChatPayload = extractLifeApiCallArgs(
      withUnknownInit,
      swiftSources
    ).find((p) => p.tool === "read_chat_notification");
    expect(unresolvedChatPayload?.uncovered).toStrictEqual([
      'unresolved client.call("read_chat_notification", arguments)',
    ]);
  });
});
