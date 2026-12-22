import type { Context } from "hono";
import { Hono } from "hono";

import { ARTIFACTS_DIR } from "../../core/paths";
import { readPublishedRevision } from "../artifacts/artifact-publication";
import {
  publicPageHeadersOf,
  publicPageOf,
} from "../artifacts/artifact-render";
import { readArtifactRevision } from "../artifacts/artifact-store";
import { HEADERS, text } from "../connector/connector-http";
import { isPhoneClient, readOAuthState } from "../connector/oauth-store";
import type { Admitted } from "./auth";
import { isHisPhone } from "./sign-in-routes";

// `GET /p/:token`: the one page Life serves to anyone, an artifact he asked to publish, sandboxed by its headers
// (`publicPageHeadersOf`). A token that shows nothing answers the port's plain 404, whatever the reason.
//
// Paired-phone-only private artifact preview routes (`/artifacts/*`, behind `PUBLIC_PORT_ROUTES["his-app"]` and
// `isHisPhone`). Delivers the verified manifest and exact immutable snapshot bytes as a binary download attachment
// (`application/octet-stream`, never a served HTML page) over the existing authenticated paired channel.

export interface ArtifactRouteDeps {
  baseDir: string;
  isPairedPhone: (clientId: string) => boolean;
}

const defaultDeps: ArtifactRouteDeps = {
  baseDir: ARTIFACTS_DIR,
  isPairedPhone: (clientId) => isPhoneClient(readOAuthState(), clientId),
};

/** Non-executable binary attachment headers for paired-phone preview delivery. */
const previewAttachmentHeadersOf = (manifestDigest: string) => ({
  "cache-control": "no-store",
  "content-disposition": 'attachment; filename="artifact-preview.bin"',
  "content-type": "application/octet-stream",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "x-life-artifact-digest": manifestDigest,
  "x-robots-tag": "noindex, nofollow, noarchive",
});

/** Published artifact pages for anyone with the link, and private previews for the paired phone app alone. */
export function artifactRoutes(
  deps: ArtifactRouteDeps = defaultDeps
): Hono<Admitted> {
  const admitPhone = (c: Context<Admitted>) =>
    isHisPhone(c) && deps.isPairedPhone(c.get("auth").clientId);

  return new Hono<Admitted>()
    .get("/p/:token", (c) => {
      const shown = readPublishedRevision(c.req.param("token"), deps.baseDir);
      return shown
        ? new Response(
            publicPageOf(shown.documentHtml, shown.manifest.style.footer),
            { headers: publicPageHeadersOf(shown.manifest) }
          )
        : c.notFound();
    })
    .get("/artifacts/:artifactId/revisions/:revisionId/manifest", (c) => {
      if (!admitPhone(c)) {
        return text("phone only", 403);
      }
      const artifactId = c.req.param("artifactId");
      const revisionId = c.req.param("revisionId");
      const read = readArtifactRevision(artifactId, revisionId, deps.baseDir);
      if (!read.ok) {
        return text(
          read.reason === "integrity_mismatch"
            ? "artifact integrity check failed"
            : "not found",
          read.reason === "integrity_mismatch" ? 409 : 404
        );
      }
      return Response.json(
        { manifest: read.revision.manifest },
        {
          headers: {
            ...HEADERS,
            "x-life-artifact-digest": read.revision.manifest.digest,
          },
        }
      );
    })
    .get("/artifacts/:artifactId/revisions/:revisionId/preview", (c) => {
      if (!admitPhone(c)) {
        return text("phone only", 403);
      }
      const artifactId = c.req.param("artifactId");
      const revisionId = c.req.param("revisionId");
      const read = readArtifactRevision(artifactId, revisionId, deps.baseDir);
      if (!read.ok) {
        return text(
          read.reason === "integrity_mismatch"
            ? "artifact integrity check failed"
            : "not found",
          read.reason === "integrity_mismatch" ? 409 : 404
        );
      }
      return new Response(Buffer.from(read.revision.wrapperHtml, "utf8"), {
        headers: previewAttachmentHeadersOf(read.revision.manifest.digest),
        status: 200,
      });
    });
}
