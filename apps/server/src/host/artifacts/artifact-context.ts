import { existsSync } from "node:fs";
import { join } from "node:path";

import { readJson } from "../../core/files";
import { isOn } from "../../core/outputs";
import { ARTIFACTS_DIR } from "../../core/paths";
import { SECRET_DIRS, SECRETS } from "../../core/secret";
import type { ArtifactPreferences } from "../../wire/artifact-wire";
import { readOAuthState } from "../connector/oauth-store";
import { hostPlatform } from "../platform/host-platform";
import { readPublications } from "./artifact-publication";
import { listArtifactDrafts, readArtifactPreferences } from "./artifact-store";
import type { ArtifactDraftSummary } from "./artifact-store";

// What an agent reads before it makes an artifact: the owner's defaults, what this computer can do and what is public.
// Design skills are not here: a full turn's instructions name Life's own (`instructionsOf`, `runtimes/t3/t3-runtime.ts`),
// and his standing instructions reach every request.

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

const hostPlatformOf = (override?: string): string =>
  override ?? (hostPlatform.windows ? "windows" : "mac");

/**
 * The effective preferences, this computer's transport and preview readiness, what is public now and recent private drafts. Pure read.
 */
export function readArtifactCapabilities(
  options: {
    baseDir?: string;
    connectorOn?: boolean;
    macLinkKeyed?: boolean;
    pairedPhones?: number;
    platform?: string;
    webAddress?: string | null;
  } = {}
): ArtifactCapabilitiesSnapshot {
  const baseDir = options.baseDir ?? ARTIFACTS_DIR;
  const preferences = readArtifactPreferences(baseDir);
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
