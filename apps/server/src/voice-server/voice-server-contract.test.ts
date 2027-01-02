import { expect, test } from "bun:test";
import { join } from "node:path";

import { ActivityAround, EntryPhase, Push } from "@life/push-relay/push";
import { z } from "zod";

import { RecordingChoice } from "../core/settings";
import { AppleHealthPage } from "../sources/health/apple-health-sync";
import { RecordingChoiceNow } from "./recording-choice";
import type { confirmOwnerVoice } from "./teach-owner-voice";
import {
  OwnerVoice,
  OwnerVoiceClip,
  OwnerVoiceConfirmed,
  OwnerVoiceTurns,
} from "./teach-owner-voice";
import { VoiceNoteWords } from "./voice-notes";
import type {
  ClearPushTokensInput,
  LiveActivityPayload,
  LiveActivityTokenInput,
} from "./voice-server-call";
import {
  ClearedAnswer,
  PushAnswer,
  StoredAnswer,
  VOICE_SERVER_READS,
  VOICE_SERVER_WRITES,
} from "./voice-server-call";
import type { SpeakerTarget } from "./voice-server-corrections";
import { Fix } from "./voice-server-corrections";
import { Page } from "./voice-server-feed";
import { Stays } from "./voice-server-places";
import { Recorded } from "./voice-server-recorded";
import { Hits } from "./voice-server-search";
import type { answerNamingQueue } from "./voice-server-speakers";
import {
  Clip,
  ConversationAnswer,
  NamingQueueItem,
  Voices,
} from "./voice-server-speakers";
import { VoiceSpending } from "./voice-server-spending";
import {
  VoiceServerStatus,
  VoiceSwitches,
  VoiceVocabulary,
} from "./voice-server-status";
import { Transcript } from "./voice-server-transcript";

// The voice server's published contract, in this repo, kept current by the gate's openapi step.
const CONTRACT = join(import.meta.dir, "../../../voice-server/openapi.json");

interface Json {
  $ref?: string;
  allOf?: Json[];
  anyOf?: Json[];
  const?: unknown;
  enum?: unknown[];
  items?: Json | boolean;
  oneOf?: Json[];
  pattern?: string;
  properties?: Record<string, Json>;
  required?: string[];
  type?: string | string[];
}

const JsonSchema: z.ZodType<Json> = z.lazy(() =>
  z.object({
    $ref: z.string().optional(),
    allOf: z.array(JsonSchema).optional(),
    anyOf: z.array(JsonSchema).optional(),
    const: z.unknown().optional(),
    enum: z.array(z.unknown()).optional(),
    items: z.union([JsonSchema, z.boolean()]).optional(),
    oneOf: z.array(JsonSchema).optional(),
    pattern: z.string().optional(),
    properties: z.record(z.string(), JsonSchema).optional(),
    required: z.array(z.string()).optional(),
    type: z.union([z.string(), z.array(z.string())]).optional(),
  })
);

const MediaJsonSchema = z.object({
  content: z.object({
    "application/json": z.object({ schema: JsonSchema }).optional(),
  }),
});

const OpenApiOperationSchema = z.object({
  parameters: z
    .array(
      z.object({
        in: z.string().optional(),
        name: z.string().optional(),
        schema: JsonSchema.optional(),
      })
    )
    .optional(),
  requestBody: MediaJsonSchema.optional(),
  responses: z
    .record(
      z.string(),
      z.object({ content: MediaJsonSchema.shape.content.optional() })
    )
    .optional(),
  "x-scope": z.string().optional(),
});

const OpenApiSchema = z.object({
  components: z.object({
    schemas: z.record(z.string(), JsonSchema),
  }),
  paths: z.record(z.string(), z.record(z.string(), OpenApiOperationSchema)),
});

const readOpenApi = async () =>
  OpenApiSchema.parse(await Bun.file(CONTRACT).json());

const labelOf = (value: unknown): string =>
  typeof value === "string" ||
  typeof value === "number" ||
  typeof value === "boolean"
    ? String(value)
    : JSON.stringify(value);

