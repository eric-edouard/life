import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  PUBLIC_ARTIFACT_HOSTING_ENABLED,
  readArtifactCapabilities,
} from "./artifact-context";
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
    for (let i = 0; i < revisionIds.length; i += 1) {
      const read = readArtifactRevision(
        first.manifest.artifactId,
        revisionIds[i]!,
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
    expect(
      readArtifactRevision(
        extraDrafts[0]!.artifactId,
        extraDrafts[0]!.revisionId,
        baseDir
      ).ok
    ).toBe(true);
  });

  test("partial or undefined preference patches never silently override existing disabled/enabled design preferences", () => {
    const baseDir = makeTempDir();
    updateArtifactPreferences(
      {
        defaultShareDays: null,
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
        useLifeTheme: undefined,
        defaultShareDays: 14,
      },
      baseDir
    );
    expect(updated.useLifeTheme).toBe(false);
    expect(updated.themeSwitch).toBe(false);
    expect(updated.footer).toBeNull();
    expect(updated.defaultShareDays).toBe(14);
  });
});

describe("artifact-context: optional preferences, design skills and capabilities", () => {
  test("design skill discovery handles default, declined, pre-installed disabled, long frontmatter enabled:false, multi-root disable and replacement skills without re-offering", () => {
    const baseDir = makeTempDir();
    const skillsRoot = makeTempDir();
    const secondRoot = makeTempDir();

    // Default state: no design skill installed, unoffered -> eligible once; built-in styling ready immediately.
    const initial = readArtifactCapabilities({
      baseDir,
      connectorOn: true,
      macLinkKeyed: true,
      pairedPhones: 1,
      skillRoots: [skillsRoot],
      webAddress: "example.hostedbyme.app",
    });
    expect(PUBLIC_ARTIFACT_HOSTING_ENABLED).toBe(false);
    expect(initial.capabilities.publicSharingEnabled).toBe(false);
    expect(initial.capabilities.phonePreviewAvailable).toBe(true);
    expect(initial.capabilities.transport.dedicatedPublishingOrigin).toBeNull();
    expect(initial.designSkills.preferredAvailable).toBeNull();
    expect(initial.designSkills.shouldOfferFrontendDesign).toBe(true);
    expect(initial.preferences.footer).toBe("Hosted by me with Life");
    expect(initial.preferences.defaultShareDays).toBe(30);

    // Pre-existing frontend-design explicitly disabled (even when designSkillOffer is still "unoffered") must NOT be re-offered.
    const frontendDir = join(skillsRoot, "frontend-design");
    mkdirSync(frontendDir, { recursive: true });
    writeFileSync(
      join(frontendDir, "SKILL.md"),
      `---\nname: frontend-design\ndescription: ${"x".repeat(700)}\nenabled: false\n---\n# frontend-design\n`,
      "utf8"
    );
    const preDisabled = readArtifactCapabilities({
      baseDir,
      skillRoots: [skillsRoot],
    });
    expect(preDisabled.designSkills.preferredAvailable).toBeNull();
    expect(preDisabled.designSkills.installed[0]?.disabled).toBe(true);
    expect(preDisabled.designSkills.shouldOfferFrontendDesign).toBe(false);

    // Multi-root disable: if root 1 has an enabled copy and root 2 disables it, disabled is not silently overridden.
    const enabledCopyDir = join(secondRoot, "frontend-design");
    mkdirSync(enabledCopyDir, { recursive: true });
    writeFileSync(
      join(enabledCopyDir, "SKILL.md"),
      "---\nname: frontend-design\n---\n# frontend-design\n",
      "utf8"
    );
    const multiRoot = readArtifactCapabilities({
      baseDir,
      skillRoots: [secondRoot, skillsRoot],
    });
    expect(multiRoot.designSkills.preferredAvailable).toBeNull();
    expect(multiRoot.designSkills.installed[0]?.disabled).toBe(true);

    // Re-enabling frontend-design makes it preferred immediately.
    writeFileSync(
      join(frontendDir, "SKILL.md"),
      "---\nname: frontend-design\n---\n# frontend-design\n",
      "utf8"
    );
    updateArtifactPreferences(
      {
        designSkillOffer: {
          decidedAt: "2026-12-20T12:05:00.000Z",
          source: "reviewed-pinned",
          status: "installed",
          version: "1.0.0",
        },
        footer: null,
      },
      baseDir
    );
    const withSkill = readArtifactCapabilities({
      baseDir,
      skillRoots: [skillsRoot],
    });
    expect(withSkill.designSkills.preferredAvailable).toBe("frontend-design");
    expect(withSkill.designSkills.shouldOfferFrontendDesign).toBe(false);
    expect(readArtifactPreferences(baseDir).footer).toBeNull();

    // Disabling via .disabled marker is respected.
    writeFileSync(join(frontendDir, ".disabled"), "", "utf8");
    const disabled = readArtifactCapabilities({
      baseDir,
      skillRoots: [skillsRoot],
    });
    expect(disabled.designSkills.preferredAvailable).toBeNull();
    expect(disabled.designSkills.installed[0]?.disabled).toBe(true);

    // Deleting the skill after install never triggers re-offer.
    rmSync(frontendDir, { force: true, recursive: true });
    const afterDelete = readArtifactCapabilities({
      baseDir,
      skillRoots: [skillsRoot],
    });
    expect(afterDelete.designSkills.preferredAvailable).toBeNull();
    expect(afterDelete.designSkills.shouldOfferFrontendDesign).toBe(false);

    // Replacement skill is discovered and preferred when active.
    const replacementDir = join(skillsRoot, "design-taste-frontend");
    mkdirSync(replacementDir, { recursive: true });
    writeFileSync(
      join(replacementDir, "SKILL.md"),
      "# design-taste-frontend\n",
      "utf8"
    );
    const withReplacement = readArtifactCapabilities({
      baseDir,
      skillRoots: [skillsRoot],
    });
    expect(withReplacement.designSkills.preferredAvailable).toBe(
      "design-taste-frontend"
    );
  });
});
