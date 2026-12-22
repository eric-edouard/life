// The source-level parity in LifesEnumsTests, without a Swift compiler; decoding tests still run on Swift changes.
import { describe, expect, it } from "bun:test";
import { readFile } from "node:fs/promises";

import { AUTOMATION_LEVELS } from "../../apps/server/src/wire/settings/automation-level";

const SOURCE_PATTERN = /"(?<capture1>[a-zA-Z_ ]+)"/gu;
const SOURCE_PATTERN_2 = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"/gu;
const SOURCE_PATTERN_3 = /[^\n]/gu;
const ENUM_STRUCT_CLASS_PATTERN =
  /\b(?<capture1>enum|struct|class|extension)\s+(?<capture2>[\w.]+)[^{}]*\{|[{}]/gu;
const SOURCE_PATTERN_4 = /,\s*\n\s+/gu;
const CASE_PATTERN = /(?:^|\n)\s*case (?<capture1>[^\n{}]+)/gu;
const SOURCE_PATTERN_5 =
  /^\s*`?(?<capture1>\w+)`?(?:\s*=\s*"(?<capture2>[^"]+)")?\s*$/u;
const STATE_PATTERN_2 = /state(?: =|:) "(?<capture1>[a-z_]+)"/gu;
const KIND_LITERAL_PATTERN = /kind: z\.literal\("(?<capture1>[a-z]+)"\)/gu;
const AGENTSTATUS_PATTERN = /export type AgentStatus = (?<capture1>[^;]*);/u;
const LABELS_PATTERN = /const LABELS = \{(?<capture1>.*?)\};/su;
const SOURCE_PATTERN_7 = /(?<capture1>\w+):/gu;
const SOURCE_PATTERN_8 = /\bby: "(?<capture1>[a-z]+)";/gu;
const CHANGES_PATTERN = /changes: \[(?<capture1>[^\]]*)\]/gu;
const SOURCE_PATTERN_9 = /"(?<capture1>[a-zA-Z]+)"/gu;
const KIND_PATTERN_2 = /kind: "(?<capture1>[a-zA-Z_]+)"/gu;
const CONTROLOF_PATTERN = /export function controlOf(?<capture1>.*?)\n}\n/s;
const SOURCE_PATTERN_10 = /"(?<capture1>[a-z]+)"/gu;
const STATIC_LET_HEADING_PATTERN = /static let heading = "(?<capture1>[^"]+)"/u;
const SETUP_INTERVIEW_PATTERN = /SETUP_INTERVIEW = "(?<capture1>[^"]*)"/u;
const STATIC_LET_SETUPINTERVIEWTAB_PATTERN =
  /static let setupInterviewTab = "(?<capture1>[^"]+)"/u;
const CATALOG_PATTERN = /const CATALOG = (?<capture1>\d+)/u;
const STATIC_LET_CATALOG_PATTERN = /static let catalog = (?<capture1>\d+)/u;

const TIMELINE_STATES = /state: z\s*\.enum\(\[(?<capture1>[^\]]*)\]/u;
const TIMELINE_STRETCHES = /stretch: z\s*\.enum\(\[(?<capture1>[^\]]*)\]/u;
const FAILURE_ACTIONS = /FAILURE_ACTIONS = \[(?<capture1>[^\]]*)\]/u;
const AI_OVERVIEW_SOURCES = /AI_OVERVIEW_SOURCES = \[(?<capture1>[^\]]*)\]/u;
const AI_OVERVIEW_SWITCH_STATUSES =
  /AI_OVERVIEW_SWITCH_STATUSES = \[(?<capture1>[^\]]*)\]/u;

const PLAN_UNAVAILABLE = /unavailable: z\.enum\(\[(?<capture1>[^\]]*)\]/u;
const PLAN_WINDOW_KINDS = /kind: z\.enum\(\[(?<capture1>[^\]]*)\]/u;
const AI_ACCOUNT_RESULTS = /result: (?<capture1>"done"[^;]*);/u;
const YESTERDAY_RESULTS = /result: (?<capture1>"held"[^;]*);/u;

const SWIFT_PARITY_TEST =
  "apps/ios/Kit/Tests/LifeConnectorTests/LifesEnumsTests.swift";
