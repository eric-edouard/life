// Android voice-server contract gate: mirrors iOS `ContractTests.swift` in fast Linux static CI without Gradle.
// Verifies every handwritten Android voice-server route, Gradle OpenAPI path, and mirrored Kotlin enum against
// `apps/voice-server/openapi.json`.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { z } from "zod";

const OPENAPI_PATH = join(LIFE_CODE_DIR, "apps/voice-server/openapi.json");
const ANDROID_SRC = "apps/android/app/src/main/kotlin/com/ericedouard/life";
const ANDROID_API_GRADLE = join(
  LIFE_CODE_DIR,
  "apps/android/api/build.gradle.kts"
);

// `VoiceHttp.kt` only inspects `target.server.toHttpUrl()` to enforce auth host/path prefix matching; it sends no routes.
const VOICE_INTERCEPTOR = `${ANDROID_SRC}/connector/VoiceHttp.kt`;

const SchemaNode: z.ZodType<SchemaNodeShape> = z.lazy(() =>
  z.object({
    $ref: z.string().optional(),
    enum: z.array(z.unknown()).optional(),
    items: SchemaNode.optional(),
    oneOf: z.array(SchemaNode).optional(),
    properties: z.record(z.string(), SchemaNode).optional(),
  })
);

interface SchemaNodeShape {
  $ref?: string;
  enum?: unknown[];
  items?: SchemaNodeShape;
  oneOf?: SchemaNodeShape[];
  properties?: Record<string, SchemaNodeShape>;
}

const OpenApiDoc = z.object({
  components: z.object({
    schemas: z.record(z.string(), SchemaNode),
  }),
  paths: z.record(z.string(), z.record(z.string(), z.unknown())),
});

const readSpec = () =>
  OpenApiDoc.parse(JSON.parse(readFileSync(OPENAPI_PATH, "utf8")));

const normalizePath = (path: string): string =>
  `/${path.replace(/^\/+/u, "").replaceAll(/\{[^}]+\}/gu, "{}")}`;

const readKotlin = (rel: string): string =>
  readFileSync(join(LIFE_CODE_DIR, ANDROID_SRC, rel), "utf8");

/** Parses chained `.addPathSegment(...)` / `.addPathSegments(...)` calls into path segments (`{}` for dynamic args). */
function parseSegmentChain(chain: string): string[] {
  const segments: string[] = [];
  for (const match of chain.matchAll(
    /\.addPathSegments?\(\s*([^)]+?)\s*\)/gu
  )) {
    const arg = (match[1] ?? "").trim();
    const literal = /^"([^"]+)"$/u.exec(arg);
    if (literal !== null) {
      const text = literal[1] ?? "";
      for (const part of text.split("/")) {
        if (part.length > 0) {
          segments.push(part);
        }
      }
    } else {
      segments.push("{}");
    }
  }
  return segments;
}

