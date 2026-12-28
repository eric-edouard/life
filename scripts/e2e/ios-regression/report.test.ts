import { describe, expect, test as it } from "bun:test";
import { readFileSync } from "node:fs";

import { testWorkspace } from "../../shared/test-workspace";
import { writeRegressionReport } from "./report";

describe("regression report", () => {
  it("writes Markdown and HTML reports with differing pictures, masks and app diffs", () => {
    using dir = testWorkspace();
    const { htmlPath, mdPath } = writeRegressionReport({
      appDiffs: [
        {
          after: [1, 2],
          before: [1],
          item: "UIDeviceFamily",
          section: "Info.plist",
        },
      ],
      baseLabel: "origin/main (abc1234)",
      duoNote: "Covered poses: folded, open-sideways, open-upright.",
      headLabel: "def5678 (worktree)",
      notCovered: ["Hardware wake word."],
      outDir: dir.path,
      phoneDeviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro",
      screens: [
        {
          afterRel: "shots/head/flow-thread.png",
          beforeRel: "shots/base/flow-thread.png",
          diffPixels: 42,
          diffRel: "diffs/flow-thread.png",
          equal: false,
          masks: [{ height: 10, reason: "spinner", width: 10, x: 0, y: 0 }],
          maxChannelDelta: 120,
          name: "flow-thread",
          sizeChanged: false,
          totalPixels: 1000,
        },
      ],
      timings: { Total: 12_340 },
    });

    const md = readFileSync(mdPath, "utf8");
    const html = readFileSync(htmlPath, "utf8");
    expect(md).toContain("FAIL (differences found)");
    expect(md).toContain("UIDeviceFamily");
    expect(md).toContain("flow-thread");
    expect(md).toContain("diffs/flow-thread.png");
    expect(md).toContain("spinner");
    expect(md).toContain("Hardware wake word.");
    expect(html).toContain("diffs/flow-thread.png");
    expect(html).toContain("UIDeviceFamily");
  });

  it("labels skipped built-app inspection and reduced Duo coverage as partial in verdict and sections", () => {
    using dir = testWorkspace();
    const { htmlPath, mdPath } = writeRegressionReport({
      appDiffs: [],
      appDiffSkipped: true,
      baseLabel: "origin/main (abc1234)",
      duoNote: "Skipped (--skip-duo).",
      duoReduced: true,
      headLabel: "def5678 (worktree)",
      notCovered: [],
      outDir: dir.path,
      phoneDeviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro",
      screens: [],
      timings: { Total: 1000 },
    });

    const md = readFileSync(mdPath, "utf8");
    const html = readFileSync(htmlPath, "utf8");
    expect(md).toContain(
      "PASS (partial: built-app diff skipped, reduced Duo coverage)"
    );
    expect(md).toContain("SKIPPED (--skip-app-diff)");
    expect(html).toContain("SKIPPED (--skip-app-diff)");
  });
});