/** A schema's alternatives as plain schemas: refs followed, each `oneOf` or non-null `anyOf` branch apart, `allOf` parts merged into each. */
function branchesOf(s: Json, defs: Record<string, Json>): Json[] {
  if (s.$ref !== undefined && s.$ref !== "") {
    const target = defs[s.$ref.split("/").at(-1) ?? ""] ?? {};
    return branchesOf(target, defs);
  }
  if (s.oneOf !== undefined) {
    return s.oneOf.flatMap((b) => branchesOf(b, defs));
  }
  const nonNullAny = s.anyOf?.filter((b) => b.type !== "null");
  if (nonNullAny !== undefined && nonNullAny.length > 1) {
    return nonNullAny.flatMap((b) => branchesOf(b, defs));
  }
  return s.allOf === undefined
    ? [s]
    : s.allOf.reduce<Json[]>(
        (held, part) =>
          held.flatMap((h) =>
            branchesOf(part, defs).map((b) => ({
              ...h,
              ...b,
              properties: { ...h.properties, ...b.properties },
              required: [...(h.required ?? []), ...(b.required ?? [])],
            }))
          ),
        [{}]
      );
}
const valuesOf = (s?: Json) =>
  s?.enum ?? (s !== undefined && "const" in s ? [s.const] : undefined);
const isNullable = (s: Json) =>
  [s.type].flat().includes("null") ||
  s.anyOf?.some((x) => x.type === "null") === true;
const nonNullOf = (s: Json) => {
  const rest = s.anyOf?.filter((x) => x.type !== "null");
  return rest?.length === 1 ? (rest[0] ?? s) : s;
};
const nonNullTypesOf = (s: Json): string[] =>
  s.type === undefined
    ? []
    : (Array.isArray(s.type) ? s.type : [s.type]).filter((t) => t !== "null");

/**
 * Where Life's request schema would send something the voice server's contract refuses: a null it rejects, an unknown
 * field, a missing or optional required field, an unlisted enum value, a mismatched type, or an unsupported union branch.
 */
function requestDrift(
  sent: Json,
  theirs: Json,
  defs: Record<string, Json>,
  at = ""
): string[] {
  const theirBranches = branchesOf(nonNullOf(theirs), defs);
  const sentBranches = branchesOf(nonNullOf(sent), defs);
  const out: string[] = [];
  if (
    isNullable(sent) &&
    !isNullable(theirs) &&
    !theirBranches.some((b) => isNullable(b))
  ) {
    out.push(`${at}: null not accepted`);
  }
  if (sentBranches.length > 1 || theirBranches.length > 1) {
    for (const sentBranch of sentBranches) {
      const [kind] = valuesOf(sentBranch.properties?.kind) ?? [];
      if (kind !== undefined) {
        const match = theirBranches.find(
          (b) => valuesOf(b.properties?.kind)?.includes(kind) === true
        );
        if (match === undefined) {
          out.push(`${at}: ${labelOf(kind)} not accepted`);
        } else {
          out.push(
            ...requestDrift(sentBranch, match, defs, `${at}(${labelOf(kind)})`)
          );
        }
        continue;
      }
      const fits = theirBranches.some(
        (b) => requestDrift(sentBranch, b, defs, at).length === 0
      );
      if (!fits) {
        out.push(`${at}: branch not accepted`);
      }
    }
    return out;
  }
  const [s = {}] = sentBranches;
  const [t = {}] = theirBranches;
  const sentTypes = nonNullTypesOf(s);
  const theirTypes = nonNullTypesOf(t);
  if (theirTypes.length > 0 && sentTypes.length === 0) {
    out.push(`${at}: untyped schema not accepted by ${theirTypes.join("|")}`);
  } else if (sentTypes.length > 0 && theirTypes.length > 0) {
    const incompatible = sentTypes.filter(
      (st) =>
        !theirTypes.includes(st) &&
        !(st === "integer" && theirTypes.includes("number"))
    );
    if (incompatible.length > 0) {
      out.push(
        `${at}: type ${incompatible.join("|")} not accepted by ${theirTypes.join("|")}`
      );
    }
  }
  const allowed = valuesOf(t)?.filter((v) => v !== null);
  if (allowed !== undefined) {
    const sentValues = valuesOf(s)?.filter((v) => v !== null);
    if (sentValues === undefined) {
      out.push(`${at}: must restrict to enum`);
    } else {
      for (const value of sentValues) {
        if (!allowed.includes(value)) {
          out.push(`${at}: ${labelOf(value)} not accepted`);
        }
      }
    }
  }
  const sentProps = s.properties ?? {};
  const theirProps = t.properties ?? {};
  const sentRequired = new Set(s.required);
  for (const key of t.required ?? []) {
    if (!(key in sentProps)) {
      out.push(`${at}.${key}: required by contract`);
    } else if (!sentRequired.has(key)) {
      out.push(`${at}.${key}: must be required`);
    }
  }
  for (const [key, value] of Object.entries(sentProps)) {
    const theirsKey = theirProps[key];
    if (theirsKey === undefined) {
      out.push(`${at}.${key}: not in the contract`);
      continue;
    }
    out.push(...requestDrift(value, theirsKey, defs, `${at}.${key}`));
  }
  if (typeof s.items === "object" && typeof t.items === "object") {
    out.push(...requestDrift(s.items, t.items, defs, `${at}[]`));
  }
  return out;
}