/** Extracts normalized voice-server paths from one Android Kotlin client file. */
function extractAndroidVoicePaths(source: string): string[] {
  const found = new Set<string>();
  const addPath = (segments: readonly string[]) => {
    if (segments.length > 0) {
      found.add(`/${segments.join("/")}`);
    }
  };

  // 1. String interpolation against `server.trimEnd('/')`, e.g. `${server.trimEnd('/')}/switches`.
  for (const match of source.matchAll(
    /\$\{(?:[a-zA-Z0-9_]+\.)?server\.trimEnd\('\/'\)\}\/([a-z0-9/_-]+)/gu
  )) {
    const path = match[1];
    if (path !== undefined && path.length > 0) {
      found.add(normalizePath(path));
    }
  }

  // 2. Helper `url(...)` with fixed base segment (e.g. `OwnerVoiceAPI.kt` -> `owner-voice`, `NewVoicesAPI.kt` -> `new-voices`).
  const urlHelperBase =
    /private fun url\([^)]*\): HttpUrl\s*=\s*\n?\s*[a-zA-Z0-9_]+\.server\.toHttpUrl\(\)\.newBuilder\(\)((?:\s*\.addPathSegments?\([^)]+\))+)/u.exec(
      source
    );
  const urlHelperSpan =
    urlHelperBase === null
      ? undefined
      : [urlHelperBase.index, urlHelperBase.index + urlHelperBase[0].length];
  if (urlHelperBase !== null) {
    const base = parseSegmentChain(urlHelperBase[1] ?? "");
    for (const call of source.matchAll(/(?<!\.)\burl\(\s*([^)\n]*)\)/gu)) {
      const argsRaw = (call[1] ?? "").trim();
      if (argsRaw.includes(":")) {
        // Skip the helper's own declaration (`private fun url(route: String? = null)`).
        continue;
      }
      if (argsRaw.length === 0) {
        addPath(base);
        continue;
      }
      const args = argsRaw
        .split(",")
        .map((a) => a.trim())
        .filter((a) => a.length > 0);
      const extra = args.map((arg) => {
        const lit = /^"([^"]+)"$/u.exec(arg);
        return lit === null ? "{}" : (lit[1] ?? "{}");
      });
      addPath([...base, ...extra]);
    }
  }

  // 3. Helper `baseUrl()` returning `pairing.server.toHttpUrl().newBuilder()` (e.g. `Recordings.kt`).
  if (
    /private fun baseUrl\(\): HttpUrl\.Builder\s*=\s*[a-zA-Z0-9_]+\.server\.toHttpUrl\(\)\.newBuilder\(\)/u.test(
      source
    )
  ) {
    for (const match of source.matchAll(
      /\bbaseUrl\(\)((?:\s*\.addPathSegments?\([^)]+\))+)/gu
    )) {
      addPath(parseSegmentChain(match[1] ?? ""));
    }
  }

  // 4. Helper `post("/path", ...)` backed by `pairing.server.toHttpUrl().newBuilder().addPathSegments(path.trimStart('/'))`.
  if (/\.addPathSegments\(path\.trimStart\('\/'\)\)/u.test(source)) {
    for (const match of source.matchAll(/\bpost\(\s*"(\/[a-z0-9/_-]+)"/gu)) {
      const path = match[1];
      if (path !== undefined) {
        found.add(normalizePath(path));
      }
    }
  }

  // 5. Direct `*.server.toHttpUrl().newBuilder().addPathSegment(...)` chains (plus optional `.apply { if (...) addPathSegment("...") }`).
  for (const match of source.matchAll(
    /[a-zA-Z0-9_]+\.server\.toHttpUrl\(\)\.newBuilder\(\)((?:\s*\.addPathSegments?\([^)]+\))+)(?:\s*\.apply\s*\{\s*if\s*\([^)]+\)\s*addPathSegment\("([^"]+)"\)\s*\})?/gu
  )) {
    const chain = match[1] ?? "";
    // Skip dynamic `addPathSegments(path.trimStart('/'))` handled by step 4 and helper `url(...)` handled by step 2.
    if (chain.includes("path.trimStart")) {
      continue;
    }
    if (
      urlHelperSpan !== undefined &&
      match.index >= (urlHelperSpan[0] ?? 0) &&
      match.index < (urlHelperSpan[1] ?? 0)
    ) {
      continue;
    }
    const base = parseSegmentChain(chain);
    addPath(base);
    const conditional = match[2];
    if (conditional !== undefined && conditional.length > 0) {
      addPath([...base, conditional]);
    }
    // Nested `url.newBuilder().addPathSegment(path)` with literal `post("speech-end", ...)` (e.g. `PressWake.kt`).
    if (source.includes("url.newBuilder().addPathSegment(path)")) {
      for (const sub of source.matchAll(/\bpost\(\s*"([a-z0-9_-]+)"/gu)) {
        const segment = sub[1];
        if (segment !== undefined) {
          addPath([...base, segment]);
        }
      }
    }
  }

  return [...found].toSorted();
}

/** Extracts the body of a named Kotlin `enum class` declaration (handling nested braces cleanly). */
function enumBodyOf(source: string, qualifiedName: string): string {
  const parts = qualifiedName.split(".");
  let scope = source;
  for (const owner of parts.slice(0, -1)) {
    const ownerMatch = new RegExp(
      `\\b(?:data\\s+class|class|object)\\s+${owner}\\b[^{]*\\{`,
      "u"
    ).exec(scope);
    expect(ownerMatch, `owner ${owner} in ${qualifiedName}`).not.toBeNull();
    if (ownerMatch === null) {
      return "";
    }
    scope = sliceBalanced(scope, ownerMatch.index + ownerMatch[0].length - 1);
  }
  const leaf = parts.at(-1) ?? "";
  const enumMatch = new RegExp(
    `\\benum\\s+class\\s+${leaf}\\b[^{]*\\{`,
    "u"
  ).exec(scope);
  expect(enumMatch, `enum ${qualifiedName}`).not.toBeNull();
  if (enumMatch === null) {
    return "";
  }
  return sliceBalanced(scope, enumMatch.index + enumMatch[0].length - 1);
}

function sliceBalanced(text: string, openBrace: number): string {
  let depth = 0;
  for (let i = openBrace; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return text.slice(openBrace + 1, i);
      }
    }
  }
  return text.slice(openBrace + 1);
}

