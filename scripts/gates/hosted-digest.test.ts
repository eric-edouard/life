import { describe, expect, test as it } from "bun:test";
import { join } from "node:path";

import { gitOut } from "@life/server/src/core/git";

import { testWorkspace } from "../shared/test-workspace";
import type { TreeEntry } from "./hosted-digest";
import {
  digestEntriesForGroup,
  doesAffectHostedGroup,
  readHostedGroupDigests,
} from "./hosted-digest";

const SAMPLE_ENTRIES: TreeEntry[] = [
  { blob: "1111", path: "package.json" },
  { blob: "2222", path: "apps/server/src/memory/store.ts" },
  { blob: "3333", path: "apps/ios/Life/Views/Button.swift" },
  { blob: "4444", path: "apps/voice-server/src/index.ts" },
  { blob: "5555", path: "fixtures/wire.json" },
  { blob: "6666", path: "plan/2026-12-16-ci-speed.md" },
];

const withBlob = (
  entries: TreeEntry[],
  path: string,
  blob: string
): TreeEntry[] =>
  entries.map((entry) => (entry.path === path ? { ...entry, blob } : entry));

describe("hosted group input predicates", () => {
  it("isolates Swift UI edits from application and voice digests", () => {
    expect(
      doesAffectHostedGroup("apple", "apps/ios/Life/Views/Button.swift")
    ).toBe(true);
    expect(
      doesAffectHostedGroup("application", "apps/ios/Life/Views/Button.swift")
    ).toBe(false);
    expect(
      doesAffectHostedGroup("voice", "apps/ios/Life/Views/Button.swift")
    ).toBe(false);
  });

  it("includes shared root config, wire fixtures, and core/ in all affected groups", () => {
    expect(doesAffectHostedGroup("application", "package.json")).toBe(true);
    expect(doesAffectHostedGroup("apple", "package.json")).toBe(true);
    expect(doesAffectHostedGroup("voice", "package.json")).toBe(true);
    expect(doesAffectHostedGroup("apple", "fixtures/wire.json")).toBe(true);
    expect(doesAffectHostedGroup("application", "fixtures/wire.json")).toBe(
      true
    );
    expect(doesAffectHostedGroup("voice", "fixtures/wire.json")).toBe(true);
    expect(
      doesAffectHostedGroup("voice", "apps/server/src/core/clock.ts")
    ).toBe(true);
  });
});

describe("hosted group digest stability", () => {
  it("keeps application digest identical across a follow-up SwiftUI button fix", () => {
    const afterUiFix = withBlob(
      SAMPLE_ENTRIES,
      "apps/ios/Life/Views/Button.swift",
      "9999"
    );
    expect(digestEntriesForGroup("application", afterUiFix)).toBe(
      digestEntriesForGroup("application", SAMPLE_ENTRIES)
    );
    expect(digestEntriesForGroup("voice", afterUiFix)).toBe(
      digestEntriesForGroup("voice", SAMPLE_ENTRIES)
    );
    expect(digestEntriesForGroup("apple", afterUiFix)).not.toBe(
      digestEntriesForGroup("apple", SAMPLE_ENTRIES)
    );
  });

  it("invalidates Apple proof for Swift tooling and direct server reads", () => {
    const path = "apps/server/src/core/engine.ts";
    const reads = new Set([path]);
    for (const input of [
      path,
      "scripts/gates/periphery-baseline.json",
      "scripts/packaging/app.ts",
      "scripts/gates/swiftlint-baseline.json",
    ]) {
      const after = [...SAMPLE_ENTRIES, { blob: "9999", path: input }];
      expect(digestEntriesForGroup("apple", after, reads)).not.toBe(
        digestEntriesForGroup("apple", SAMPLE_ENTRIES, reads)
      );
    }
    const server = withBlob(
      SAMPLE_ENTRIES,
      "apps/server/src/memory/store.ts",
      "9999"
    );
    expect(digestEntriesForGroup("apple", server, reads)).toBe(
      digestEntriesForGroup("apple", SAMPLE_ENTRIES, reads)
    );
  });

  it("busts all group digests when package.json or fixtures change", () => {
    const afterPkg = withBlob(SAMPLE_ENTRIES, "package.json", "aaaa");
    const afterWire = withBlob(SAMPLE_ENTRIES, "fixtures/wire.json", "bbbb");
    for (const group of ["application", "voice", "apple"] as const) {
      expect(digestEntriesForGroup(group, afterPkg)).not.toBe(
        digestEntriesForGroup(group, SAMPLE_ENTRIES)
      );
      expect(digestEntriesForGroup(group, afterWire)).not.toBe(
        digestEntriesForGroup(group, SAMPLE_ENTRIES)
      );
    }
  });
});

describe("swift proof inputs at the requested revision", () => {
  it("tracks Mac and Kit source reads, lint helpers and rule fixtures across rebases", async () => {
    using repo = testWorkspace();
    gitOut(repo.path, ["init", "-q"]);
    const kit = "apps/ios/Kit/Tests/ContractTests/Source.swift";
    const mac = "apps/mac/Tests/AppTests/Source.swift";
    await Bun.write(
      join(repo.path, kit),
      '"server/src/core/model-selection.ts" "core/engine.ts"'
    );
    await Bun.write(
      join(repo.path, mac),
      '"connector/oauth.ts" "setup/init.ts"'
    );
    const inputs = [
      "apps/server/src/core/model-selection.ts",
      "apps/server/src/core/engine.ts",
      "apps/server/src/host/connector/oauth.ts",
      "apps/server/src/host/setup/init.ts",
      "scripts/gates/baselines.ts",
      "rules/swift-tests/example.yml",
    ];
    const other = "apps/server/src/memory/store.ts";
    await Promise.all(
      [...inputs, other].map((file) =>
        Bun.write(join(repo.path, file), "before")
      )
    );
    const tree = (): string => gitOut(repo.path, ["write-tree"]);
    gitOut(repo.path, ["add", "."]);
    const original = tree();
    const before = readHostedGroupDigests(repo.path, original)?.apple;
    expect(before).toBeTruthy();
    for (const file of inputs) {
      gitOut(repo.path, ["update-index", "--force-remove", file]);
      const after = readHostedGroupDigests(repo.path, tree());
      expect(after?.apple).toBeTruthy();
      expect(after?.apple).not.toBe(before);
      gitOut(repo.path, ["add", file]);
    }
    gitOut(repo.path, ["update-index", "--force-remove", other]);
    expect(readHostedGroupDigests(repo.path, tree())?.apple).toBe(before);
    await Bun.write(join(repo.path, mac), "");
    expect(readHostedGroupDigests(repo.path, original)?.apple).toBe(before);
  });
});