/**
 * Where Life's schema would refuse what the contract allows: a null it does not take, a field it needs that may be
 * absent, a value it does not list, a kind of a union (told apart by `kind`) none of its branches reads.
 */
function drift(
  life: Json,
  theirs: Json,
  defs: Record<string, Json>,
  at = ""
): string[] {
  const nullable = (s: Json) =>
    [s.type].flat().includes("null") ||
    s.anyOf?.some((x) => x.type === "null") === true;
  const nonNull = (s: Json) => s.anyOf?.find((x) => x.type !== "null") ?? s;
  const kinds = branchesOf(nonNull(theirs), defs);
  const [t = {}] = kinds;
  const l = nonNull(life);
  const hasLifeType = life.type !== undefined && life.type !== "";
  const out =
    (nullable(theirs) || nullable(t)) && hasLifeType && !nullable(life)
      ? [`${at}: null`]
      : [];
  if (kinds.length > 1) {
    const mine = branchesOf(l, {});
    return [
      ...out,
      ...kinds.flatMap((theirKind) => {
        const [kind] = valuesOf(theirKind.properties?.kind) ?? [];
        const reader = mine.find(
          (b) => valuesOf(b.properties?.kind)?.includes(kind) === true
        );
        const kindLabel = String(kind);
        return reader
          ? drift(reader, theirKind, defs, `${at}(${kindLabel})`)
          : [`${at}: ${kindLabel} not read`];
      }),
    ];
  }
  const read = valuesOf(l);
  if (read) {
    out.push(
      ...(valuesOf(t) ?? ["any value"])
        .filter((v) => !(v === null && nullable(life)) && !read.includes(v))
        .map((v) => `${at}: ${labelOf(v)} not read`)
    );
  }
  for (const [k, v] of Object.entries(l.properties ?? {})) {
    const theirsK = t.properties?.[k];
    if (!theirsK) {
      out.push(`${at}.${k}: not in the contract`);
      continue;
    }
    if (l.required?.includes(k) === true && t.required?.includes(k) !== true) {
      out.push(`${at}.${k}: may be absent`);
    }
    out.push(...drift(v, theirsK, defs, `${at}.${k}`));
  }
  return typeof l.items === "object" && typeof t.items === "object"
    ? [...out, ...drift(l.items, t.items, defs, `${at}[]`)]
    : out;
}

