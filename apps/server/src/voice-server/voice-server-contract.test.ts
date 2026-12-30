import { expect, test } from "bun:test";
import { join } from "node:path";

import { Push } from "@life/push-relay/push";
import { z } from "zod";

import { AppleHealthPage } from "../sources/health/apple-health-sync";
import { RecordingChoiceNow } from "./recording-choice";
import {
  OwnerVoice,
  OwnerVoiceClip,
  OwnerVoiceConfirmed,
  OwnerVoiceTurns,
} from "./teach-owner-voice";
import { VoiceNoteWords } from "./voice-notes";
import { VOICE_SERVER_READS, VOICE_SERVER_WRITES } from "./voice-server-call";
import { Page } from "./voice-server-feed";
import { Stays } from "./voice-server-places";
import { Recorded } from "./voice-server-recorded";
import { Hits } from "./voice-server-search";
import {
  Clip,
  ConversationAnswer,
  NamingQueueItem,
  Voices,
} from "./voice-server-speakers";
import { VoiceSpending } from "./voice-server-spending";
import { VoiceServerStatus } from "./voice-server-status";
import { Transcript } from "./voice-server-transcript";

// The voice server's published contract, in this repo, kept current by the gate's openapi step.
const CONTRACT = join(import.meta.dir, "../../../voice-server/openapi.json");

interface Json {
  $ref?: string;
  allOf?: Json[];
  anyOf?: Json[];
  const?: unknown;
  enum?: unknown[];
  items?: Json;
  oneOf?: Json[];
  properties?: Record<string, Json>;
  required?: string[];
  type?: string | string[];
}

/** A schema's alternatives as plain schemas: refs followed, each `oneOf` branch apart, `allOf` parts merged into each. */
function branchesOf(s: Json, defs: Record<string, Json>): Json[] {
  if (s.$ref) {
    const target = defs[s.$ref.split("/").at(-1) ?? ""] ?? {};
    return branchesOf(target, defs);
  }
  if (s.oneOf) {
    return s.oneOf.flatMap((b) => branchesOf(b, defs));
  }
  return s.allOf
    ? s.allOf.reduce<Json[]>(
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
      )
    : [s];
}
const valuesOf = (s?: Json) =>
  s?.enum ?? (s && "const" in s ? [s.const] : undefined);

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
    !!s.anyOf?.some((x) => x.type === "null");
  const nonNull = (s: Json) => s.anyOf?.find((x) => x.type !== "null") ?? s;
  const kinds = branchesOf(nonNull(theirs), defs);
  const [t = {}] = kinds;
  const l = nonNull(life);
  const out =
    (nullable(theirs) || nullable(t)) && life.type && !nullable(life)
      ? [`${at}: null`]
      : [];
  if (kinds.length > 1) {
    const mine = branchesOf(l, {});
    return [
      ...out,
      ...kinds.flatMap((theirKind) => {
        const [kind] = valuesOf(theirKind.properties?.kind) ?? [];
        const reader = mine.find((b) =>
          valuesOf(b.properties?.kind)?.includes(kind)
        );
        return reader
          ? drift(reader, theirKind, defs, `${at}(${kind})`)
          : [`${at}: ${kind} not read`];
      }),
    ];
  }
  const read = valuesOf(l);
  if (read) {
    out.push(
      ...(valuesOf(t) ?? ["any value"])
        .filter((v) => !read.includes(v))
        .map((v) => `${at}: ${v} not read`)
    );
  }
  for (const [k, v] of Object.entries(l.properties ?? {})) {
    const theirsK = t.properties?.[k];
    if (!theirsK) {
      out.push(`${at}.${k}: not in the contract`);
      continue;
    }
    if (l.required?.includes(k) && !t.required?.includes(k)) {
      out.push(`${at}.${k}: may be absent`);
    }
    out.push(...drift(v, theirsK, defs, `${at}.${k}`));
  }
  return l.items && t.items
    ? [...out, ...drift(l.items, t.items, defs, `${at}[]`)]
    : out;
}

test("Life reads voice server's API with the contract's nullability: a field voice server may send null or leave out never stops the watcher", async () => {
  const api = await Bun.file(CONTRACT).json();
  const answer = (path: string, method: string) =>
    api.paths[path][method].responses["200"].content["application/json"].schema;
  const ours = (s: z.ZodType) =>
    z.toJSONSchema(s, { io: "input", unrepresentable: "any" }) as Json;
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
    // These routes currently pass through settings without a Life-side response parser.
    "GET /switches": z.unknown(),
    "GET /transcription-jobs/{id}/transcript": Transcript,
    "GET /turns/clip": Clip,
    "GET /visits": Stays,
    "GET /vocabulary": z.unknown(),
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
      return drift(ours(schema), theirs, defs, route);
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
  const api = await Bun.file(CONTRACT).json();
  const theirs =
    api.paths["/notifications"].post.requestBody.content["application/json"]
      .schema;
  expect(
    drift(
      z.toJSONSchema(Push, { io: "input", unrepresentable: "any" }) as Json,
      theirs,
      api.components.schemas,
      "push"
    )
  ).toEqual([]);
  // It goes through Apple (SECURITY.md): a push is its kind, its ids and its level, never a word of his or Life's.
  expect(JSON.stringify(theirs)).not.toMatch(NOT_A_PUSH);
});

test("the phone's zone comes from a field voice server's heartbeat contract holds: `timeZone`", async () => {
  // Heartbeat's own schema names `timeZone`, matching what `VoiceServerStatus` reads from `/status/live`.
  const api = JSON.parse(await Bun.file(CONTRACT).text());
  const beat = api.components.schemas.HeartbeatUpload.properties;
  expect(beat.timeZone.type).toBe("string");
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
  const api = await Bun.file(CONTRACT).json();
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
          : operation?.requestBody?.content?.["application/json"]?.schema,
      route
    ).toBeDefined();
    const scope = operation?.["x-scope"];
    expect(scope, route).toBeDefined();
    expect(scope, route).not.toBe("device");
  }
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
});

const CLIENT_CURSOR = /^const DIGITS = \/(.+)\/;$/m;
test("voice-reader-route-contract: the saved-cursor reader and OpenAPI accept the same cursor grammar", async () => {
  const api = await Bun.file(CONTRACT).json();
  const client = await Bun.file(
    join(import.meta.dir, "voice-server-feed.ts")
  ).text();
  const pattern = CLIENT_CURSOR.exec(client)?.[1];
  expect(pattern).toBeDefined();
  const parameter = api.paths["/changes"].get.parameters.find(
    (p: { name: string }) => p.name === "since"
  );
  expect(parameter.schema.pattern).toBe(pattern);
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
