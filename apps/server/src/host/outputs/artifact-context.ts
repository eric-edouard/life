import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { z } from "zod";

import { readJson } from "../../core/files";
import { FRONTMATTER } from "../../core/markdown-frontmatter";
import { isOn } from "../../core/outputs";
import { ARTIFACTS_DIR, real } from "../../core/paths";
import { HOME } from "../../core/platform";
import { SECRET_DIRS, SECRETS } from "../../core/secret";
import { ARTIFACT_DESIGN_SKILL_NAME_PATTERN } from "../../wire/artifact-wire";
import type { ArtifactPreferences } from "../../wire/artifact-wire";
import { readOAuthState } from "../connector/oauth-store";
import { hostPlatform } from "../platform/host-platform";
import { readPublications } from "./artifact-publication";
import { listArtifactDrafts, readArtifactPreferences } from "./artifact-store";
import type { ArtifactDraftSummary } from "./artifact-store";

// Read-only discovery of effective artifact preferences, installed design skills and actual host capabilities.
// Never installs skills, never contacts the network, never mutates state.

export interface DiscoveredDesignSkill {
  disabled: boolean;
  name: string;
  path: string;
}

export interface PinnedDesignSkillFile {
  path: "SKILL.md" | "LICENSE.txt";
  sha256: string;
  url: string;
}

export interface PinnedDesignSkillSource {
  commit: string;
  directory: string;
  files: readonly PinnedDesignSkillFile[];
  license: string;
  name: "frontend-design";
  repository: string;
  url: string;
}

const FRONTEND_DESIGN_COMMIT = "e4bb5d960d87126ff3b3a8af1a104b7db67560ba";

/**
 * Verified public upstream source for the optional `frontend-design` skill.
 * Metadata only: Life never fetches or installs it; after explicit owner approval a full turn uses the existing
 * agent install workflow, verifying both SHA-256 digests and license without overwriting existing skills.
 */
export const PINNED_FRONTEND_DESIGN_SOURCE: PinnedDesignSkillSource = {
  commit: FRONTEND_DESIGN_COMMIT,
  directory: "skills/frontend-design/",
  files: [
    {
      path: "SKILL.md",
      sha256:
        "d91970639e9f5c37682ac7ab60094d35f1c7c1f38d731bd56396563aee10c1d3",
      url: `https://raw.githubusercontent.com/anthropics/skills/${FRONTEND_DESIGN_COMMIT}/skills/frontend-design/SKILL.md`,
    },
    {
      path: "LICENSE.txt",
      sha256:
        "0d542e0c8804e39aa7f37eb00da5a762149dc682d7829451287e11b938e94594",
      url: `https://raw.githubusercontent.com/anthropics/skills/${FRONTEND_DESIGN_COMMIT}/skills/frontend-design/LICENSE.txt`,
    },
  ],
  license: "Apache-2.0",
  name: "frontend-design",
  repository: "anthropics/skills",
  url: `https://github.com/anthropics/skills/tree/${FRONTEND_DESIGN_COMMIT}/skills/frontend-design`,
};

export interface ArtifactCapabilitiesSnapshot {
  capabilities: {
    diagramRenderer: "readable-fallback";
    markdownRenderer: "bun-markdown";
    phonePreviewAvailable: boolean;
    platform: string;
    standaloneHtml: true;
    transport: {
      connectorOn: boolean;
      macLinkKeyed: boolean;
      pairedPhones: number;
      webAddress: string | null;
    };
  };
  designSkills: {
    installed: DiscoveredDesignSkill[];
    offerState: ArtifactPreferences["designSkillOffer"];
    pinnedFrontendDesignSource: PinnedDesignSkillSource;
    preferredAvailable: string | null;
    shouldOfferFrontendDesign: boolean;
  };
  preferences: ArtifactPreferences;
  published: PublishedArtifact[];
  recentDrafts: ArtifactDraftSummary[];
}

/** One public artifact: its link and the revision it shows. */
export interface PublishedArtifact {
  artifactId: string;
  publishedAt: string;
  revisionId: string;
  url: string | null;
}

/** This install's own public address (`host/http/web-address.ts` keeps it), or none yet. */
const readWebAddress = (): string | null =>
  readJson<{ address?: string }>(join(SECRET_DIRS.webAddress, "state.json"))
    ?.address ?? null;

/** Where public pages are served now, or none: no address yet, or the connector is off. */
export const readPublicPageOrigin = (): string | null => {
  const address = isOn("connector") ? readWebAddress() : null;
  return address === null ? null : `https://${address}`;
};

export const publicPagePathOf = (token: string): string => `/p/${token}`;

const expandHome = (raw: string, home: string): string =>
  raw.startsWith("~/") || raw.startsWith("~\\")
    ? join(home, raw.slice(2))
    : raw;

