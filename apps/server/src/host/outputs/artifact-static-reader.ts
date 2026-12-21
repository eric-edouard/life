import { clock } from "../../core/clock";
import { sha256Hex } from "../../core/hash";
import { MAX_ARTIFACT_SNAPSHOT_BYTES } from "../../wire/artifact-wire";
import { PUBLIC_ARTIFACT_HOSTING_ENABLED } from "./artifact-context";
import type { ArtifactPublicationState } from "./artifact-publication";
import { verifyArtifactAuthorizationSignature } from "./artifact-publication";
import { artifactResponseHeadersOf } from "./artifact-render";

// Isolated static reader for dedicated artifact publishing origins.
// Completely separate from the connector: no /mcp, no /files, no owner files, no directory listing, no fallback.
// Public activation defaults to PUBLIC_ARTIFACT_HOSTING_ENABLED (false) and fails closed until explicitly authorized
// and proved per host OS boundary.

const DEFAULT_MAX_CONCURRENT = 16;
const TRAVERSAL_OR_ENCODED = /%2e|%2f|%5c|\.\.|\/\/|\\/iu;

export interface ArtifactStaticReaderOptions {
  /** Connector hostname that must never be served by the static reader. */
  connectorHost?: string;
  /** Whether the connector/sharing switch is currently on. */
  isConnectorOn?: () => boolean;
  /** Dedicated publishing hostname (separate from connector). */
  publishingHost: string;
  /** Hard gate: defaults to PUBLIC_ARTIFACT_HOSTING_ENABLED (false). */
  publicEnabled?: boolean;
  /** Concurrency cap so a popular page cannot starve the connector. */
  maxConcurrent?: number;
  /** Clock override for deterministic expiry boundary testing. */
  now?: () => Date;
  /** Reads the verified publication state independently of mutable drafts. */
  readState: () => ArtifactPublicationState;
}

const bareHeaders = {
  "cache-control": "no-store",
  "content-type": "text/plain; charset=utf-8",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "x-robots-tag": "noindex, nofollow, noarchive",
};

const notFoundResponse = () =>
  new Response("not found", { headers: bareHeaders, status: 404 });

const normalizeHost = (raw: string | null | undefined): string | undefined => {
  if (raw === null || raw === undefined || raw === "") {
    return undefined;
  }
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed.includes(",") || trimmed.includes(" ")) {
    return undefined;
  }
  const colon = trimmed.indexOf(":");
  return colon === -1 ? trimmed : trimmed.slice(0, colon);
};

const isBlockedArtifactPath = (pathname: string): boolean =>
  TRAVERSAL_OR_ENCODED.test(pathname) ||
  pathname === "/" ||
  pathname.startsWith("/mcp") ||
  pathname.startsWith("/files") ||
  pathname.startsWith("/voice");

const checkReaderRequestGate = (
  req: Request,
  meta: { tlsSni?: string },
  opts: {
    connectorHost?: string;
    expectedHost?: string;
    isConnectorOn?: () => boolean;
    publicEnabled?: boolean;
  }
): Response | undefined => {
  if (!(opts.publicEnabled ?? PUBLIC_ARTIFACT_HOSTING_ENABLED)) {
    return notFoundResponse();
  }
  if (opts.isConnectorOn && !opts.isConnectorOn()) {
    return new Response("unavailable", { headers: bareHeaders, status: 503 });
  }
  if (
    opts.expectedHost === undefined ||
    opts.expectedHost === opts.connectorHost
  ) {
    return notFoundResponse();
  }
  if (normalizeHost(req.headers.get("host")) !== opts.expectedHost) {
    return notFoundResponse();
  }
  if (
    meta.tlsSni !== undefined &&
    normalizeHost(meta.tlsSni) !== opts.expectedHost
  ) {
    return notFoundResponse();
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    return new Response("method not allowed", {
      headers: { ...bareHeaders, allow: "GET, HEAD" },
      status: 405,
    });
  }
  return undefined;
};

const isAuthorizedRecordMatch = (
  record: NonNullable<ArtifactPublicationState["recordsByPath"][string]>,
  pathname: string,
  expectedHost: string
): boolean => {
  const { payload } = record.authorization;
  return (
    payload.path === pathname &&
    payload.origin.toLowerCase() === expectedHost &&
    payload.contentDigest === record.contentDigest &&
    payload.wrapperDigest === record.wrapperDigest &&
    payload.artifactId === record.artifactId &&
    payload.revisionId === record.revisionId &&
    payload.version === record.version &&
    payload.expiresAt === record.expiresAt
  );
};

const serveVerifiedArtifact = (
  req: Request,
  readState: () => ArtifactPublicationState,
  expectedHost: string,
  now: () => Date
): Response => {
  const { pathname } = new URL(req.url);
  if (isBlockedArtifactPath(pathname)) {
    return notFoundResponse();
  }
  const state = readState();
  if (state.emergencyDisabled) {
    return notFoundResponse();
  }
  const record = state.recordsByPath[pathname];
  if (
    !record ||
    record.status !== "active" ||
    record.origin.toLowerCase() !== expectedHost
  ) {
    return notFoundResponse();
  }
  const currentNow = now();
  if (
    record.expiresAt !== null &&
    currentNow.getTime() >= Date.parse(record.expiresAt)
  ) {
    return notFoundResponse();
  }
  if (
    !verifyArtifactAuthorizationSignature(
      record.authorization,
      state.trustedPhoneKeys
    ).ok ||
    !isAuthorizedRecordMatch(record, pathname, expectedHost)
  ) {
    return notFoundResponse();
  }
  const byteLength = Buffer.byteLength(record.wrapperHtml, "utf8");
  if (
    byteLength === 0 ||
    byteLength > MAX_ARTIFACT_SNAPSHOT_BYTES ||
    sha256Hex(record.wrapperHtml) !== record.authorization.payload.wrapperDigest
  ) {
    return notFoundResponse();
  }
  const headers = artifactResponseHeadersOf(record.contentDigest, {
    "content-length": String(byteLength),
  });
  return new Response(req.method === "HEAD" ? null : record.wrapperHtml, {
    headers,
    status: 200,
  });
};

/**
 * Creates a fail-closed isolated static reader handler.
 * Validates public gate, connector state, SNI + Host parity, method, path safety, Ed25519 signature,
 * immutable content digest, expiry at request time and concurrency limits.
 */
export function createIsolatedArtifactReader(
  options: ArtifactStaticReaderOptions
) {
  const expectedHost = normalizeHost(options.publishingHost);
  const connectorHost = normalizeHost(options.connectorHost);
  const maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
  let inFlight = 0;

  return (req: Request, meta: { tlsSni?: string } = {}): Response => {
    const blocked = checkReaderRequestGate(req, meta, {
      connectorHost,
      expectedHost,
      isConnectorOn: options.isConnectorOn,
      publicEnabled: options.publicEnabled,
    });
    if (blocked !== undefined) {
      return blocked;
    }
    if (inFlight >= maxConcurrent) {
      return new Response("busy", { headers: bareHeaders, status: 503 });
    }
    inFlight += 1;
    try {
      return serveVerifiedArtifact(
        req,
        options.readState,
        expectedHost ?? "",
        options.now ?? clock
      );
    } finally {
      inFlight -= 1;
    }
  };
}