const SERVER_READ = /"(?<file>[^"\n]+\.ts)"/gu;
const swiftAssertions = await readFile(SWIFT_PARITY_TEST, "utf8");
const swiftFiles = await Array.fromAsync(
  new Bun.Glob("apps/ios/LifeWire/Sources/**/*.swift").scan()
);
const serverFiles = [...swiftAssertions.matchAll(SERVER_READ)].map(
  (match: RegExpExecArray): string =>
    `apps/server/src/${(match.groups?.file ?? "").replace("server/src/", "")}`
);
const texts = new Map(
  await Promise.all(
    [...new Set([...swiftFiles, ...serverFiles])].map(
      async (file: string): Promise<[string, string]> => [
        file,
        await readFile(file, "utf8"),
      ]
    )
  )
);
const readText = (file: string): string => {
  if (file === SWIFT_PARITY_TEST) {
    return swiftAssertions;
  }
  const text = texts.get(file);
  if (text === undefined) {
    throw new Error(`Unlisted Swift parity read: ${file}`);
  }
  return text;
};

const server = (file: string): string => readText(`apps/server/src/${file}`);
const words = (text: string, pattern: RegExp = SOURCE_PATTERN): Set<string> =>
  new Set(
    [...text.matchAll(pattern)].map((m: RegExpExecArray): string => m[1] ?? "")
  );
const quoted = (file: string, pattern: RegExp): Set<string> => {
  const found = pattern.exec(server(file));
  if (!found) {
    throw new Error(`${file}: missing ${pattern}`);
  }
  return words(found[1] ?? "");
};

