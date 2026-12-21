import { afterEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  applySignedArtifactAuthorization,
  ArtifactPublicationState,
  artifactStatusReportOf,
  engageArtifactEmergencyDisable,
  generateSecretArtifactPath,
  signArtifactAuthorization,
} from "./artifact-publication";
import { createIsolatedArtifactReader } from "./artifact-static-reader";
import { readArtifactRevision, saveArtifactDraft } from "./artifact-store";

const tempDirs: string[] = [];
const makeTempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-pub-test-"));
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

const makePhoneKeypair = () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    privatePem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    publicPem: publicKey.export({ format: "pem", type: "spki" }).toString(),
  };
};

const nonce = () => randomBytes(16).toString("hex");
const PUBLISHING_HOST = "pub-a1b2c3d4.hostedbyme.example.test";
const CONNECTOR_HOST = "life-main.hostedbyme.example.test";

describe("artifact-publication and isolated static reader", () => {
  test("verifies phone-signed publish, replace, rotate, withdraw, clock boundaries, anti-replay and emergency disable", () => {
    const baseDir = makeTempDir();
    const phone = makePhoneKeypair();
    const attacker = makePhoneKeypair();
    const t0 = new Date("2026-12-20T12:00:00.000Z");
    const tExpiry = new Date("2026-12-22T12:00:00.000Z");

    const draft1 = saveArtifactDraft(
      {
        format: "markdown",
        source: "# Weekend Guide\n\nVersion 1.",
        title: "Weekend Guide",
      },
      { baseDir }
    );
    const snap1Read = readArtifactRevision(
      draft1.manifest.artifactId,
      draft1.manifest.revisionId,
      baseDir
    );
    expect(snap1Read.ok).toBe(true);
    if (!snap1Read.ok) {
      return;
    }
    const snap1 = snap1Read.revision;

    let state = ArtifactPublicationState.parse({
      trustedPhoneKeys: { "phone-1": phone.publicPem },
    });

    const secretPath = generateSecretArtifactPath();
    expect(secretPath).toMatch(/^\/s\/[0-9a-f]{32}$/);

    // Untrusted key (e.g. host agent forging a keypair) is refused.
    const forged = signArtifactAuthorization(
      {
        artifactId: snap1.manifest.artifactId,
        contentDigest: snap1.manifest.digest,
        expiresAt: tExpiry.toISOString(),
        issuedAt: t0.toISOString(),
        metadataMode: "generic",
        nonce: nonce(),
        operation: "publish",
        origin: PUBLISHING_HOST,
        path: secretPath,
        revisionId: snap1.manifest.revisionId,
        urlMode: "secret",
        version: 1,
        wrapperDigest: snap1.manifest.wrapperDigest,
      },
      "phone-1",
      attacker.privatePem
    );
    expect(
      applySignedArtifactAuthorization(state, forged, {
        connectorOriginHost: CONNECTOR_HOST,
        expectedOrigin: PUBLISHING_HOST,
        now: t0,
        snapshot: snap1,
      })
    ).toMatchObject({ code: "invalid_signature", ok: false });

    // Publishing onto the connector hostname is refused.
    const onConnector = signArtifactAuthorization(
      {
        artifactId: snap1.manifest.artifactId,
        contentDigest: snap1.manifest.digest,
        expiresAt: tExpiry.toISOString(),
        issuedAt: t0.toISOString(),
        metadataMode: "generic",
        nonce: nonce(),
        operation: "publish",
        origin: CONNECTOR_HOST,
        path: secretPath,
        revisionId: snap1.manifest.revisionId,
        urlMode: "secret",
        version: 1,
        wrapperDigest: snap1.manifest.wrapperDigest,
      },
      "phone-1",
      phone.privatePem
    );
    expect(
      applySignedArtifactAuthorization(state, onConnector, {
        connectorOriginHost: CONNECTOR_HOST,
        expectedOrigin: CONNECTOR_HOST,
        now: t0,
        snapshot: snap1,
      })
    ).toMatchObject({ code: "connector_origin_forbidden", ok: false });

    // Valid phone-signed publish succeeds.
    const pub1Auth = signArtifactAuthorization(
      {
        artifactId: snap1.manifest.artifactId,
        contentDigest: snap1.manifest.digest,
        expiresAt: tExpiry.toISOString(),
        issuedAt: t0.toISOString(),
        metadataMode: "generic",
        nonce: nonce(),
        operation: "publish",
        origin: PUBLISHING_HOST,
        path: secretPath,
        revisionId: snap1.manifest.revisionId,
        urlMode: "secret",
        version: 1,
        wrapperDigest: snap1.manifest.wrapperDigest,
      },
      "phone-1",
      phone.privatePem
    );
    const pub1 = applySignedArtifactAuthorization(state, pub1Auth, {
      connectorOriginHost: CONNECTOR_HOST,
      expectedOrigin: PUBLISHING_HOST,
      now: t0,
      snapshot: snap1,
    });
    expect(pub1.ok).toBe(true);
    if (!pub1.ok) {
      return;
    }
    state = pub1.state;

    // Replay of the exact same authorization is refused.
    expect(
      applySignedArtifactAuthorization(state, pub1Auth, {
        connectorOriginHost: CONNECTOR_HOST,
        expectedOrigin: PUBLISHING_HOST,
        now: t0,
        snapshot: snap1,
      })
    ).toMatchObject({ code: "replayed_nonce", ok: false });

    // Tampered snapshot (edit after preview) is refused, keeping v1 intact.
    const draft2 = saveArtifactDraft(
      {
        artifactId: snap1.manifest.artifactId,
        format: "markdown",
        source: "# Weekend Guide\n\nVersion 2 (edited).",
        title: "Weekend Guide",
      },
      { baseDir }
    );
    const snap2Read = readArtifactRevision(
      draft2.manifest.artifactId,
      draft2.manifest.revisionId,
      baseDir
    );
    expect(snap2Read.ok).toBe(true);
    if (!snap2Read.ok) {
      return;
    }
    const snap2 = snap2Read.revision;
    const mismatchReplace = signArtifactAuthorization(
      {
        artifactId: snap1.manifest.artifactId,
        contentDigest: snap1.manifest.digest,
        expiresAt: null,
        issuedAt: t0.toISOString(),
        metadataMode: "generic",
        nonce: nonce(),
        operation: "replace",
        origin: PUBLISHING_HOST,
        path: secretPath,
        revisionId: snap2.manifest.revisionId,
        urlMode: "secret",
        version: 2,
        wrapperDigest: snap1.manifest.wrapperDigest,
      },
      "phone-1",
      phone.privatePem
    );
    expect(
      applySignedArtifactAuthorization(state, mismatchReplace, {
        connectorOriginHost: CONNECTOR_HOST,
        expectedOrigin: PUBLISHING_HOST,
        now: t0,
        snapshot: snap2,
      })
    ).toMatchObject({ code: "digest_mismatch", ok: false });
    expect(state.recordsByPath[secretPath]?.revisionId).toBe(
      snap1.manifest.revisionId
    );

    // Hard-off default reader refuses everything even with valid signed state.
    const defaultOffReader = createIsolatedArtifactReader({
      connectorHost: CONNECTOR_HOST,
      publishingHost: PUBLISHING_HOST,
      readState: () => state,
    });
    expect(
      defaultOffReader(
        new Request(`https://${PUBLISHING_HOST}${secretPath}`, {
          headers: { host: PUBLISHING_HOST },
        }),
        { tlsSni: PUBLISHING_HOST }
      ).status
    ).toBe(404);

    // Status report always separates local, published (off while gate disabled) and externallyVerified.
    expect(
      artifactStatusReportOf({
        artifactId: snap1.manifest.artifactId,
        externallyVerified: true,
        hasLocalDraft: true,
        now: t0,
        publicationState: state,
      })
    ).toMatchObject({
      externallyVerified: false,
      local: "draft",
      published: "off",
    });

    // Synthetic enabled reader verifies SNI+Host, methods, paths, clock boundaries, tamper checks and connector switch.
    let currentNow = t0;
    let connectorEnabled = true;
    const reader = createIsolatedArtifactReader({
      connectorHost: CONNECTOR_HOST,
      isConnectorOn: () => connectorEnabled,
      now: () => currentNow,
      publicEnabled: true,
      publishingHost: PUBLISHING_HOST,
      readState: () => state,
    });

    const okRes = reader(
      new Request(`https://${PUBLISHING_HOST}${secretPath}`, {
        headers: { host: PUBLISHING_HOST },
      }),
      { tlsSni: PUBLISHING_HOST }
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("cache-control")).toBe("no-store");
    expect(okRes.headers.get("referrer-policy")).toBe("no-referrer");
    expect(okRes.headers.get("x-frame-options")).toBe("DENY");
    expect(okRes.headers.get("x-robots-tag")).toContain("noindex");

    // SNI mismatch, Host mismatch, connector path, traversal and POST are all refused.
    expect(
      reader(
        new Request(`https://${PUBLISHING_HOST}${secretPath}`, {
          headers: { host: PUBLISHING_HOST },
        }),
        { tlsSni: CONNECTOR_HOST }
      ).status
    ).toBe(404);
    expect(
      reader(
        new Request(`https://${PUBLISHING_HOST}${secretPath}`, {
          headers: { host: CONNECTOR_HOST },
        }),
        { tlsSni: PUBLISHING_HOST }
      ).status
    ).toBe(404);
    expect(
      reader(
        new Request(`https://${PUBLISHING_HOST}/mcp`, {
          headers: { host: PUBLISHING_HOST },
        }),
        { tlsSni: PUBLISHING_HOST }
      ).status
    ).toBe(404);
    expect(
      reader(
        new Request(`https://${PUBLISHING_HOST}/../source.txt`, {
          headers: { host: PUBLISHING_HOST },
        }),
        { tlsSni: PUBLISHING_HOST }
      ).status
    ).toBe(404);
    expect(
      reader(
        new Request(`https://${PUBLISHING_HOST}${secretPath}`, {
          headers: { host: PUBLISHING_HOST },
          method: "POST",
        }),
        { tlsSni: PUBLISHING_HOST }
      ).status
    ).toBe(405);

    // Connector off disables serving immediately.
    connectorEnabled = false;
    expect(
      reader(
        new Request(`https://${PUBLISHING_HOST}${secretPath}`, {
          headers: { host: PUBLISHING_HOST },
        }),
        { tlsSni: PUBLISHING_HOST }
      ).status
    ).toBe(503);
    connectorEnabled = true;

    // Exact expiry boundary is enforced on every request.
    currentNow = tExpiry;
    expect(
      reader(
        new Request(`https://${PUBLISHING_HOST}${secretPath}`, {
          headers: { host: PUBLISHING_HOST },
        }),
        { tlsSni: PUBLISHING_HOST }
      ).status
    ).toBe(404);
    currentNow = t0;

    // Rotate moves to a new link (no expiry) and retires the old path permanently (404, no redirect).
    const rotatedPath = "/p/kyoto-weekend";
    const rotateAuth = signArtifactAuthorization(
      {
        artifactId: snap2.manifest.artifactId,
        contentDigest: snap2.manifest.digest,
        expiresAt: null,
        issuedAt: t0.toISOString(),
        metadataMode: "generic",
        nonce: nonce(),
        operation: "rotate",
        origin: PUBLISHING_HOST,
        path: rotatedPath,
        revisionId: snap2.manifest.revisionId,
        urlMode: "readable",
        version: 2,
        wrapperDigest: snap2.manifest.wrapperDigest,
      },
      "phone-1",
      phone.privatePem
    );
    const rotated = applySignedArtifactAuthorization(state, rotateAuth, {
      connectorOriginHost: CONNECTOR_HOST,
      expectedOrigin: PUBLISHING_HOST,
      now: t0,
      snapshot: snap2,
    });
    expect(rotated.ok).toBe(true);
    if (!rotated.ok) {
      return;
    }
    state = rotated.state;
    expect(
      reader(
        new Request(`https://${PUBLISHING_HOST}${secretPath}`, {
          headers: { host: PUBLISHING_HOST },
        }),
        { tlsSni: PUBLISHING_HOST }
      ).status
    ).toBe(404);
    expect(
      reader(
        new Request(`https://${PUBLISHING_HOST}${rotatedPath}`, {
          headers: { host: PUBLISHING_HOST },
        }),
        { tlsSni: PUBLISHING_HOST }
      ).status
    ).toBe(200);

    // Substituting wrapperHtml + wrapperDigest in stored state without phone private key fails closed.
    const rotatedRecord = state.recordsByPath[rotatedPath];
    if (!rotatedRecord) {
      throw new Error("missing rotated publication record");
    }
    const tamperedState: ArtifactPublicationState = {
      ...state,
      recordsByPath: {
        ...state.recordsByPath,
        [rotatedPath]: {
          ...rotatedRecord,
          wrapperDigest: "0".repeat(64),
          wrapperHtml: "<html>injected</html>",
        },
      },
    };
    const tamperedReader = createIsolatedArtifactReader({
      connectorHost: CONNECTOR_HOST,
      publicEnabled: true,
      publishingHost: PUBLISHING_HOST,
      readState: () => tamperedState,
    });
    expect(
      tamperedReader(
        new Request(`https://${PUBLISHING_HOST}${rotatedPath}`, {
          headers: { host: PUBLISHING_HOST },
        }),
        { tlsSni: PUBLISHING_HOST }
      ).status
    ).toBe(404);

    // Withdraw retires the readable path so neither it nor the old secret path can ever be revived.
    const withdrawAuth = signArtifactAuthorization(
      {
        artifactId: snap2.manifest.artifactId,
        contentDigest: snap2.manifest.digest,
        expiresAt: null,
        issuedAt: t0.toISOString(),
        metadataMode: "generic",
        nonce: nonce(),
        operation: "withdraw",
        origin: PUBLISHING_HOST,
        path: rotatedPath,
        revisionId: snap2.manifest.revisionId,
        urlMode: "readable",
        version: 3,
        wrapperDigest: snap2.manifest.wrapperDigest,
      },
      "phone-1",
      phone.privatePem
    );
    const withdrawn = applySignedArtifactAuthorization(state, withdrawAuth, {
      connectorOriginHost: CONNECTOR_HOST,
      expectedOrigin: PUBLISHING_HOST,
      now: t0,
    });
    expect(withdrawn.ok).toBe(true);
    if (!withdrawn.ok) {
      return;
    }
    state = withdrawn.state;
    expect(
      reader(
        new Request(`https://${PUBLISHING_HOST}${rotatedPath}`, {
          headers: { host: PUBLISHING_HOST },
        }),
        { tlsSni: PUBLISHING_HOST }
      ).status
    ).toBe(404);

    // Attempt to revive withdrawn path with fresh version & nonce is refused.
    const reviveAuth = signArtifactAuthorization(
      {
        artifactId: snap2.manifest.artifactId,
        contentDigest: snap2.manifest.digest,
        expiresAt: null,
        issuedAt: t0.toISOString(),
        metadataMode: "generic",
        nonce: nonce(),
        operation: "publish",
        origin: PUBLISHING_HOST,
        path: rotatedPath,
        revisionId: snap2.manifest.revisionId,
        urlMode: "readable",
        version: 4,
        wrapperDigest: snap2.manifest.wrapperDigest,
      },
      "phone-1",
      phone.privatePem
    );
    expect(
      applySignedArtifactAuthorization(state, reviveAuth, {
        connectorOriginHost: CONNECTOR_HOST,
        expectedOrigin: PUBLISHING_HOST,
        now: t0,
        snapshot: snap2,
      })
    ).toMatchObject({ code: "retired_path", ok: false });

    // Emergency disable stops serving without granting reactivation.
    state = engageArtifactEmergencyDisable(state);
    const freshPath = generateSecretArtifactPath();
    const afterEmergency = signArtifactAuthorization(
      {
        artifactId: snap2.manifest.artifactId,
        contentDigest: snap2.manifest.digest,
        expiresAt: null,
        issuedAt: t0.toISOString(),
        metadataMode: "generic",
        nonce: nonce(),
        operation: "publish",
        origin: PUBLISHING_HOST,
        path: freshPath,
        revisionId: snap2.manifest.revisionId,
        urlMode: "secret",
        version: 5,
        wrapperDigest: snap2.manifest.wrapperDigest,
      },
      "phone-1",
      phone.privatePem
    );
    expect(
      applySignedArtifactAuthorization(state, afterEmergency, {
        connectorOriginHost: CONNECTOR_HOST,
        expectedOrigin: PUBLISHING_HOST,
        now: t0,
        snapshot: snap2,
      })
    ).toMatchObject({ code: "emergency_disabled", ok: false });
  });
});