test("Life reads voice server's API with the contract's nullability: a field voice server may send null or leave out never stops the watcher", async () => {
  const api = await readOpenApi();
  const answer = (path: string, method: string) =>
    api.paths[path]?.[method]?.responses?.["200"]?.content?.["application/json"]
      ?.schema;
  const ours = (s: z.ZodType) =>
    JsonSchema.parse(
      z.toJSONSchema(s, { io: "input", unrepresentable: "any" })
    );
  const defs = api.components.schemas;
  const readers: Record<keyof typeof VOICE_SERVER_READS, z.ZodType> = {
    "GET /apple-health": AppleHealthPage,
    "GET /changes": Page,
    "GET /conversations/{id}": ConversationAnswer,
    "GET /naming-queue": z.array(NamingQueueItem),
    "GET /owner-voice": OwnerVoice,
    "GET /owner-voice/clip": OwnerVoiceClip,
    "GET /recorded": Recorded,
    "GET /recording-choice": RecordingChoiceNow,
    "GET /speakers/voices": Voices,
    "GET /spending": VoiceSpending,
    "GET /status/live": VoiceServerStatus,
    "GET /switches": VoiceSwitches,
    "GET /transcription-jobs/{id}/transcript": Transcript,
    "GET /turns/clip": Clip,
    "GET /visits": Stays,
    "GET /vocabulary": VoiceVocabulary,
    "GET /where": Stays,
    "POST /owner-voice/candidates": OwnerVoiceTurns,
    "POST /search": Hits,
    "POST /voice-notes/transcript": VoiceNoteWords,
  };
  expect(Object.keys(readers).sort()).toEqual(
    Object.keys(VOICE_SERVER_READS).sort()
  );
  expect(Object.keys(readers)).toHaveLength(20);
  expect(
    Object.entries(readers).flatMap(([route, schema]) => {
      const [method = "", path = ""] = route.split(" ");
      const theirs = answer(path, method.toLowerCase());
      expect(theirs, route).toBeDefined();
      return theirs ? drift(ours(schema), theirs, defs, route) : [];
    })
  ).toEqual([]);
});

test("the voice server's answer to his confirm is read with every state and reason it gives", async () => {
  const listed = z.object({ enum: z.array(z.string().nullable()) });
  const theirs = z
    .object({
      components: z.object({
        schemas: z.object({
          OwnerVoiceConfirm: z.object({
            properties: z.object({ reason: listed, state: listed }),
          }),
        }),
      }),
    })
    .parse(await Bun.file(CONTRACT).json()).components.schemas
    .OwnerVoiceConfirm.properties;
  expect(theirs.state.enum).toEqual(OwnerVoiceConfirmed.shape.state.options);
  expect(theirs.reason.enum).toEqual([
    ...OwnerVoiceConfirmed.shape.reason.unwrap().options,
    null,
  ]);
});

/** What a push may never carry (SECURITY.md): words, or a badge. */
const NOT_A_PUSH = /"(badge|body|title)"/;

test("a push Life asks the voice server for is the contract's: every kind read, its ids, and no word at all", async () => {
  const api = await readOpenApi();
  const theirs =
    api.paths["/notifications"]?.post?.requestBody?.content["application/json"]
      ?.schema;
  expect(theirs).toBeDefined();
  expect(
    theirs
      ? drift(
          JsonSchema.parse(
            z.toJSONSchema(Push, { io: "input", unrepresentable: "any" })
          ),
          theirs,
          api.components.schemas,
          "push"
        )
      : ["missing /notifications schema"]
  ).toEqual([]);
  // It goes through Apple (SECURITY.md): a push is its kind, its ids and its level, never a word of his or Life's.
  expect(JSON.stringify(theirs)).not.toMatch(NOT_A_PUSH);
});

test("the phone's zone comes from a field voice server's heartbeat contract holds: `timeZone`", async () => {
  // Heartbeat's own schema names `timeZone`, matching what `VoiceServerStatus` reads from `/status/live`.
  const api = await readOpenApi();
  const beat = api.components.schemas.HeartbeatUpload?.properties;
  expect(beat?.timeZone?.type).toBe("string");
  expect(
    VoiceServerStatus.parse({
      phoneHeartbeats: [{ timeZone: "Asia/Jakarta" }],
    }).phoneHeartbeats
  ).toEqual([{ timeZone: "Asia/Jakarta" }]);
});

const DeleteWriteOperation = z.object({
  parameters: z.array(z.unknown()),
  responses: z.object({
    "200": z.object({
      content: z.object({
        "application/json": z.object({ schema: z.unknown() }),
      }),
    }),
  }),
});

