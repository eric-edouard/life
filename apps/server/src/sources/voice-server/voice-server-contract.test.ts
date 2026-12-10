import { expect, test } from "bun:test";
import { join } from "node:path";
import { Push } from "@life/push-relay/push";
import { z } from "zod";
import { AppleHealthPage } from "../apple-health";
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
const CONTRACT = join(
  import.meta.dir,
  "../../../../voice/apps/server/openapi.json"
);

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

test("Life reads lifelog's API with the contract's nullability: a field lifelog may send null or leave out never stops the watcher", async () => {
  const api = await Bun.file(CONTRACT).json();
  const answer = (path: string, method: string) =>
    api.paths[path][method].responses["200"].content["application/json"].schema;
  const ours = (s: z.ZodType) =>
    z.toJSONSchema(s, { io: "input", unrepresentable: "any" }) as Json;
  const defs = api.components.schemas;
  expect([
    ...drift(ours(Page), answer("/changes", "get"), defs, "changes"),
    ...drift(
      ours(Transcript),
      answer("/transcription-jobs/{id}/transcript", "get"),
      defs,
      "transcript"
    ),
    ...drift(
      ours(ConversationAnswer),
      answer("/conversations/{id}", "get"),
      defs,
      "conversation"
    ),
    ...drift(ours(Voices), answer("/speakers/voices", "get"), defs, "voices"),
    ...drift(
      ours(z.array(NamingQueueItem)),
      answer("/naming-queue", "get"),
      defs,
      "naming-queue"
    ),
    ...drift(ours(Clip), answer("/turns/clip", "get"), defs, "turns-clip"),
    ...drift(ours(Hits), answer("/search", "post"), defs, "search"),
    ...drift(ours(Recorded), answer("/recorded", "get"), defs, "recorded"),
    ...drift(ours(VoiceSpending), answer("/spending", "get"), defs, "spending"),
    ...drift(
      ours(VoiceNoteWords),
      answer("/voice-notes/transcript", "post"),
      defs,
      "voice-notes"
    ),
    ...drift(ours(Stays), answer("/visits", "get"), defs, "visits"),
    ...drift(ours(Stays), answer("/where", "get"), defs, "where"),
    ...drift(
      ours(AppleHealthPage),
      answer("/apple-health", "get"),
      defs,
      "apple-health"
    ),
    ...drift(
      ours(VoiceServerStatus),
      answer("/status/live", "get"),
      defs,
      "status-live"
    ),
  ]).toEqual([]);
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

test("the phone's zone comes from a field lifelog's heartbeat contract holds: `timeZone`", async () => {
  // Heartbeat's own schema names `timeZone`, matching what `VoiceServerStatus` reads from `/status/live`.
  const api = JSON.parse(await Bun.file(CONTRACT).text());
  const beat = api.components.schemas.HeartbeatUpload.properties;
  expect(beat.timeZone.type).toBe("string");
  expect(
    VoiceServerStatus.parse({ phoneHeartbeat: { timeZone: "Asia/Jakarta" } })
      .phoneHeartbeat
  ).toEqual({ timeZone: "Asia/Jakarta" });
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
    const scope = api.paths[path]?.[method.toLowerCase()]?.["x-scope"];
    expect(scope, route).toBeDefined();
    expect(scope, route).not.toBe("device");
  }
});
