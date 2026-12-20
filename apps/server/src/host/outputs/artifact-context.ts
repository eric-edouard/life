import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { readJson } from "../../core/files";
import { isOn } from "../../core/outputs";
import { ARTIFACTS_DIR } from "../../core/paths";
import { HOME, isMac, WINDOWS } from "../../core/platform";
import { SECRET_DIRS, SECRETS } from "../../core/secret";
import type { ArtifactPreferences } from "../../wire/artifact-wire";
import { readOAuthState } from "../connector/oauth-store";
import {
  type ArtifactDraftSummary,
  listArtifactDrafts,
  readArtifactPreferences,
} from "./artifact-store";

// Read-only discovery of effective artifact preferences, installed design skills and actual host capabilities.
// Never installs skills, never contacts the network, never mutates state.

export const PUBLIC_ARTIFACT_HOSTING_ENABLED = false;
export const PUBLIC_ARTIFACT_BLOCKED_REASON =
  "Public artifact hosting is off until explicit owner exception to 'Life serves no page', dedicated publishing hostname provisioning and host OS boundary proof.";

export interface DiscoveredDesignSkill {
  disabled: boolean;
  name: string;
  path: string;
}

export interface ArtifactCapabilitiesSnapshot {
  capabilities: {
    diagramRenderer: "readable-fallback";
    markdownRenderer: "bun-markdown";
    phonePreviewAvailable: boolean;
    platform: string;
    publicActivationBlockedReason: string;
    publicSharingEnabled: boolean;
    standaloneHtml: true;
    transport: {
      connectorOn: boolean;
      dedicatedPublishingOrigin: null;
      macLinkKeyed: boolean;
      pairedPhones: number;
      webAddress: string | null;
    };
  };
  designSkills: {
    installed: DiscoveredDesignSkill[];
    offerState: ArtifactPreferences["designSkillOffer"];
    preferredAvailable: string | null;
    shouldOfferFrontendDesign: boolean;
  };
  preferences: ArtifactPreferences;
  recentDrafts: ArtifactDraftSummary[];
}

const DEFAULT_SKILL_ROOTS = () => [
  join(HOME, ".agents", "skills"),
  join(HOME, ".claude", "skills"),
];

const DESIGN_SKILL_NAMES = new Set([
  "frontend-design",
  "design-taste-frontend",
  "impeccable",
  "ui-ux-pro-max",
]);

/** Inspects skill directories without modifying or installing anything. Respects disabled and removed skills. */
export function discoverDesignSkills(
  skillRoots: readonly string[] = DEFAULT_SKILL_ROOTS()
): DiscoveredDesignSkill[] {
  const seen = new Map<string, DiscoveredDesignSkill>();
  for (const root of skillRoots) {
    if (!existsSync(root)) {
      continue;
    }
    let entries: {
      isDirectory: () => boolean;
      isSymbolicLink: () => boolean;
      name: string;
    }[];
    try {
      entries = readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!(entry.isDirectory() || entry.isSymbolicLink())) {
        continue;
      }
      const name = String(entry.name);
      if (!DESIGN_SKILL_NAMES.has(name)) {
        continue;
      }
      const skillDir = join(root, name);
      const skillFile = join(skillDir, "SKILL.md");
      if (!existsSync(skillFile)) {
        continue;
      }
      const disabled =
        existsSync(join(skillDir, ".disabled")) || isMarkedDisabled(skillFile);
      const prior = seen.get(name);
      // Never silently override an explicit disabled state with an enabled copy in another root.
      if (!prior) {
        seen.set(name, { disabled, name, path: skillFile });
      } else if (disabled && !prior.disabled) {
        seen.set(name, { disabled: true, name, path: skillFile });
      }
    }
  }
  return [...seen.values()].toSorted((a, b) => a.name.localeCompare(b.name));
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---/u;

function isMarkedDisabled(skillFile: string): boolean {
  try {
    const head = readFileSync(skillFile, "utf8").slice(0, 16_384);
    const fm = FRONTMATTER.exec(head)?.[1] ?? head.slice(0, 1024);
    return (
      /^disabled\s*:\s*true\b/mu.test(fm) || /^enabled\s*:\s*false\b/mu.test(fm)
    );
  } catch {
    return true;
  }
}

/**
 * Returns the effective preferences, installed design skills (with one-time offer tracking so removal or refusal never
 * re-offers), actual host transport/preview readiness and recent private drafts.
 */
export function readArtifactCapabilities(
  options: {
    baseDir?: string;
    connectorOn?: boolean;
    macLinkKeyed?: boolean;
    pairedPhones?: number;
    platform?: string;
    skillRoots?: readonly string[];
    webAddress?: string | null;
  } = {}
): ArtifactCapabilitiesSnapshot {
  const baseDir = options.baseDir ?? ARTIFACTS_DIR;
  const preferences = readArtifactPreferences(baseDir);
  const installed = discoverDesignSkills(options.skillRoots);
  const activeSkills = installed.filter((s) => !s.disabled);
  const hasFrontendDesign = activeSkills.some(
    (s) => s.name === "frontend-design"
  );
  const preferredAvailable = hasFrontendDesign
    ? "frontend-design"
    : (activeSkills[0]?.name ?? null);

  // Offer frontend-design at most once when absent (never if already installed-and-disabled or previously decided).
  const hasInstalledFrontendDesign = installed.some(
    (s) => s.name === "frontend-design"
  );
  const shouldOfferFrontendDesign =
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
    options.webAddress !== undefined
      ? options.webAddress
      : (readJson<{ address?: string }>(
          join(SECRET_DIRS.webAddress, "state.json")
        )?.address ?? null);

  return {
    capabilities: {
      diagramRenderer: "readable-fallback",
      markdownRenderer: "bun-markdown",
      phonePreviewAvailable: connectorOn && pairedPhones > 0,
      platform:
        options.platform ?? (WINDOWS ? "windows" : isMac ? "mac" : "other"),
      publicActivationBlockedReason: PUBLIC_ARTIFACT_BLOCKED_REASON,
      publicSharingEnabled: PUBLIC_ARTIFACT_HOSTING_ENABLED,
      standaloneHtml: true,
      transport: {
        connectorOn,
        dedicatedPublishingOrigin: null,
        macLinkKeyed,
        pairedPhones,
        webAddress,
      },
    },
    designSkills: {
      installed,
      offerState: preferences.designSkillOffer,
      preferredAvailable,
      shouldOfferFrontendDesign,
    },
    preferences,
    recentDrafts: listArtifactDrafts(baseDir, 10),
  };
}