const serialNamesOf = (enumBody: string): string[] =>
  [...enumBody.matchAll(/@SerialName\("([^"]+)"\)/gu)]
    .map((m) => m[1] ?? "")
    .filter((v) => v.length > 0)
    .toSorted();

const wireArgsOf = (enumBody: string): string[] =>
  [...enumBody.matchAll(/^\s*[A-Z][A-Za-z0-9_]*\("([^"]+)"\)/gmu)]
    .map((m) => m[1] ?? "")
    .filter((v) => v.length > 0)
    .toSorted();

/** Walks a schema in `openapi.json` (`components.schemas[name]` -> nested properties / array items) and returns its non-null string enum values. */
function specEnumValues(
  schemas: Record<string, SchemaNodeShape>,
  schemaName: string,
  propertyPath: readonly string[] = []
): string[] {
  let node: SchemaNodeShape | undefined = schemas[schemaName];
  expect(node, `schema ${schemaName}`).toBeDefined();
  for (const prop of propertyPath) {
    if (node?.items !== undefined) {
      node = node.items;
    }
    node = node?.properties?.[prop];
    expect(node, `${schemaName}.${propertyPath.join(".")}`).toBeDefined();
  }
  const values = node?.enum;
  expect(
    values,
    `enum at ${schemaName}.${propertyPath.join(".")}`
  ).toBeDefined();
  return (values ?? [])
    .filter((v): v is string => typeof v === "string")
    .toSorted();
}

test("android-voice-contract: every handwritten Android voice-server path and Gradle phonePath exists in openapi.json", () => {
  const spec = readSpec();
  const specPaths = new Set(Object.keys(spec.paths).map(normalizePath));

  const kotlinFiles = repoFiles(LIFE_CODE_DIR, [ANDROID_SRC], [".kt"]);
  const voiceClients = kotlinFiles.filter((file) => {
    if (file === VOICE_INTERCEPTOR) {
      return false;
    }
    const text = readFileSync(join(LIFE_CODE_DIR, file), "utf8");
    return (
      /\.server\.toHttpUrl\(\)/u.test(text) ||
      /\$\{(?:[a-zA-Z0-9_]+\.)?server\.trimEnd\('\/'\)\}\//u.test(text)
    );
  });
  expect(voiceClients.length).toBeGreaterThanOrEqual(15);

  const missing: string[] = [];
  const emptyClients: string[] = [];
  const allCalled = new Set<string>();
  for (const file of voiceClients) {
    const text = readFileSync(join(LIFE_CODE_DIR, file), "utf8");
    const paths = extractAndroidVoicePaths(text);
    if (paths.length === 0) {
      emptyClients.push(file);
      continue;
    }
    for (const path of paths) {
      allCalled.add(path);
      if (!specPaths.has(path)) {
        missing.push(`${file}: ${path}`);
      }
    }
  }

  expect(emptyClients).toEqual([]);
  expect(missing).toEqual([]);
  // Floor guards against parser drift (mirrors iOS ContractTests.swift `called.count > 12`).
  expect(allCalled.size).toBeGreaterThanOrEqual(25);
  expect(allCalled.has("/dictation/press")).toBe(true);
  expect(allCalled.has("/dictation/composer")).toBe(true);
  expect(allCalled.has("/turns/latest")).toBe(true);
  expect(allCalled.has("/owner-voice/confirm")).toBe(true);
  expect(allCalled.has("/new-voices/{}/clip")).toBe(true);

  // Also check the OpenAPI-generated routes trimmed in `apps/android/api/build.gradle.kts`.
  const gradle = readFileSync(ANDROID_API_GRADLE, "utf8");
  const phonePathsMatch = /val phonePaths = setOf\(([^)]+)\)/u.exec(gradle);
  expect(phonePathsMatch).not.toBeNull();
  const gradlePaths = [...(phonePathsMatch?.[1] ?? "").matchAll(/"([^"]+)"/gu)]
    .map((m) => m[1] ?? "")
    .filter((p) => p.length > 0);
  expect(gradlePaths.length).toBeGreaterThanOrEqual(2);
  expect(gradlePaths.filter((p) => !specPaths.has(normalizePath(p)))).toEqual(
    []
  );
});

test("android-voice-contract: every Android mirrored voice-server enum matches openapi.json", () => {
  const spec = readSpec();
  const { schemas } = spec.components;

  // 1. HealthMeasurement.kt: `HealthStage` -> `SleepStage`, `HealthKind` -> `Measurement` oneOf `.kind`
  const healthSrc = readKotlin("health/HealthMeasurement.kt");
  expect(wireArgsOf(enumBodyOf(healthSrc, "HealthStage"))).toEqual(
    specEnumValues(schemas, "SleepStage")
  );
  const measurementKinds = (schemas.Measurement?.oneOf ?? [])
    .flatMap((branch) => {
      const refName = branch.$ref?.split("/").at(-1);
      return refName === undefined
        ? []
        : specEnumValues(schemas, refName, ["kind"]);
    })
    .toSorted();
  expect(wireArgsOf(enumBodyOf(healthSrc, "HealthKind"))).toEqual(
    measurementKinds
  );

  // 2. LatestTurnsAPI.kt: `Listening`, `VoiceState`, and `Wordless.Blocker`
  const latestSrc = readKotlin("pendant/LatestTurnsAPI.kt");
  expect(serialNamesOf(enumBodyOf(latestSrc, "LatestTurns.Listening"))).toEqual(
    specEnumValues(schemas, "LatestTurns", ["passages", "voices"])
  );
  expect(
    serialNamesOf(enumBodyOf(latestSrc, "LatestTurns.VoiceState"))
  ).toEqual(
    specEnumValues(schemas, "LatestTurns", [
      "passages",
      "turns",
      "speaker",
      "state",
    ])
  );
  const blockerBlock =
    /override fun deserialize\(decoder: Decoder\): Blocker = when \(decoder\.decodeString\(\)\) \{([\s\S]*?)\}/u.exec(
      latestSrc
    )?.[1] ?? "";
  const blockerValues = [...blockerBlock.matchAll(/"([^"]+)"\s*->/gu)]
    .map((m) => m[1] ?? "")
    .toSorted();
  expect(blockerValues).toEqual(
    specEnumValues(schemas, "LatestTurns", ["wordless", "blockedBy"])
  );

  // 3. OwnerVoiceAPI.kt: `OwnerVoiceStatus.State`, `WakeSeeds.State`, and `confirm` state value
  const ownerVoiceSrc = readKotlin("voice/OwnerVoiceAPI.kt");
  expect(
    serialNamesOf(enumBodyOf(ownerVoiceSrc, "OwnerVoiceStatus.State"))
  ).toEqual(specEnumValues(schemas, "OwnerVoice", ["state"]));
  expect(serialNamesOf(enumBodyOf(ownerVoiceSrc, "WakeSeeds.State"))).toEqual(
    specEnumValues(schemas, "WakeSeeds", ["state"])
  );
  const confirmCheck = /\.state\s*==\s*"([^"]+)"/u.exec(ownerVoiceSrc)?.[1];
  expect(confirmCheck).toBeDefined();
  expect(specEnumValues(schemas, "OwnerVoiceConfirm", ["state"])).toContain(
    confirmCheck ?? ""
  );

  // 4. HeyLifeCheckMode (HeyLifeSession.kt) & WakeCheckMode (HeyLifeWakeGate.kt) -> `Switches.heyLifeCheck`
  const heyLifeCheckSpec = specEnumValues(schemas, "Switches", [
    "heyLifeCheck",
  ]);
  expect(
    wireArgsOf(
      enumBodyOf(readKotlin("spokenask/HeyLifeSession.kt"), "HeyLifeCheckMode")
    )
  ).toEqual(heyLifeCheckSpec);
  expect(
    wireArgsOf(
      enumBodyOf(readKotlin("wake/HeyLifeWakeGate.kt"), "WakeCheckMode")
    )
  ).toEqual(heyLifeCheckSpec);

  // 5. PressAsk.kt: `who` allow-list -> `PressDictationTurns.turns[].who`
  const pressSrc = readKotlin("press/PressAsk.kt");
  const whoMatch = /it\.who\s*!in\s*setOf\(([^)]+)\)/u.exec(pressSrc);
  expect(whoMatch).not.toBeNull();
  const pressWhoValues = [...(whoMatch?.[1] ?? "").matchAll(/"([^"]+)"/gu)]
    .map((m) => m[1] ?? "")
    .toSorted();
  expect(pressWhoValues).toEqual(
    specEnumValues(schemas, "PressDictationTurns", ["turns", "who"])
  );
});

test("android-voice-contract: extractor catches unknown paths and enum parsing catches drift", () => {
  const sample = `
    val u = pairing.server.toHttpUrl().newBuilder()
      .addPathSegment("dictation")
      .addPathSegment("bogus-route")
      .build()
  `;
  expect(extractAndroidVoicePaths(sample)).toEqual(["/dictation/bogus-route"]);
  const withUrlHelper = `
    suspend fun a() = ask(url("confirm"))
    suspend fun direct() = pairing.server.toHttpUrl().newBuilder().addPathSegment("bogus-one").build()
    private fun url(route: String? = null): HttpUrl =
      pairing.server.toHttpUrl().newBuilder().addPathSegment("owner-voice").apply { route?.let(::addPathSegment) }.build()
  `;
  expect(extractAndroidVoicePaths(withUrlHelper)).toEqual([
    "/bogus-one",
    "/owner-voice/confirm",
  ]);
  expect(
    serialNamesOf(`
      @SerialName("ready") Ready,
      @SerialName("stale_case") Stale,
      Unknown,
    `)
  ).toEqual(["ready", "stale_case"]);
});