/** Native skill roots across Codex (`CODEX_HOME/skills`, `~/.codex/skills`), Claude and shared `~/.agents/skills`. */
export function defaultSkillRootsOf(
  home = HOME,
  env: Readonly<Record<string, string | undefined>> = process.env
): string[] {
  const roots: string[] = [];
  const codexHome = env.CODEX_HOME?.trim();
  if (codexHome !== undefined && codexHome !== "") {
    roots.push(resolve(expandHome(codexHome, home), "skills"));
  }
  roots.push(resolve(home, ".codex", "skills"));
  const claudeConfigDir = env.CLAUDE_CONFIG_DIR?.trim();
  if (claudeConfigDir !== undefined && claudeConfigDir !== "") {
    roots.push(resolve(expandHome(claudeConfigDir, home), "skills"));
  }
  roots.push(
    resolve(home, ".claude", "skills"),
    resolve(home, ".agents", "skills")
  );
  return [...new Set(roots)];
}

const DESIGN_SKILL_NAMES = new Set([
  "frontend-design",
  "design-taste-frontend",
  "impeccable",
  "ui-ux-pro-max",
]);

const CLAUDE_DENY_SKILL = /^Skill\(([^):]+)(?::\*)?\)$/u;

const CodexSkillsConfig = z.object({
  skills: z
    .object({
      config: z
        .array(
          z
            .object({
              enabled: z.boolean().optional(),
              path: z.string().optional(),
            })
            .loose()
        )
        .optional(),
    })
    .loose()
    .optional(),
});

/** Reads native Codex `config.toml` `[[skills.config]]` disabled paths adjacent to each skill root. Pure read. */
function codexDisabledPathsOf(
  skillRoots: readonly string[],
  home: string
): Set<string> {
  const disabled = new Set<string>();
  const parents = new Set(skillRoots.map((root) => dirname(resolve(root))));
  for (const parent of parents) {
    const configPath = join(parent, "config.toml");
    if (!existsSync(configPath)) {
      continue;
    }
    try {
      const parsed = CodexSkillsConfig.safeParse(
        Bun.TOML.parse(readFileSync(configPath, "utf8"))
      );
      if (!parsed.success) {
        continue;
      }
      for (const entry of parsed.data.skills?.config ?? []) {
        if (entry.enabled !== false || entry.path === undefined) {
          continue;
        }
        const rawPath = entry.path.trim();
        if (rawPath === "") {
          continue;
        }
        const resolved = resolve(parent, expandHome(rawPath, home));
        disabled.add(resolved);
        disabled.add(real(resolved));
      }
    } catch {
      // Unparseable user config must never break read-only skill discovery.
    }
  }
  return disabled;
}

/** Reads native Claude `settings.json` `permissions.deny` `Skill(<name>)` entries adjacent to each skill root. */
function claudeDeniedSkillsOf(skillRoots: readonly string[]): Set<string> {
  const denied = new Set<string>();
  const parents = new Set(skillRoots.map((root) => dirname(resolve(root))));
  for (const parent of parents) {
    const settingsPath = join(parent, "settings.json");
    if (!existsSync(settingsPath)) {
      continue;
    }
    const parsed = readJson<{ permissions?: { deny?: unknown } }>(settingsPath);
    const deny = parsed?.permissions?.deny;
    if (!Array.isArray(deny)) {
      continue;
    }
    for (const rule of deny) {
      if (typeof rule !== "string") {
        continue;
      }
      const skill = CLAUDE_DENY_SKILL.exec(rule.trim())?.[1]?.trim();
      if (skill !== undefined && skill !== "") {
        denied.add(skill);
      }
    }
  }
  return denied;
}

const isDisabledByPath = (
  skillDir: string,
  skillFile: string,
  disabledPaths: ReadonlySet<string>
): boolean => {
  if (disabledPaths.size === 0) {
    return false;
  }
  return (
    disabledPaths.has(resolve(skillDir)) ||
    disabledPaths.has(real(skillDir)) ||
    disabledPaths.has(resolve(skillFile)) ||
    disabledPaths.has(real(skillFile))
  );
};

