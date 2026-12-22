import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  listArtifactDrafts,
  readArtifactPreferences,
  readArtifactRevision,
  removeArtifactDraft,
  saveArtifactDraft,
  updateArtifactPreferences,
} from "./artifact-store";

const tempDirs: string[] = [];
const makeTempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-artifacts-test-"));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { force: true, recursive: true });
    }
  }
});

describe("artifact-store: immutable revisions, tampering checks, preservation and cleanup", () => {
  test("saves immutable revisions, verifies digests on read and detects on-disk tampering", () => {
    const baseDir = makeTempDir();
    const first = saveArtifactDraft(
      {
        format: "markdown",
        source: "# Draft v1\n\nInitial version.",
        title: "Draft v1",
      },
      { baseDir }
    );
    const second = saveArtifactDraft(
      {
        artifactId: first.manifest.artifactId,
        format: "markdown",
        source: "# Draft v2\n\nUpdated version.",
        title: "Draft v2",
      },
      { baseDir }
    );

    expect(second.manifest.artifactId).toBe(first.manifest.artifactId);
    expect(second.manifest.revisionId).not.toBe(first.manifest.revisionId);

    const readV1 = readArtifactRevision(
      first.manifest.artifactId,
      first.manifest.revisionId,
      baseDir
    );
    const readV2 = readArtifactRevision(
      second.manifest.artifactId,
      second.manifest.revisionId,
      baseDir
    );
    expect(readV1.ok).toBe(true);
    expect(readV2.ok).toBe(true);
    expect(readV1.ok ? readV1.revision.documentHtml : "").toContain(
      "Initial version."
    );
    expect(readV2.ok ? readV2.revision.documentHtml : "").toContain(
      "Updated version."
    );

    // Tamper with v2 wrapper on disk: reader must fail closed.
    const wrapperPath = join(
      baseDir,
      "drafts",
      second.manifest.artifactId,
      "revisions",
      second.manifest.revisionId,
      "wrapper.html"
    );
    writeFileSync(wrapperPath, "<html>tampered</html>", "utf8");
    expect(
      readArtifactRevision(
        second.manifest.artifactId,
        second.manifest.revisionId,
        baseDir
      )
    ).toEqual({ ok: false, reason: "integrity_mismatch" });

    // Path traversal or unknown ids return not_found.
    expect(
      readArtifactRevision("../etc", "rev_0123456789abcdef", baseDir)
    ).toEqual({
      ok: false,
      reason: "not_found",
    });

    // Explicit removal removes the draft cleanly.
    expect(removeArtifactDraft(first.manifest.artifactId, baseDir)).toBe(true);
    expect(listArtifactDrafts(baseDir)).toEqual([]);
  });

  test("preserves all earlier revisions and all drafts with no silent auto-eviction or arbitrary count ceiling", () => {
    const baseDir = makeTempDir();
    const first = saveArtifactDraft(
      { format: "markdown", source: "rev-0", title: "Long-lived Draft" },
      { baseDir }
    );
    const revisionIds = [first.manifest.revisionId];
    for (let i = 1; i < 20; i += 1) {
      const next = saveArtifactDraft(
        {
          artifactId: first.manifest.artifactId,
          format: "markdown",
          source: `rev-${i}`,
          title: "Long-lived Draft",
        },
        { baseDir }
      );
      revisionIds.push(next.manifest.revisionId);
    }

    // Every single historical revision (including rev-0) stays intact and readable.
    for (const [i, revisionId] of revisionIds.entries()) {
      const read = readArtifactRevision(
        first.manifest.artifactId,
        revisionId,
        baseDir
      );
      expect(read.ok).toBe(true);
      expect(read.ok ? read.revision.documentHtml : "").toContain(`rev-${i}`);
    }

    // Creating 70 distinct drafts never evicts the oldest draft or breaks its old link.
    const extraDrafts: { artifactId: string; revisionId: string }[] = [];
    for (let i = 0; i < 70; i += 1) {
      const saved = saveArtifactDraft(
        { format: "markdown", source: `draft-${i}`, title: `Draft ${i}` },
        { baseDir }
      );
      extraDrafts.push({
        artifactId: saved.manifest.artifactId,
        revisionId: saved.manifest.revisionId,
      });
    }

    expect(listArtifactDrafts(baseDir, 100).length).toBe(71);
    expect(
      readArtifactRevision(
        first.manifest.artifactId,
        first.manifest.revisionId,
        baseDir
      ).ok
    ).toBe(true);
    const firstExtra = extraDrafts[0];
    if (!firstExtra) {
      throw new Error("missing extra draft");
    }
    expect(
      readArtifactRevision(
        firstExtra.artifactId,
        firstExtra.revisionId,
        baseDir
      ).ok
    ).toBe(true);
  });

  test("partial or undefined preference patches never silently override existing disabled/enabled design preferences", () => {
    const baseDir = makeTempDir();
    updateArtifactPreferences(
      {
        footer: null,
        themeSwitch: false,
        useLifeTheme: false,
      },
      baseDir
    );
    // Passing explicit undefined keys alongside one change must keep every other standing preference intact.
    const updated = updateArtifactPreferences(
      {
        footer: undefined,
        themeSwitch: undefined,
        useLifeTheme: true,
      },
      baseDir
    );
    expect(updated.useLifeTheme).toBe(true);
    expect(updated.themeSwitch).toBe(false);
    expect(updated.footer).toBeNull();
  });

  test("defaults an earlier version stored keep their values, without the keys Life no longer has", () => {
    const baseDir = makeTempDir();
    writeFileSync(
      join(baseDir, "preferences.json"),
      JSON.stringify({
        defaultShareDays: 30,
        designSkill: "made-up-skill",
        designSkillOffer: { status: "offered" },
        footer: "Made by hand",
        themeSwitch: true,
        useLifeTheme: false,
      })
    );
    expect(readArtifactPreferences(baseDir)).toEqual({
      footer: "Made by hand",
      themeSwitch: true,
      useLifeTheme: false,
    });
  });
});