// Regression case: voice-reader-route-contract & voice-life-token-scope.
test("voice-reader-route-contract: every allowed Life read and write has a non-device token scope in voice's contract", async () => {
  const api = await readOpenApi();
  for (const [route, scope] of Object.entries(VOICE_SERVER_READS)) {
    const [method = "", path = ""] = route.split(" ");
    expect(scope, route).not.toBe("device");
    expect(api.paths[path]?.[method.toLowerCase()]?.["x-scope"], route).toBe(
      scope
    );
  }
  for (const route of VOICE_SERVER_WRITES) {
    const [method = "", path = ""] = route.split(" ");
    const operation = api.paths[path]?.[method.toLowerCase()];
    expect(operation, route).toBeDefined();
    const DeleteBodyOperation = z.object({
      requestBody: z.object({
        content: z.object({
          "application/json": z.object({ schema: z.unknown() }),
        }),
      }),
    });
    const hasDeleteBody =
      method === "DELETE" && DeleteBodyOperation.safeParse(operation).success;
    const deleteOperation =
      method === "DELETE" && !hasDeleteBody
        ? DeleteWriteOperation.safeParse(operation).data
        : undefined;
    expect(
      method === "DELETE" && !hasDeleteBody
        ? deleteOperation?.parameters.length
        : 1,
      route
    ).toBeGreaterThan(0);
    expect(
      method === "DELETE" && !hasDeleteBody
        ? deleteOperation?.responses["200"].content["application/json"].schema
        : hasDeleteBody
          ? true
          : operation?.requestBody?.content["application/json"]?.schema,
      route
    ).toBeDefined();
    const scope = operation?.["x-scope"];
    expect(scope, route).toBeDefined();
    expect(scope, route).not.toBe("device");
  }
});

