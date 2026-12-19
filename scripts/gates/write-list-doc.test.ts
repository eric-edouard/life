import { describe, expect, it } from "bun:test";
import { join } from "node:path";

import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { CONNECTOR_TOOLS } from "@life/server/src/host/http/mcp";

// The connector's writes are one declared list equal to the documented one (`connector.server.write-allowlist`): every
// registered tool whose `access` is not `read` is named in `acts-and-sends.md`'s "The connector" list, and every tool
// name that list gives is registered.

const DOC = join(LIFE_CODE_DIR, ".claude/rules/acts-and-sends.md");
const TOOL_NAME = /`(?<name>[a-z]+(?:_[a-z]+)+)`/gu;
const SECTION = /^## The connector\n(?<body>[\s\S]*?)(?=^## |(?![\s\S]))/mu;

/** The tool names `doc`'s connector section gives. */
const namedOf = (doc: string): Set<string> =>
  new Set(
    [...(SECTION.exec(doc)?.groups?.body ?? "").matchAll(TOOL_NAME)].map(
      (m) => m.groups?.name ?? ""
    )
  );

/** What breaks the one list: a registered write the doc leaves out, or a name it gives that no tool has. */
const driftOf = (
  tools: readonly { access: string; name: string }[],
  named: Set<string>
): string[] => {
  const registered = new Set(tools.map((t) => t.name));
  return [
    ...tools
      .filter((t) => t.access !== "read" && !named.has(t.name))
      .map((t) => `undocumented write: ${t.name}`),
    ...[...named]
      .filter((n) => !registered.has(n))
      .map((n) => `no such tool: ${n}`),
  ];
};

describe("the connector's writes", () => {
  it("write-list-doc: the registry's writes are the documented list", async () => {
    const named = namedOf(await Bun.file(DOC).text());
    expect(driftOf(CONNECTOR_TOOLS, named)).toStrictEqual([]);
    // Rejecting fixtures: a write added with no doc line; a doc list missing `save_owner_words_to_memory`.
    expect(
      driftOf(
        [...CONNECTOR_TOOLS, { access: "write", name: "change_x" }],
        named
      )
    ).toStrictEqual(["undocumented write: change_x"]);
    const short = new Set(
      [...named].filter((n) => n !== "save_owner_words_to_memory")
    );
    expect(driftOf(CONNECTOR_TOOLS, short)).toStrictEqual([
      "undocumented write: save_owner_words_to_memory",
    ]);
  });
});