const rawSwiftCasesOf = (body: string): Set<string> => {
  const values = new Set<string>();
  const declarations = body
    .replace(SOURCE_PATTERN_4, ", ")
    .matchAll(CASE_PATTERN);
  for (const cases of declarations) {
    const entries = (cases[1] ?? "").split(",");
    for (const entry of entries) {
      const raw = SOURCE_PATTERN_5.exec(entry);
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
  const masked = text.replace(SOURCE_PATTERN_2, (part: string): string =>
    part.replace(SOURCE_PATTERN_3, " ")
  );
  const stack: SwiftScope[] = [];
  const enums = new Map<string, Set<string>>();
  for (const match of masked.matchAll(ENUM_STRUCT_CLASS_PATTERN)) {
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

const enums = new Map<string, Set<string>>();
for (const file of swiftFiles) {
  const declaredEnums = swiftEnumCasesOf(readText(file));
  for (const [name, cases] of declaredEnums) {
    enums.set(name, cases);
  }
}
const client = (name: string): Set<string> => {
  const cases = enums.get(name);
  if (cases === undefined || cases.size === 0) {
    throw new Error(`Swift enum ${name} has no parsed cases`);
  }
  return cases;
};
interface EnumParity {
  client: string;
  expected: Set<string>;
  isSubset: boolean;
}
const CLIENT_TYPE = /client\((?<client>[\w.]+)\.self\)/gu;
const QUOTED_SOURCE =
  /quoted\(\s*"(?<file>[^"]+)",\s*\/(?<pattern>(?:\\.|[^/])*)\/\s*\)/gu;
const SET_CHANGE = /\.(?<operation>union|subtracting)\(\[(?<words>.*?)\]\)/gsu;
const DOT_ALL = /^\(\?s\)/u;

const readQuotedWords = (match: RegExpExecArray): Set<string> => {
  const file = match.groups?.file ?? "";
  const pattern = match.groups?.pattern ?? "";
  return quoted(
    file,
    new RegExp(
      pattern.replace(DOT_ALL, ""),
      pattern.startsWith("(?s)") ? "s" : ""
    )
  );
};

const readExpectedEnum = (
  expression: string,
  matches: RegExpExecArray[]
): Set<string> => {
  let expected = new Set(
    matches.flatMap((match: RegExpExecArray): string[] => [
      ...readQuotedWords(match),
    ])
  );
  for (const change of expression.matchAll(SET_CHANGE)) {
    const values = words(change.groups?.words ?? "");
    expected =
      change.groups?.operation === "union"
        ? expected.union(values)
        : expected.difference(values);
  }
  return expected;
};

const readEnumAssertions = (source: string): EnumParity[] => {
  const assertions: EnumParity[] = [];
  for (const match of source.matchAll(CLIENT_TYPE)) {
    const expression = source.slice(
      source.lastIndexOf("#expect(", match.index),
      match.index
    );
    const matches = [...expression.matchAll(QUOTED_SOURCE)];
    if (matches.length > 0) {
      assertions.push({
        client: match.groups?.client ?? "",
        expected: readExpectedEnum(expression, matches),
        isSubset: expression.includes("isSubset"),
      });
    }
  }
  return assertions;
};

describe("swift enum parity", (): void => {
  const assertions = readEnumAssertions(swiftAssertions);
  it("includes the line-wrapped agent service assertion", (): void => {
    expect(assertions.map((item: EnumParity): string => item.client)).toContain(
      "RegisteredAgents.AgentServiceState"
    );
  });
  for (const parity of assertions) {
    it(`swift enum: ${parity.client}`, (): void => {
      const actual = client(parity.client);
      expect(
        parity.isSubset
          ? parity.expected.isSubsetOf(actual)
          : parity.expected.symmetricDifference(actual).size === 0
      ).toBe(true);
    });
  }
});
const states = (file: string): Set<string> =>
  words(server(file), STATE_PATTERN_2);
const changes = [
  ...["host/messaging/chat-sync.ts", "host/messaging/chat-changes.ts"]
    .map(server)
    .join("")
    .matchAll(CHANGES_PATTERN),
].flatMap((m: RegExpExecArray): string[] => [
  ...words(m[1] ?? "", SOURCE_PATTERN_9),
]);
const controls =
  CONTROLOF_PATTERN.exec(server("wire/settings/setting-definitions.ts"))?.[1] ??
  "";
const kinds = words(
  controls
    .split("\n")
    .filter((line: string): boolean => line.includes("kind"))
    .join("\n"),
  SOURCE_PATTERN_10
);
const settings = readText(
  "apps/ios/LifeWire/Sources/LifeWire/Models/SettingsView.swift"
);
const constant = (file: string, pattern: RegExp): string => {
  const value = pattern.exec(readText(file))?.[1];
  if (value === undefined) {
    throw new Error(`${file}: missing ${pattern}`);
  }
  return value;
};
describe("swift-enum-parity: computed wire 1", (): void => {
  it("swift-enum-parity: computed wire 1", (): void => {
    expect(states("host/owner-requests/answer-result-view.ts")).toStrictEqual(
      client("AnswerResult.SendState")
    );
  });
});
describe("swift-enum-parity: computed wire 2", (): void => {
  it("swift-enum-parity: computed wire 2", (): void => {
    expect(states("host/agents/change-registered-agent.ts")).toStrictEqual(
      client("AgentChangeResult.State")
    );
  });
});
describe("swift-enum-parity: computed wire 3", (): void => {
  it("swift-enum-parity: computed wire 3", (): void => {
    expect(
      words(server("memory/asks/needs.ts"), KIND_LITERAL_PATTERN)
    ).toStrictEqual(client("RequestForOwner.Need.Kind"));
  });
});
describe("swift-enum-parity: computed wire 4", (): void => {
  it("swift-enum-parity: computed wire 4", (): void => {
    expect(
      quoted("core/agent-lifecycle.ts", AGENTSTATUS_PATTERN)
        .difference(new Set(["active"]))
        .union(new Set(["running", "waiting"]))
    ).toStrictEqual(client("AgentStatus"));
  });
});
describe("swift-enum-parity: computed wire 5", (): void => {
  it("swift-enum-parity: computed wire 5", (): void => {
    expect(
      words(
        LABELS_PATTERN.exec(server("memory/people/details.ts"))?.[1] ?? "",
        SOURCE_PATTERN_7
      )
    ).toStrictEqual(client("PersonNow.Detail.Kind"));
  });
});
describe("swift-enum-parity: computed wire 6", (): void => {
  it("swift-enum-parity: computed wire 6", (): void => {
    expect(
      words(server("host/messaging/chat-list.ts"), SOURCE_PATTERN_8)
    ).toStrictEqual(client("ChatDraftBy"));
  });
});
describe("swift-enum-parity: computed wire 7", (): void => {
  it("swift-enum-parity: computed wire 7", (): void => {
    expect(new Set(changes)).toStrictEqual(client("ChatChanged.Change"));
  });
});
describe("swift-enum-parity: computed wire 8", (): void => {
  it("swift-enum-parity: computed wire 8", (): void => {
    expect(
      words(server("wire/main-session-wire.ts"), KIND_PATTERN_2)
    ).toStrictEqual(
      new Set([
        "reply",
        "thinking",
        "words",
        "reaction",
        "block_loading",
        "block",
        "answer",
        "error",
        "step",
        "done",
        "requestForOwner",
        "fix",
        "agent",
        "setting",
        "status",
        "face_id",
      ])
    );
  });
});
describe("swift-enum-parity: computed wire 9", (): void => {
  it("swift-enum-parity: computed wire 9", (): void => {
    expect(kinds.size).toBe(9);
  });
});
describe("swift-enum-parity: computed wire 10", (): void => {
  it("swift-enum-parity: computed wire 10", (): void => {
    for (const kind of kinds) {
      expect(settings).toContain(`case "${kind}":`);
    }
  });
});
describe("swift-enum-parity: computed wire 14", (): void => {
  it("swift-enum-parity: computed wire 14", (): void => {
    expect(server("memory/units/unit-lines.ts")).toContain(
      `const HEADER = "${constant("apps/ios/LifeWire/Sources/LifeWire/Models/LifeLinkRead.swift", STATIC_LET_HEADING_PATTERN)}";`
    );
  });
});
describe("swift-enum-parity: computed wire 15", (): void => {
  it("swift-enum-parity: computed wire 15", (): void => {
    expect(
      SETUP_INTERVIEW_PATTERN.exec(
        server("agent-service/main-session/main-session-prompt.ts")
      )?.[1]
    ).toBe(
      constant(
        "apps/ios/LifeWire/Sources/LifeWire/Onboarding.swift",
        STATIC_LET_SETUPINTERVIEWTAB_PATTERN
      )
    );
  });
});
describe("swift-enum-parity: computed wire 16", (): void => {
  it("swift-enum-parity: computed wire 16", (): void => {
    expect(CATALOG_PATTERN.exec(server("wire/answer-blocks.ts"))?.[1]).toBe(
      constant(
        "apps/ios/LifeWire/Sources/LifeWire/Thread/AnswerBlocks.swift",
        STATIC_LET_CATALOG_PATTERN
      )
    );
  });
});

describe("swift-enum-parity: computed wire 17", (): void => {
  it("swift-enum-parity: computed wire 17", (): void => {
    expect(quoted("wire/answer-blocks.ts", TIMELINE_STATES)).toStrictEqual(
      client("LifeBlock.Timeline.State")
    );
    expect(quoted("wire/answer-blocks.ts", TIMELINE_STRETCHES)).toStrictEqual(
      client("LifeBlock.Timeline.Stretch")
    );
  });
});

describe("swift-enum-parity: ai accounts overview and refusal actions", (): void => {
  it("swift-enum-parity: ai accounts overview and refusal actions", (): void => {
    expect(quoted("wire/main-session-wire.ts", FAILURE_ACTIONS)).toStrictEqual(
      client("MainSessionFailureAction")
    );
    expect(
      quoted("host/settings/ai-accounts-overview.ts", AI_OVERVIEW_SOURCES)
    ).toStrictEqual(client("AIAccountsOverview.Source"));
    expect(
      quoted(
        "host/settings/ai-accounts-overview.ts",
        AI_OVERVIEW_SWITCH_STATUSES
      )
    ).toStrictEqual(client("AIAccountsOverview.SwitchStatus"));
    expect(
      quoted("agent-service-reads/agent-choices.ts", PLAN_UNAVAILABLE)
    ).toStrictEqual(client("AccountPlanUsage.Unavailable"));
    expect(
      quoted("agent-service-reads/agent-choices.ts", PLAN_WINDOW_KINDS)
    ).toStrictEqual(client("AccountPlanUsage.Window.Kind"));
    expect(
      quoted(
        "host/owner-requests/yesterday-notifications.ts",
        YESTERDAY_RESULTS
      )
    ).toStrictEqual(client("YesterdayNotifications.Notification.Result"));
    expect(
      quoted("host/http/tools/ai-account-tools.ts", AI_ACCOUNT_RESULTS)
    ).toStrictEqual(client("AIAccountChanged.Result"));
    expect(
      new Set([...AUTOMATION_LEVELS.map((l) => l.id), "custom"])
    ).toStrictEqual(client("Automation.Level"));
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

describe("swift parity assertions cannot change without updating the bun port", (): void => {
  it("swift parity assertions cannot change without updating the Bun port", (): void => {
    const source = readText(
      "apps/ios/Kit/Tests/LifeConnectorTests/LifesEnumsTests.swift"
    );
    expect(new Bun.CryptoHasher("sha256").update(source).digest("hex")).toBe(
      "027cd62161c1efe7b21c16ddc65f2add152c490a59825dd1185ba0e4d478bbce"
    );
  });
});
