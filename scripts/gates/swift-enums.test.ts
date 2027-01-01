// Every enum his phone decodes from Life against the words the server's code writes, without a Swift compiler: the
// fixture a server test emits (`apps/server/src/agent-service/server-enums.test.ts`), which Kit's `LifesEnumsTests`
// reads too, decoding with the compiled enums.
import { describe, expect, it } from "bun:test";
import { readFile } from "node:fs/promises";

import serverEnums from "../../fixtures/wire/life/server_enums.json";

const COMMENT_OR_STRING = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"/gu;
const NOT_NEWLINE = /[^\n]/gu;
const SCOPE_PATTERN =
  /\b(?<capture1>enum|struct|class|extension)\s+(?<capture2>[\w.]+)[^{}]*\{|[{}]/gu;
const WRAPPED_CASE = /,\s*\n\s+/gu;
const CASE_PATTERN = /(?:^|\n)\s*case (?<capture1>[^\n{}]+)/gu;
const CASE_ENTRY =
  /^\s*`?(?<capture1>\w+)`?(?:\s*=\s*"(?<capture2>[^"]+)")?\s*$/u;

interface ServerEnums {
  constants: Record<string, number | string>;
  enums: Record<string, string[]>;
  sessionKinds: string[];
}
const fixture: ServerEnums = serverEnums;

/** What a phone enum holds that the server never sends. */
const PHONE_ONLY: Record<string, string[]> = {
  // The server always sends `life`; `owner` stays on the phone until `by` goes.
  Author: ["owner"],
  // The phone's own, while `answer_request_for_owner` runs (its live step).
  "RequestForOwner.DoneSeen.State": ["looking"],
};
/** Drawn by its own decoder, with a value beside each kind: checked below. */
const DECODED_BY_HAND = "SettingControl";

const rawSwiftCasesOf = (body: string): Set<string> => {
  const values = new Set<string>();
  const declarations = body.replace(WRAPPED_CASE, ", ").matchAll(CASE_PATTERN);
  for (const cases of declarations) {
    const entries = (cases[1] ?? "").split(",");
    for (const entry of entries) {
      const raw = CASE_ENTRY.exec(entry);
      if (raw && raw[1] !== "unknown") {
        values.add(raw[2] ?? raw[1] ?? "");
      }
    }
  }
  return values;
};

interface SwiftScope {
  kind: string;
  name: string;
  start: number;
}
const closeSwiftScope = (
  text: string,
  match: RegExpExecArray,
  stack: SwiftScope[],
  collectedEnums: Map<string, Set<string>>
): void => {
  const scope = stack.pop();
  if (scope?.kind !== "enum") {
    return;
  }
  collectedEnums.set(
    [
      ...stack.map((s: SwiftScope): string => s.name).filter(Boolean),
      scope.name,
    ].join("."),
    rawSwiftCasesOf(text.slice(scope.start, match.index))
  );
};

/** Named scopes keep similarly named nested enums distinct; method bodies cannot contribute cases. */
const swiftEnumCasesOf = (text: string): Map<string, Set<string>> => {
  const masked = text.replace(COMMENT_OR_STRING, (part: string): string =>
    part.replace(NOT_NEWLINE, " ")
  );
  const stack: SwiftScope[] = [];
  const enums = new Map<string, Set<string>>();
  for (const match of masked.matchAll(SCOPE_PATTERN)) {
    if (match[0] === "}") {
      closeSwiftScope(text, match, stack, enums);
    } else {
      stack.push({
        name: match[2] ?? "",
        kind: match[1] ?? "",
        start: match.index + match[0].length,
      });
    }
  }
  return enums;
};

const swift = await Promise.all(
  (
    await Array.fromAsync(
      new Bun.Glob("apps/ios/LifeWire/Sources/**/*.swift").scan()
    )
  ).map((file: string): Promise<string> => readFile(file, "utf8"))
);
const phoneEnums = new Map(
  swift.flatMap((text: string): [string, Set<string>][] => [
    ...swiftEnumCasesOf(text),
  ])
);

/** How a phone enum differs from the words the server sends it; none when they are the same. Pure. */
const mismatchOf = (
  phone: ReadonlySet<string> | undefined,
  sent: readonly string[],
  phoneOnly: readonly string[] = []
): string[] => {
  if (phone === undefined || phone.size === 0) {
    return ["no such enum on the phone"];
  }
  const server = new Set([...sent, ...phoneOnly]);
  // `unknown` is every phone enum's word for one it doesn't know.
  server.delete("unknown");
  return [
    ...[...server.difference(phone)].map((v) => `the phone misses "${v}"`),
    ...[...phone.difference(server)].map(
      (v) => `the server never sends "${v}"`
    ),
  ];
};

describe("swift enum parity", (): void => {
  for (const [name, sent] of Object.entries(fixture.enums)) {
    if (name === DECODED_BY_HAND) {
      continue;
    }
    it(`swift enum: ${name}`, (): void => {
      expect(
        mismatchOf(phoneEnums.get(name), sent, PHONE_ONLY[name])
      ).toStrictEqual([]);
    });
  }

  it("swift enum: every setting control has its decoder case", (): void => {
    const kinds = fixture.enums[DECODED_BY_HAND] ?? [];
    expect(kinds).toHaveLength(10);
    const decoder = swift.find((text: string): boolean =>
      text.includes(`enum ${DECODED_BY_HAND}`)
    );
    expect(
      kinds.filter((kind) => decoder?.includes(`case "${kind}":`) !== true)
    ).toStrictEqual([]);
  });

  it("swift enum: the kinds Ask Life's session sends", (): void => {
    expect(fixture.sessionKinds).toStrictEqual([
      "agent",
      "answer",
      "block",
      "block_delta",
      "block_loading",
      "compacting",
      "done",
      "error",
      "face_id",
      "fix",
      "liveVoice",
      "reaction",
      "reply",
      "requestForOwner",
      "setting",
      "status",
      "step",
      "thinking",
      "words",
    ]);
  });

  it("swift enum: the phone's constants are the server's", (): void => {
    for (const [name, value] of Object.entries(fixture.constants)) {
      const declared = `static let ${name.split(".").at(-1)} = ${JSON.stringify(value)}`;
      expect(
        swift.some((text: string): boolean => text.includes(declared)),
        declared
      ).toBe(true);
    }
  });

  it("swift enum: a value either side lacks is named", (): void => {
    const phone = new Set(["done", "looking"]);
    expect(mismatchOf(phone, ["done", "unknown"], ["looking"])).toStrictEqual(
      []
    );
    expect(mismatchOf(phone, ["done", "held"])).toStrictEqual([
      'the phone misses "held"',
      'the server never sends "looking"',
    ]);
    expect(mismatchOf(undefined, ["done"])).toStrictEqual([
      "no such enum on the phone",
    ]);
  });
});

describe("swift case reader distinguishes nested scopes, raw strings and switch bodies", (): void => {
  it("swift case reader distinguishes nested scopes, raw strings and switch bodies", (): void => {
    const cases = swiftEnumCasesOf(
      `struct A {\n enum State: String {\n case pending, done\n case handedOver = "handed_over"\n case unknown\n var title: String { switch self { case .done: "x"; default: "y" } }\n }\n}`
    );
    expect(cases.get("A.State")).toStrictEqual(
      new Set(["pending", "done", "handed_over"])
    );
  });
});