test("voice-reader-route-contract: every VOICE_SERVER_WRITES request and response matches OpenAPI", async () => {
  const api = await readOpenApi();
  const defs = api.components.schemas;
  const ours = (s: z.ZodType): Json =>
    JsonSchema.parse(
      z.toJSONSchema(s, { io: "input", unrepresentable: "any" })
    );
  // Compile-time guard: keeps each request schema coupled to its production caller's exact parameter type.
  const boundRequest =
    <T>() =>
    <S extends z.ZodType<T>>(
      schema: [T] extends [z.output<S>]
        ? [keyof T] extends [keyof z.output<S>]
          ? [keyof z.output<S>] extends [keyof T]
            ? S
            : never
          : never
        : never
    ): z.ZodType<T> =>
      schema;
  const Person = z.object({
    aliases: z.array(z.string()),
    id: z.string(),
    isOwner: z.boolean(),
    name: z.string(),
  });
  const SpeakerAssignment = z.object({
    jobId: z.string(),
    personId: z.string().nullable(),
    personName: z.string().nullable(),
    speakerLabel: z.string(),
    status: z.enum([
      "person",
      "unknown",
      "candidate",
      "media",
      "not_relevant",
      "stranger",
    ]),
    turnIndex: z.int().nullable(),
  });
  const SpeakerTargetSchema = boundRequest<SpeakerTarget>()(
    z.union([
      z.object({ kind: z.literal("person"), personId: z.string() }),
      z.object({ id: z.string(), kind: z.literal("new"), name: z.string() }),
      z.object({ kind: z.literal("unknown") }),
      z.object({ kind: z.literal("media") }),
    ])
  );
  const NamingQueueAnswer = boundRequest<
    Parameters<typeof answerNamingQueue>[1]
  >()(
    z.union([
      z.object({ kind: z.literal("confirm"), name: z.string() }),
      z.object({ kind: z.literal("assign"), personId: z.string() }),
      z.object({ kind: z.literal("stranger") }),
      z.object({ kind: z.literal("media") }),
      z.object({ kind: z.literal("not_relevant") }),
      z.object({
        kind: z.literal("several"),
        people: z.array(z.string()),
        unknown: z.boolean(),
      }),
      z.object({
        fromPersonId: z.string(),
        intoPersonId: z.string(),
        kind: z.literal("same_person"),
      }),
      z.object({
        fromPersonId: z.string(),
        intoPersonId: z.string(),
        kind: z.literal("different_people"),
      }),
    ])
  );
  const LiveActivityRequest = boundRequest<
    LiveActivityPayload<ActivityAround, EntryPhase>
  >()(
    z.object({
      around: ActivityAround,
      ask: z.union([
        z.object({ wakeStart: z.string() }),
        z.object({ askedAt: z.string(), id: z.string() }),
      ]),
      asked: z.string().optional(),
      isDeleted: z.literal(true).optional(),
      isEnd: z.boolean(),
      isNews: z.boolean(),
      phase: EntryPhase,
    })
  );
  interface WriteContract {
    query?: readonly string[];
    request?: z.ZodType;
    response: z.ZodType;
  }
  const writes: Record<(typeof VOICE_SERVER_WRITES)[number], WriteContract> = {
    "DELETE /notifications/live-activity-tokens": {
      query: ["clearAsks", "clientId"],
      response: ClearedAnswer,
    },
    "DELETE /notifications/push-tokens": {
      request: boundRequest<ClearPushTokensInput>()(
        z.object({
          all: z.boolean().optional(),
          keep: z.array(z.string()).readonly().optional(),
          tokens: z.array(z.string()).readonly().optional(),
        })
      ),
      response: ClearedAnswer,
    },
    "PATCH /people/{id}": {
      request: Fix.pick({ aliases: true, name: true }),
      response: Person,
    },
    "POST /naming-queue/answer": {
      request: boundRequest<{
        answer: Parameters<typeof answerNamingQueue>[1];
        voices: Parameters<typeof answerNamingQueue>[0];
      }>()(
        z.object({
          answer: NamingQueueAnswer,
          voices: z.array(
            z.object({ jobId: z.string(), speakerLabel: z.string() })
          ),
        })
      ),
      response: z.object({ personId: z.string().nullable() }),
    },
    "POST /notifications": {
      query: ["except"],
      request: Push,
      response: PushAnswer,
    },
    "POST /notifications/live-activity": {
      request: LiveActivityRequest,
      response: StoredAnswer,
    },
    "POST /owner-voice/confirm": {
      request: boundRequest<Parameters<typeof confirmOwnerVoice>[0]>()(
        z.object({
          end: z.number(),
          jobId: z.string(),
          start: z.number(),
          turnIndex: z.int(),
        })
      ),
      response: OwnerVoiceConfirmed,
    },
    "POST /people/{id}/merge": {
      request: Fix.pick({ personId: true }).required(),
      response: Person,
    },
    "PUT /conversations/{id}/title": {
      request: Fix.pick({ title: true })
        .required()
        .extend({ editedAt: z.string() }),
      response: ConversationAnswer,
    },
    "PUT /notifications/live-activity-token": {
      request: boundRequest<LiveActivityTokenInput>()(
        z.object({
          askId: z.string().optional(),
          clientId: z.string(),
          token: z.string(),
        })
      ),
      response: StoredAnswer,
    },
    "PUT /recording-choice": {
      request: RecordingChoice,
      response: RecordingChoiceNow,
    },
    "PUT /switches": {
      request: VoiceSwitches.partial(),
      response: VoiceSwitches,
    },
    "PUT /transcripts/{jobId}/speakers/{speakerLabel}": {
      request: Fix.pick({ turnIndex: true }).extend({
        target: SpeakerTargetSchema,
      }),
      response: z.array(SpeakerAssignment),
    },
    "PUT /vocabulary": {
      request: VoiceVocabulary,
      response: VoiceVocabulary,
    },
  };
  expect(Object.keys(writes).toSorted()).toEqual(
    [...VOICE_SERVER_WRITES].toSorted()
  );
  expect(Object.keys(writes)).toHaveLength(14);
  const issues: string[] = [];
  for (const [route, contract] of Object.entries(writes)) {
    const [method = "", path = ""] = route.split(" ");
    const operation = api.paths[path]?.[method.toLowerCase()];
    if (operation === undefined) {
      issues.push(`${route}: missing from OpenAPI`);
      continue;
    }
    if (contract.request === undefined) {
      if (operation.requestBody !== undefined) {
        issues.push(`${route}: unexpected requestBody`);
      }
    } else {
      const theirRequest =
        operation.requestBody?.content["application/json"]?.schema;
      if (theirRequest === undefined) {
        issues.push(`${route} request: missing application/json schema`);
      } else {
        issues.push(
          ...requestDrift(
            ours(contract.request),
            theirRequest,
            defs,
            `${route} request`
          )
        );
      }
    }
    if (contract.query !== undefined) {
      const queryNames = new Set(
        (operation.parameters ?? [])
          .filter((p) => p.in === "query" && p.name !== undefined)
          .map((p) => p.name ?? "")
      );
      for (const name of contract.query) {
        if (!queryNames.has(name)) {
          issues.push(`${route} query.${name}: not in the contract`);
        }
      }
    }
    const theirResponse =
      operation.responses?.["200"]?.content?.["application/json"]?.schema;
    if (theirResponse === undefined) {
      issues.push(`${route} response: missing 200 application/json schema`);
    } else {
      issues.push(
        ...drift(
          ours(contract.response),
          theirResponse,
          defs,
          `${route} response`
        )
      );
    }
  }
  expect(issues).toEqual([]);
  // LiveStatus must publish concrete schemas (not z.unknown()) for both `switches` and `mac`.
  const liveStatus = defs.LiveStatus;
  expect(liveStatus?.properties?.switches?.$ref).toBe(
    "#/components/schemas/Switches"
  );
  expect(liveStatus?.properties?.mac?.properties?.llm?.$ref).toBe(
    "#/components/schemas/MacLlm"
  );
  // `/status/live` readers stay tolerant of partial or newer `mac`/`switches` payloads.
  expect(
    VoiceServerStatus.parse({
      mac: { llm: { newer: true } },
      switches: { futureSwitch: 1 },
    })
  ).toEqual({});
});