const readSkillEntries = (root: string) => {
  if (!existsSync(root)) {
    return [];
  }
  try {
    return readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
};

function scanSkillRoot(
  root: string,
  watchedNames: ReadonlySet<string>,
  disabledPaths: ReadonlySet<string>,
  deniedSkills: ReadonlySet<string>,
  seen: Map<string, DiscoveredDesignSkill>
): void {
  for (const entry of readSkillEntries(root)) {
    if (!(entry.isDirectory() || entry.isSymbolicLink())) {
      continue;
    }
    const name = entry.name;
    if (!watchedNames.has(name)) {
      continue;
    }
    const skillDir = join(root, name);
    const skillFile = join(skillDir, "SKILL.md");
    if (!existsSync(skillFile)) {
      continue;
    }
    const disabled =
      deniedSkills.has(name) ||
      existsSync(join(skillDir, ".disabled")) ||
      isDisabledByPath(skillDir, skillFile, disabledPaths) ||
      isMarkedDisabled(skillFile);
    const prior = seen.get(name);
    // Never silently override an explicit disabled state with an enabled copy in another root.
    if (!prior || (disabled && !prior.disabled)) {
      seen.set(name, { disabled, name, path: skillFile });
    }
  }
}

/** Inspects native skill directories without modifying or installing anything. Respects disabled, removed and replacement skills. */
export function discoverDesignSkills(
  skillRoots: readonly string[] = defaultSkillRootsOf(),
  options: { extraNames?: readonly string[]; home?: string } = {}
): DiscoveredDesignSkill[] {
  const home = options.home ?? HOME;
  const watchedNames = new Set(DESIGN_SKILL_NAMES);
  for (const extra of options.extraNames ?? []) {
    if (ARTIFACT_DESIGN_SKILL_NAME_PATTERN.test(extra)) {
      watchedNames.add(extra);
    }
  }
  const disabledPaths = codexDisabledPathsOf(skillRoots, home);
  const deniedSkills = claudeDeniedSkillsOf(skillRoots);
  const seen = new Map<string, DiscoveredDesignSkill>();

  for (const root of skillRoots) {
    scanSkillRoot(root, watchedNames, disabledPaths, deniedSkills, seen);
  }
  return [...seen.values()].toSorted((a, b) => a.name.localeCompare(b.name));
}

function isMarkedDisabled(skillFile: string): boolean {
  try {
    const head = readFileSync(skillFile, "utf8")
      .slice(0, 16_384)
      .replaceAll("\r\n", "\n");
    const fm = FRONTMATTER.exec(head)?.[1] ?? head.slice(0, 1024);
    return (
      /^disabled\s*:\s*true\b/mu.test(fm) ||
      /^enabled\s*:\s*false\b/mu.test(fm) ||
      /^disable-model-invocation\s*:\s*true\b/mu.test(fm)
    );
  } catch {
    return true;
  }
}

function preferredDesignSkillOf(
  designSkill: ArtifactPreferences["designSkill"],
  activeSkills: readonly DiscoveredDesignSkill[]
): string | null {
  if (designSkill === null) {
    return null;
  }
  if (typeof designSkill === "string") {
    return activeSkills.find((s) => s.name === designSkill)?.name ?? null;
  }
  return activeSkills.some((s) => s.name === "frontend-design")
    ? "frontend-design"
    : (activeSkills[0]?.name ?? null);
}

const hostPlatformOf = (override?: string): string =>
  override ?? (hostPlatform.windows ? "windows" : "mac");

/**
 * Returns the effective preferences, installed design skills (with one-time offer tracking so removal or refusal never
 * re-offers), actual host transport/preview readiness, what is public now and recent private drafts. Pure read.
 */
export function readArtifactCapabilities(
  options: {
    baseDir?: string;
    connectorOn?: boolean;
    env?: Readonly<Record<string, string | undefined>>;
    home?: string;
    macLinkKeyed?: boolean;
    pairedPhones?: number;
    platform?: string;
    skillRoots?: readonly string[];
    webAddress?: string | null;
  } = {}
): ArtifactCapabilitiesSnapshot {
  const baseDir = options.baseDir ?? ARTIFACTS_DIR;
  const home = options.home ?? HOME;
  const skillRoots =
    options.skillRoots ?? defaultSkillRootsOf(home, options.env);
  const preferences = readArtifactPreferences(baseDir);
  const extraNames =
    typeof preferences.designSkill === "string"
      ? [preferences.designSkill]
      : [];
  const installed = discoverDesignSkills(skillRoots, { extraNames, home });
  const preferredAvailable = preferredDesignSkillOf(
    preferences.designSkill,
    installed.filter((s) => !s.disabled)
  );

  // Offer frontend-design at most once when absent (never if already installed-and-disabled, opted out, replaced by
  // an active or chosen design skill, or previously offered/declined/installed).
  const hasInstalledFrontendDesign = installed.some(
    (s) => s.name === "frontend-design"
  );
  const shouldOfferFrontendDesign =
    preferences.designSkill === undefined &&
    !hasInstalledFrontendDesign &&
    preferredAvailable === null &&
    preferences.designSkillOffer.status === "unoffered";

  const connectorOn = options.connectorOn ?? isOn("connector");
  const macLinkKeyed = options.macLinkKeyed ?? existsSync(SECRETS.macLinkKey);
  const pairedPhones =
    options.pairedPhones ??
    Object.values(readOAuthState().clients).filter((c) => c.phone === true)
      .length;
  const webAddress =
    options.webAddress !== undefined ? options.webAddress : readWebAddress();

  return {
    capabilities: {
      diagramRenderer: "readable-fallback",
      markdownRenderer: "bun-markdown",
      phonePreviewAvailable: connectorOn && pairedPhones > 0,
      platform: hostPlatformOf(options.platform),
      standaloneHtml: true,
      transport: {
        connectorOn,
        macLinkKeyed,
        pairedPhones,
        webAddress,
      },
    },
    designSkills: {
      installed,
      offerState: preferences.designSkillOffer,
      pinnedFrontendDesignSource: PINNED_FRONTEND_DESIGN_SOURCE,
      preferredAvailable,
      shouldOfferFrontendDesign,
    },
    preferences,
    published: Object.entries(readPublications(baseDir)).map(([token, p]) => ({
      ...p,
      url:
        connectorOn && webAddress !== null
          ? `https://${webAddress}${publicPagePathOf(token)}`
          : null,
    })),
    recentDrafts: listArtifactDrafts(baseDir, 10),
  };
}
