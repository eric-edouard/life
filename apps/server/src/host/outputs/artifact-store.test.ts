import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  defaultSkillRootsOf,
  PINNED_FRONTEND_DESIGN_SOURCE,
  PUBLIC_ARTIFACT_HOSTING_ENABLED,
  readArtifactCapabilities,
} from "./artifact-context";
import {
  listArtifactDrafts,
  readArtifactPreferences,
  readArtifactRevision,
  recordDesignSkillOffer,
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

  test("checks native CODEX_HOME/skills, default .codex/skills, CLAUDE_CONFIG_DIR/skills, .claude/skills and .agents/skills purely while honoring native disable, removal and custom replacements", () => {
    const baseDir = join(makeTempDir(), "fresh-artifacts");
    const fakeHome = makeTempDir();
    const customCodexHome = makeTempDir();
    const customClaudeDir = makeTempDir();

    const roots = defaultSkillRootsOf(fakeHome, {
      CLAUDE_CONFIG_DIR: customClaudeDir,
      CODEX_HOME: customCodexHome,
    });
    expect(roots).toEqual([
      resolve(customCodexHome, "skills"),
      resolve(fakeHome, ".codex", "skills"),
      resolve(customClaudeDir, "skills"),
      resolve(fakeHome, ".claude", "skills"),
      resolve(fakeHome, ".agents", "skills"),
    ]);
    // Deduplicates when CODEX_HOME already points at ~/.codex.
    expect(
      defaultSkillRootsOf(fakeHome, { CODEX_HOME: join(fakeHome, ".codex") })
    ).toEqual([
      resolve(fakeHome, ".codex", "skills"),
      resolve(fakeHome, ".claude", "skills"),
      resolve(fakeHome, ".agents", "skills"),
    ]);

    // Context read stays strictly pure: creates no directory or preferences file.
    const fresh = readArtifactCapabilities({
      baseDir,
      env: { CLAUDE_CONFIG_DIR: customClaudeDir, CODEX_HOME: customCodexHome },
      home: fakeHome,
    });
    expect(existsSync(baseDir)).toBe(false);
    expect(fresh.designSkills.shouldOfferFrontendDesign).toBe(true);

    // 1. Discovers frontend-design in default ~/.codex/skills.
    const defaultCodexSkill = join(
      fakeHome,
      ".codex",
      "skills",
      "frontend-design"
    );
    mkdirSync(defaultCodexSkill, { recursive: true });
    writeFileSync(
      join(defaultCodexSkill, "SKILL.md"),
      "---\nname: frontend-design\n---\n# frontend-design\n",
      "utf8"
    );
    const fromDefaultCodex = readArtifactCapabilities({
      baseDir,
      env: { CODEX_HOME: customCodexHome },
      home: fakeHome,
    });
    expect(fromDefaultCodex.designSkills.preferredAvailable).toBe(
      "frontend-design"
    );
    expect(fromDefaultCodex.designSkills.shouldOfferFrontendDesign).toBe(false);

    // 2. Codex config.toml [[skills.config]] enabled = false disables it (even when another copy exists in ~/.agents/skills).
    const agentsSkill = join(fakeHome, ".agents", "skills", "frontend-design");
    mkdirSync(agentsSkill, { recursive: true });
    writeFileSync(
      join(agentsSkill, "SKILL.md"),
      "---\nname: frontend-design\n---\n# frontend-design\n",
      "utf8"
    );
    writeFileSync(
      join(fakeHome, ".codex", "config.toml"),
      `[[skills.config]]\npath = "${defaultCodexSkill.replaceAll("\\", "\\\\")}"\nenabled = false\n`,
      "utf8"
    );
    const codexDisabled = readArtifactCapabilities({
      baseDir,
      env: { CODEX_HOME: customCodexHome },
      home: fakeHome,
    });
    expect(codexDisabled.designSkills.preferredAvailable).toBeNull();
    expect(codexDisabled.designSkills.installed[0]?.disabled).toBe(true);
    expect(codexDisabled.designSkills.shouldOfferFrontendDesign).toBe(false);

    // 3. Discovers skill in CODEX_HOME/skills and respects Claude settings.json deny and disable-model-invocation.
    rmSync(defaultCodexSkill, { force: true, recursive: true });
    rmSync(agentsSkill, { force: true, recursive: true });
    rmSync(join(fakeHome, ".codex", "config.toml"), { force: true });

    const codexHomeSkill = join(customCodexHome, "skills", "frontend-design");
    mkdirSync(codexHomeSkill, { recursive: true });
    writeFileSync(
      join(codexHomeSkill, "SKILL.md"),
      "---\nname: frontend-design\n---\n# edited local copy\n",
      "utf8"
    );
    const fromCodexHome = readArtifactCapabilities({
      baseDir,
      env: { CLAUDE_CONFIG_DIR: customClaudeDir, CODEX_HOME: customCodexHome },
      home: fakeHome,
    });
    expect(fromCodexHome.designSkills.preferredAvailable).toBe(
      "frontend-design"
    );
    expect(fromCodexHome.designSkills.installed[0]?.path).toBe(
      join(codexHomeSkill, "SKILL.md")
    );

    // Claude settings.json permissions.deny disables Skill(frontend-design).
    mkdirSync(join(customClaudeDir, "skills"), { recursive: true });
    writeFileSync(
      join(customClaudeDir, "settings.json"),
      JSON.stringify({ permissions: { deny: ["Skill(frontend-design)"] } }),
      "utf8"
    );
    const claudeDenied = readArtifactCapabilities({
      baseDir,
      env: { CLAUDE_CONFIG_DIR: customClaudeDir, CODEX_HOME: customCodexHome },
      home: fakeHome,
    });
    expect(claudeDenied.designSkills.preferredAvailable).toBeNull();
    expect(claudeDenied.designSkills.installed[0]?.disabled).toBe(true);
    expect(claudeDenied.designSkills.shouldOfferFrontendDesign).toBe(false);
    rmSync(join(customClaudeDir, "settings.json"), { force: true });

    // Frontmatter disable-model-invocation: true disables it.
    writeFileSync(
      join(codexHomeSkill, "SKILL.md"),
      "---\nname: frontend-design\ndisable-model-invocation: true\n---\n# frontend-design\n",
      "utf8"
    );
    const modelInvocationOff = readArtifactCapabilities({
      baseDir,
      env: { CODEX_HOME: customCodexHome },
      home: fakeHome,
    });
    expect(modelInvocationOff.designSkills.preferredAvailable).toBeNull();
    expect(modelInvocationOff.designSkills.installed[0]?.disabled).toBe(true);
    expect(modelInvocationOff.designSkills.shouldOfferFrontendDesign).toBe(
      false
    );

    // 4. Dangling symlink (removed target) is treated cleanly as removed.
    const symlinkDir = join(fakeHome, ".claude", "skills", "impeccable");
    mkdirSync(join(fakeHome, ".claude", "skills"), { recursive: true });
    symlinkSync(join(fakeHome, "missing-target"), symlinkDir);
    const withBrokenLink = readArtifactCapabilities({
      baseDir,
      env: { CODEX_HOME: customCodexHome },
      home: fakeHome,
    });
    expect(
      withBrokenLink.designSkills.installed.some((s) => s.name === "impeccable")
    ).toBe(false);

    // 5. Custom replacement skill chosen in standing preferences is discovered, then respected when disabled/removed.
    const customReplacementDir = join(
      customCodexHome,
      "skills",
      "studio-design"
    );
    mkdirSync(customReplacementDir, { recursive: true });
    writeFileSync(
      join(customReplacementDir, "SKILL.md"),
      "---\nname: studio-design\n---\n# Studio Design\n",
      "utf8"
    );
    updateArtifactPreferences({ designSkill: "studio-design" }, baseDir);
    const customActive = readArtifactCapabilities({
      baseDir,
      env: { CODEX_HOME: customCodexHome },
      home: fakeHome,
    });
    expect(customActive.designSkills.preferredAvailable).toBe("studio-design");
    expect(customActive.designSkills.shouldOfferFrontendDesign).toBe(false);

    // Removing the custom replacement falls back to built-in styling without re-offering frontend-design.
    rmSync(customReplacementDir, { force: true, recursive: true });
    const customRemoved = readArtifactCapabilities({
      baseDir,
      env: { CODEX_HOME: customCodexHome },
      home: fakeHome,
    });
    expect(customRemoved.designSkills.preferredAvailable).toBeNull();
    expect(customRemoved.designSkills.shouldOfferFrontendDesign).toBe(false);

    // Explicit opt-out (`designSkill: null`) disables even an active frontend-design skill.
    writeFileSync(
      join(codexHomeSkill, "SKILL.md"),
      "---\nname: frontend-design\n---\n# active again\n",
      "utf8"
    );
    updateArtifactPreferences({ designSkill: null }, baseDir);
    const optedOut = readArtifactCapabilities({
      baseDir,
      env: { CODEX_HOME: customCodexHome },
      home: fakeHome,
    });
    expect(optedOut.designSkills.preferredAvailable).toBeNull();
    expect(optedOut.designSkills.shouldOfferFrontendDesign).toBe(false);
  });

  test("recordDesignSkillOffer transitions unoffered -> offered once atomically and refuses overwrite", () => {
    const baseDir = makeTempDir();
    const first = recordDesignSkillOffer(
      {
        scope: "user",
        source: "reviewed-pinned-source",
        version: "1.0.0",
      },
      baseDir
    );
    expect(first.ok).toBe(true);
    expect(first.preferences.designSkillOffer.status).toBe("offered");
    expect(first.preferences.designSkillOffer.scope).toBe("user");
    expect(first.preferences.designSkillOffer.decidedAt).toBeTruthy();

    // Repeat call never overwrites or resets the recorded offer.
    const second = recordDesignSkillOffer(
      { source: "other-source", version: "2.0.0" },
      baseDir
    );
    expect(second.ok).toBe(false);
    expect(second.preferences.designSkillOffer.source).toBe(
      "reviewed-pinned-source"
    );

    // Declined state can never be overwritten back to offered.
    updateArtifactPreferences(
      { designSkillOffer: { status: "declined" } },
      baseDir
    );
    const afterDecline = recordDesignSkillOffer(
      { source: "third-source", version: "3.0.0" },
      baseDir
    );
    expect(afterDecline.ok).toBe(false);
    expect(afterDecline.preferences.designSkillOffer.status).toBe("declined");
  });

  test("resetDesignSkill restores automatic discovery without reserving names, preserves unrelated prefs and offer history, and rejects conflicts", () => {
    const baseDir = makeTempDir();
    const skillsRoot = makeTempDir();
    const autoSkillDir = join(skillsRoot, "auto");
    const frontendDir = join(skillsRoot, "frontend-design");
    mkdirSync(autoSkillDir, { recursive: true });
    mkdirSync(frontendDir, { recursive: true });
    writeFileSync(join(autoSkillDir, "SKILL.md"), "# auto\n", "utf8");
    writeFileSync(join(frontendDir, "SKILL.md"), "# frontend-design\n", "utf8");

    // "auto" is a valid custom skill name (not reserved).
    updateArtifactPreferences(
      {
        defaultShareDays: 14,
        designSkill: "auto",
        designSkillOffer: {
          decidedAt: "2026-12-20T12:00:00.000Z",
          scope: "user",
          source: "anthropics/skills",
          status: "declined",
          version: PINNED_FRONTEND_DESIGN_SOURCE.commit,
        },
        footer: null,
        themeSwitch: false,
        useLifeTheme: false,
      },
      baseDir
    );
    expect(
      readArtifactCapabilities({ baseDir, skillRoots: [skillsRoot] })
        .designSkills.preferredAvailable
    ).toBe("auto");

    // Conflicting patches are rejected at the store boundary without mutating state.
    expect(() =>
      updateArtifactPreferences(
        { designSkill: "auto", resetDesignSkill: true },
        baseDir
      )
    ).toThrow("Cannot combine resetDesignSkill with designSkill.");
    expect(() =>
      updateArtifactPreferences(
        { designSkill: null, resetDesignSkill: true },
        baseDir
      )
    ).toThrow("Cannot combine resetDesignSkill with designSkill.");

    // Reset after custom name returns to automatic discovery while keeping all other prefs and offer history.
    const afterCustomReset = updateArtifactPreferences(
      { resetDesignSkill: true },
      baseDir
    );
    expect(afterCustomReset.designSkill).toBeUndefined();
    expect(afterCustomReset).toMatchObject({
      defaultShareDays: 14,
      designSkillOffer: {
        decidedAt: "2026-12-20T12:00:00.000Z",
        scope: "user",
        source: "anthropics/skills",
        status: "declined",
        version: PINNED_FRONTEND_DESIGN_SOURCE.commit,
      },
      footer: null,
      themeSwitch: false,
      useLifeTheme: false,
    });
    expect(
      readArtifactCapabilities({ baseDir, skillRoots: [skillsRoot] })
        .designSkills.preferredAvailable
    ).toBe("frontend-design");

    // Explicit null opt-out still suppresses active skills, then resetDesignSkill restores automatic discovery.
    updateArtifactPreferences({ designSkill: null }, baseDir);
    expect(
      readArtifactCapabilities({ baseDir, skillRoots: [skillsRoot] })
        .designSkills.preferredAvailable
    ).toBeNull();
    const afterNullReset = updateArtifactPreferences(
      { resetDesignSkill: true },
      baseDir
    );
    expect(afterNullReset.designSkill).toBeUndefined();
    expect(afterNullReset.designSkillOffer.status).toBe("declined");
    expect(
      readArtifactCapabilities({ baseDir, skillRoots: [skillsRoot] })
        .designSkills.preferredAvailable
    ).toBe("frontend-design");
  });

  test("pinnedFrontendDesignSource exposes verified commit, license and file digests only when offer is eligible", () => {
    const baseDir = makeTempDir();
    const skillsRoot = makeTempDir();

    const eligible = readArtifactCapabilities({
      baseDir,
      skillRoots: [skillsRoot],
    });
    expect(eligible.designSkills.shouldOfferFrontendDesign).toBe(true);
    expect(eligible.designSkills.pinnedFrontendDesignSource).toEqual({
      commit: "e4bb5d960d87126ff3b3a8af1a104b7db67560ba",
      directory: "skills/frontend-design/",
      files: [
        {
          path: "SKILL.md",
          sha256:
            "d91970639e9f5c37682ac7ab60094d35f1c7c1f38d731bd56396563aee10c1d3",
          url: "https://raw.githubusercontent.com/anthropics/skills/e4bb5d960d87126ff3b3a8af1a104b7db67560ba/skills/frontend-design/SKILL.md",
        },
        {
          path: "LICENSE.txt",
          sha256:
            "0d542e0c8804e39aa7f37eb00da5a762149dc682d7829451287e11b938e94594",
          url: "https://raw.githubusercontent.com/anthropics/skills/e4bb5d960d87126ff3b3a8af1a104b7db67560ba/skills/frontend-design/LICENSE.txt",
        },
      ],
      license: "Apache-2.0",
      name: "frontend-design",
      repository: "anthropics/skills",
      url: "https://github.com/anthropics/skills/tree/e4bb5d960d87126ff3b3a8af1a104b7db67560ba/skills/frontend-design",
    });

    // Ineligible when opted out, custom skill chosen, replacement installed, disabled, or already offered/declined/installed.
    updateArtifactPreferences({ designSkill: null }, baseDir);
    expect(
      readArtifactCapabilities({ baseDir, skillRoots: [skillsRoot] })
        .designSkills.pinnedFrontendDesignSource
    ).toBeNull();

    updateArtifactPreferences({ designSkill: "custom-style" }, baseDir);
    expect(
      readArtifactCapabilities({ baseDir, skillRoots: [skillsRoot] })
        .designSkills.pinnedFrontendDesignSource
    ).toBeNull();

    updateArtifactPreferences({ resetDesignSkill: true }, baseDir);
    expect(
      readArtifactCapabilities({ baseDir, skillRoots: [skillsRoot] })
        .designSkills.pinnedFrontendDesignSource
    ).toEqual(PINNED_FRONTEND_DESIGN_SOURCE);

    const replacementDir = join(skillsRoot, "design-taste-frontend");
    mkdirSync(replacementDir, { recursive: true });
    writeFileSync(
      join(replacementDir, "SKILL.md"),
      "# design-taste-frontend\n",
      "utf8"
    );
    expect(
      readArtifactCapabilities({ baseDir, skillRoots: [skillsRoot] })
        .designSkills.pinnedFrontendDesignSource
    ).toBeNull();
    rmSync(replacementDir, { force: true, recursive: true });

    const disabledFrontendDir = join(skillsRoot, "frontend-design");
    mkdirSync(disabledFrontendDir, { recursive: true });
    writeFileSync(
      join(disabledFrontendDir, "SKILL.md"),
      "---\nname: frontend-design\nenabled: false\n---\n",
      "utf8"
    );
    expect(
      readArtifactCapabilities({ baseDir, skillRoots: [skillsRoot] })
        .designSkills.pinnedFrontendDesignSource
    ).toBeNull();
    rmSync(disabledFrontendDir, { force: true, recursive: true });

    recordDesignSkillOffer(
      {
        scope: "user",
        source: PINNED_FRONTEND_DESIGN_SOURCE.repository,
        version: PINNED_FRONTEND_DESIGN_SOURCE.commit,
      },
      baseDir
    );
    expect(
      readArtifactCapabilities({ baseDir, skillRoots: [skillsRoot] })
        .designSkills.pinnedFrontendDesignSource
    ).toBeNull();

    for (const status of ["declined", "installed"] as const) {
      updateArtifactPreferences({ designSkillOffer: { status } }, baseDir);
      expect(
        readArtifactCapabilities({ baseDir, skillRoots: [skillsRoot] })
          .designSkills.pinnedFrontendDesignSource
      ).toBeNull();
    }
  });
});
