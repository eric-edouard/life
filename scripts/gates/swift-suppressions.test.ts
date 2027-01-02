import { describe, expect, it } from "bun:test";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

const SUPPRESSION = /swiftlint:disable|swift-format-ignore/gu;

/** Each file's switched-off Swift lint or format checks, counted exactly: the list only shrinks (baselines.ts). */
const SWIFT_SUPPRESSIONS: Record<string, number> = {
  "apps/ios/LifeUI/Design/LifeIcons.swift": 1,
};

const suppressionsOf = (
  files: Record<string, string>
): Record<string, number> =>
  Object.fromEntries(
    Object.entries(files).flatMap(
      ([file, text]: [string, string]): [string, number][] => {
        const count = text.match(SUPPRESSION)?.length ?? 0;
        return count > 0 ? [[file, count]] : [];
      }
    )
  );

describe("swift suppressions", (): void => {
  it("swift-suppressions-ratchet: a new swiftlint:disable or swift-format-ignore fails", async (): Promise<void> => {
    expect(
      suppressionsOf({
        "a.swift":
          "// swiftlint:disable:next force_try\n// swift-format-ignore\nlet a = 1",
        "b.swift": "let b = 2",
      })
    ).toStrictEqual({ "a.swift": 2 });
    const entries = await Promise.all(
      repoFiles(LIFE_CODE_DIR, ["apps"], [".swift"]).map(
        async (file: string): Promise<[string, string]> => [
          file,
          await Bun.file(`${LIFE_CODE_DIR}/${file}`).text(),
        ]
      )
    );
    expect(suppressionsOf(Object.fromEntries(entries))).toStrictEqual(
      SWIFT_SUPPRESSIONS
    );
  });
});
