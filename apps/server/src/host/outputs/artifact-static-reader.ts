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
    const publicEnabled =
      options.publicEnabled ?? PUBLIC_ARTIFACT_HOSTING_ENABLED;
    if (!publicEnabled) {
      return notFoundResponse();
    }
    if (options.isConnectorOn && !options.isConnectorOn()) {
      return new Response("unavailable", { headers: bareHeaders, status: 503 });
    }
    if (expectedHost === undefined || expectedHost === connectorHost) {
      return notFoundResponse();
    }

    const hostHeader = normalizeHost(req.headers.get("host"));
    if (hostHeader === undefined || hostHeader !== expectedHost) {
      return notFoundResponse();
    }
    if (meta.tlsSni !== undefined) {
      const sni = normalizeHost(meta.tlsSni);
      if (sni === undefined || sni !== expectedHost) {
        return notFoundResponse();
      }
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      return new Response("method not allowed", {
        headers: { ...bareHeaders, allow: "GET, HEAD" },
        status: 405,
      });
    }

    if (inFlight >= maxConcurrent) {
      return new Response("busy", { headers: bareHeaders, status: 503 });
    }
    inFlight += 1;
    try {
      const rawUrl = new URL(req.url);
      if (
        TRAVERSAL_OR_ENCODED.test(rawUrl.pathname) ||
        rawUrl.pathname === "/" ||
        rawUrl.pathname.startsWith("/mcp") ||
        rawUrl.pathname.startsWith("/files") ||
        rawUrl.pathname.startsWith("/voice")
      ) {
        return notFoundResponse();
      }

      const state = options.readState();
      if (state.emergencyDisabled) {
        return notFoundResponse();
      }

      const record = state.recordsByPath[rawUrl.pathname];
      if (!record || record.status !== "active") {
        return notFoundResponse();
      }
      if (record.origin.toLowerCase() !== expectedHost) {
        return notFoundResponse();
      }

      const now = (options.now ?? clock)();
      if (
        record.expiresAt !== null &&
        now.getTime() >= Date.parse(record.expiresAt)
      ) {
        return notFoundResponse();
      }

      const sig = verifyArtifactAuthorizationSignature(
        record.authorization,
        state.trustedPhoneKeys
      );
      if (!sig.ok) {
        return notFoundResponse();
      }

      const { payload } = record.authorization;
      if (
        payload.path !== rawUrl.pathname ||
        payload.origin.toLowerCase() !== expectedHost ||
        payload.contentDigest !== record.contentDigest ||
        payload.wrapperDigest !== record.wrapperDigest ||
        payload.artifactId !== record.artifactId ||
        payload.revisionId !== record.revisionId ||
        payload.version !== record.version ||
        payload.expiresAt !== record.expiresAt
      ) {
        return notFoundResponse();
      }

      const byteLength = Buffer.byteLength(record.wrapperHtml, "utf8");
      if (
        byteLength === 0 ||
        byteLength > MAX_ARTIFACT_SNAPSHOT_BYTES ||
        sha256Hex(record.wrapperHtml) !== payload.wrapperDigest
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
    } finally {
      inFlight -= 1;
    }
  };
}