test("voice-reader-route-contract: missing fields, optional required fields, nulls and union branches are rejected", () => {
  const required: Json = {
    properties: { word: { type: "string" } },
    required: ["word"],
    type: "object",
  };
  expect(drift(required, { type: "object" }, {})).toEqual([
    ".word: not in the contract",
  ]);
  expect(
    drift(required, { properties: required.properties, type: "object" }, {})
  ).toEqual([".word: may be absent"]);
  expect(drift({ type: "string" }, { type: ["string", "null"] }, {})).toEqual([
    ": null",
  ]);
  const branch = (kind: string): Json => ({
    properties: { kind: { const: kind } },
    required: ["kind"],
    type: "object",
  });
  expect(
    drift(branch("known"), { oneOf: [branch("known"), branch("new")] }, {})
  ).toEqual([": new not read"]);
  expect(
    requestDrift(
      { properties: { extra: { type: "string" } }, type: "object" },
      required,
      {}
    )
  ).toEqual([".word: required by contract", ".extra: not in the contract"]);
  expect(
    requestDrift(
      { properties: { word: { type: "string" } }, type: "object" },
      required,
      {}
    )
  ).toEqual([".word: must be required"]);
  expect(
    requestDrift({ type: ["string", "null"] }, { type: "string" }, {})
  ).toEqual([": null not accepted"]);
  expect(
    requestDrift(
      { enum: ["a", "bogus"], type: "string" },
      { enum: ["a", "b"], type: "string" },
      {}
    )
  ).toEqual([": bogus not accepted"]);
  expect(
    requestDrift(
      branch("unknown"),
      { oneOf: [branch("known"), branch("other")] },
      {}
    )
  ).toEqual([": unknown not accepted"]);
  expect(requestDrift({}, { type: "string" }, {})).toEqual([
    ": untyped schema not accepted by string",
  ]);
});

const CLIENT_CURSOR = /^const DIGITS = \/(.+)\/;$/m;
test("voice-reader-route-contract: the saved-cursor reader and OpenAPI accept the same cursor grammar", async () => {
  const api = await readOpenApi();
  const client = await Bun.file(
    join(import.meta.dir, "voice-server-feed.ts")
  ).text();
  const pattern = CLIENT_CURSOR.exec(client)?.[1];
  expect(pattern).toBeDefined();
  const parameter = api.paths["/changes"]?.get?.parameters?.find(
    (p) => p.name === "since"
  );
  expect(parameter?.schema?.pattern).toBe(pattern);
});

test("voice-server-call refuses PUT /sources/.../pages/... before fetching", async () => {
  const { writeVoiceServer } = await import("./voice-server-call");
  await expect(
    writeVoiceServer({
      body: new FormData(),
      method: "PUT",
      path: "/sources/computer:mac-1/pages/0",
    })
  ).rejects.toThrow(
    "voice server PUT /sources/computer:mac-1/pages/0: not in VOICE_SERVER_WRITES"
  );
});
