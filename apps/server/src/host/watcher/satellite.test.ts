import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Hono } from "hono";
import { generateKeyPair, SignJWT } from "jose";
import { z } from "zod";

import { sha256Hasher } from "../../core/hash";
import { LOG_DIR, setLogDir, timedLocalModel } from "../../core/log";
import { setSettings, settings } from "../../core/settings";
import type { Evidence } from "../../memory/units/gather";
import {
  readDescriptionDetails,
  readHandled,
  writeDescriptions,
} from "../../sources/photos/photos-descriptions";
import {
  clearDirtyPhotoDays,
  clearDirtyPhotoDaysIfUnchanged,
  readDirtyPhotoDayGenerations,
  readDirtyPhotoDays,
  readSatellitePhotoEvents,
  readSatellitePhotoHolding,
  readSatellitePhotoNewest,
  readSatellitePhotoOffsets,
  SatellitePhotosBatch,
  upsertSatellitePhotos,
} from "../../sources/photos/photos-satellite";
import { toAppleS } from "../../sources/shared/normalize";
import { settingDefinitionOf } from "../../wire/settings/setting-definitions";
import {
  parseSatellitePairLink,
  runSatelliteCli,
} from "../commands/satellite-command";
import { createIssuer, pair } from "../connector/oauth";
import {
  exportMoveOAuthHandoff,
  mergeMoveOAuthHandoff,
} from "../connector/oauth-handoff";
import {
  isSatelliteClient,
  isPairedToken,
  readOAuthState,
  revokePairedApp,
  updateOAuthState,
} from "../connector/oauth-store";
import {
  cleanComputerName,
  encodeSatellitePairKey,
} from "../connector/satellite-pair-key";
import { readSatelliteStatus } from "../connector/satellite-status";
import type { Admitted } from "../http/auth";
import { admittedPort, ownerTokens } from "../http/auth";
import { satelliteRoutes } from "../http/satellite-routes";
import { reprocessDirtyPhotoDays } from "../night/backfill";
import { clearProcessedNightlyDirtyPhotos } from "../night/nightly";
import {
  isScreenLookExcluded,
  screenWords,
} from "../processes/remember-screen";
import { disconnectSatelliteOnPrimary } from "../settings/satellite-disconnect";
import {
  countAcknowledgedPhotos,
  flushScreenSpoolOnce,
  keepSatelliteScreenLook,
  sendSatelliteHeartbeat,
  syncPhotosPass,
} from "./satellite-runner";
import type { SatelliteFetch } from "./satellite-store";
import {
  appendScreenSpool,
  commitPhotoSyncBatch,
  ensureValidAccessToken,
  markPendingPhotoBatch,
  purgeSatelliteAuthAndSpool,
  readNextScreenSeq,
  readPendingScreenBatch,
  readSatelliteConfig,
  readSatelliteToken,
  readScreenSpool,
  readSyncedPhotoHashes,
  SatelliteConfig,
  satellitePaths,
  writePendingScreenBatch,
  writeSatelliteConfig,
  writeSatelliteToken,
  writeScreenSpool,
} from "./satellite-store";

const ORIGIN = "https://life.example.test";
const RESOURCE = `${ORIGIN}/mcp`;
const REDIRECT = "http://127.0.0.1/cb";

const tmpDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = join(tmpdir(), `${prefix}-${randomBytes(6).toString("hex")}`);
  mkdirSync(dir, { recursive: true });
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  setLogDir(LOG_DIR);
  for (const d of tmpDirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

async function issueClientTokens(
  issuer: ReturnType<typeof createIssuer>,
  {
    agent,
    code,
    phoneProof,
    satelliteProof,
  }: {
    agent?: string;
    code: string;
    phoneProof?: string;
    satelliteProof?: string;
  }
) {
  const regRes = await issuer.app.request(`${ORIGIN}/auth/oauth2/register`, {
    body: JSON.stringify({
      client_name:
        agent !== undefined && agent !== ""
          ? `Agent ${agent}`
          : satelliteProof !== undefined && satelliteProof !== ""
            ? "Satellite"
            : "App",
      redirect_uris: [REDIRECT],
    }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  expect(regRes.status).toBe(201);
  const { client_id } = z
    .object({ client_id: z.string() })
    .parse(await regRes.json());
  const verifier = randomBytes(32).toString("base64url");
  const challenge = sha256Hasher().update(verifier).digest("base64url");
  const form = new FormData();
  form.set("client_id", client_id);
  form.set("code_challenge", challenge);
  form.set("code_challenge_method", "S256");
  form.set("pairing", code);
  form.set("redirect_uri", REDIRECT);
  form.set("resource", RESOURCE);
  form.set("response_type", "code");
  if (phoneProof !== undefined && phoneProof !== "") {
    form.set("phoneProof", phoneProof);
  }
  if (satelliteProof !== undefined && satelliteProof !== "") {
    form.set("satelliteProof", satelliteProof);
  }

  const authRes = await issuer.app.request(`${ORIGIN}/auth/oauth2/authorize`, {
    body: form,
    method: "POST",
  });
  if (authRes.status !== 302) {
    return { clientId: client_id, refused: true as const };
  }
  const location = authRes.headers.get("location");
  if (location === null || location === "") {
    throw new Error("missing redirect location");
  }
  const authCode = new URL(location).searchParams.get("code");
  if (authCode === null || authCode === "") {
    throw new Error("missing authorization code");
  }
  const tokRes = await issuer.app.request(`${ORIGIN}/auth/oauth2/token`, {
    body: new URLSearchParams({
      client_id,
      code: authCode,
      code_verifier: verifier,
      grant_type: "authorization_code",
      redirect_uri: REDIRECT,
      resource: RESOURCE,
    }),
    method: "POST",
  });
  expect(tokRes.status).toBe(200);
  const tok = z
    .object({
      access_token: z.string(),
      expires_in: z.number(),
      refresh_token: z.string(),
    })
    .parse(await tokRes.json());
  return {
    accessToken: tok.access_token,
    clientId: client_id,
    expiresIn: tok.expires_in,
    refused: false as const,
    refreshToken: tok.refresh_token,
  };
}

describe("satellite auth, admission, move handoff & refresh classification", () => {
  test("satellite pairing requires single-use proof, enforces least privilege, and is excluded from move OAuth handoff", async () => {
    const prevOAuth = readOAuthState();
    const issuer = createIssuer(ORIGIN, RESOURCE);
    const verify = ownerTokens({
      isPaired: isPairedToken,
      issuer: issuer.issuer,
      jwks: issuer.jwks,
      ownerSub: issuer.owner,
      resource: RESOURCE,
    });
    const routes = new Hono<Admitted>()
      .route("/", satelliteRoutes())
      .get("/mcp", (c) => c.text("mcp-ok"))
      .post("/admin/run", (c) => c.text("admin-ok"));
    const app = admittedPort(routes, verify);

    try {
      // 1. Ordinary code cannot mint satellite client even with a guessed proof.
      const ordinaryCode = pair();
      const fakeSat = await issueClientTokens(issuer, {
        code: ordinaryCode,
        satelliteProof: randomBytes(32).toString("base64url"),
      });
      expect(fakeSat.refused).toBe(true);

      // 2. Satellite pairing cannot be combined with phone or agent.
      const satProof = randomBytes(32).toString("base64url");
      expect(() => pair("worker", Date.now(), undefined, satProof)).toThrow();
      expect(() =>
        pair(
          undefined,
          Date.now(),
          randomBytes(32).toString("base64url"),
          satProof
        )
      ).toThrow();

      // 3. Valid satellite pairing succeeds and grants ONLY /satellite/* access.
      const satCode = pair(undefined, Date.now(), undefined, satProof);
      const sat = await issueClientTokens(issuer, {
        code: satCode,
        satelliteProof: satProof,
      });
      expect(sat.refused).toBe(false);
      if (sat.refused) return;
      expect(isSatelliteClient(readOAuthState(), sat.clientId)).toBe(true);

      // Satellite admitted on /satellite/config, refused on /mcp and /admin/run.
      const cfgRes = await app.request(`${ORIGIN}/satellite/config`, {
        headers: { authorization: `Bearer ${sat.accessToken}` },
      });
      expect(cfgRes.status).toBe(200);
      expect(
        (
          await app.request(`${ORIGIN}/mcp`, {
            headers: { authorization: `Bearer ${sat.accessToken}` },
          })
        ).status
      ).toBe(403);
      expect(
        (
          await app.request(`${ORIGIN}/admin/run`, {
            headers: { authorization: `Bearer ${sat.accessToken}` },
            method: "POST",
          })
        ).status
      ).toBe(403);

      // 4. Ordinary /mcp client is refused on /satellite/config.
      const plainCode = pair();
      const plain = await issueClientTokens(issuer, { code: plainCode });
      expect(plain.refused).toBe(false);
      if (plain.refused) return;
      expect(
        (
          await app.request(`${ORIGIN}/satellite/config`, {
            headers: { authorization: `Bearer ${plain.accessToken}` },
          })
        ).status
      ).toBe(403);

      // 5. Move OAuth handoff strictly excludes satellite clients & refresh grants.
      const exported = exportMoveOAuthHandoff();
      expect(exported.clients[sat.clientId]).toBeUndefined();
      expect(
        Object.values(exported.refresh).some((r) => r.client === sat.clientId)
      ).toBe(false);
      expect(exported.clients[plain.clientId]).toBeDefined();
      const merged = mergeMoveOAuthHandoff({
        clients: {
          [sat.clientId]: { name: "Escalated", redirects: [REDIRECT] },
        },
        refresh: {},
      });
      expect(merged.clientsMerged).toBe(0);
      expect(isSatelliteClient(readOAuthState(), sat.clientId)).toBe(true);

      // 6. Refresh pruning on a still-paired client returns reauth_required (preserves spool),
      //    while revocation returns client_revoked (purges spool).
      const satRoot = makeTmp("sat-root");
      writeSatelliteConfig(
        { collectors: { photos: true, screenWords: true }, origin: ORIGIN },
        satRoot
      );
      writeSatelliteToken(
        {
          accessToken: sat.accessToken,
          clientId: sat.clientId,
          expiresAt: Date.now() - 1000,
          refreshToken: "lost-or-pruned-refresh-token",
          status: "ok",
        },
        satRoot
      );
      appendScreenSpool(
        {
          app: "com.test",
          appName: "Test",
          at: new Date().toISOString(),
          lines: ["keep me"],
          title: "Doc",
        },
        satRoot
      );
      const mockFetch = (url: string | URL | Request, init?: RequestInit) =>
        Promise.resolve(
          issuer.app.request(
            url instanceof Request
              ? url
              : url instanceof URL
                ? url.toString()
                : url,
            init
          )
        );

      const reauth = await ensureValidAccessToken({
        fetchFn: mockFetch,
        root: satRoot,
      });
      expect(reauth.state).toBe("reauth_required");
      expect(readScreenSpool(satRoot).length).toBe(1);

      // Now revoke satellite client -> client_revoked purges token + spool.
      revokePairedApp(sat.clientId, "owner", "terminal");
      writeSatelliteToken(
        {
          accessToken: sat.accessToken,
          clientId: sat.clientId,
          expiresAt: Date.now() - 1000,
          refreshToken: sat.refreshToken,
          status: "ok",
        },
        satRoot
      );
      const revoked = await ensureValidAccessToken({
        fetchFn: mockFetch,
        root: satRoot,
      });
      expect(revoked.state).toBe("revoked");
      expect(readScreenSpool(satRoot).length).toBe(0);
    } finally {
      // The issuer caches its signing key across test files. Keep the synthetic public/private pair together.
      updateOAuthState(({ key }) => ({
        ...prevOAuth,
        key: prevOAuth.key ?? key,
      }));
    }
  });

  test("ownerTokens rejects every pair of conflicting client kinds", async () => {
    const { privateKey, publicKey } = await generateKeyPair("EdDSA");
    const verify = ownerTokens({
      isPaired: () => true,
      issuer: ORIGIN,
      jwks: () => Promise.resolve(publicKey),
      ownerSub: "owner",
      resource: RESOURCE,
    });
    for (const claims of [
      { phone: true, satellite: true },
      { macApp: true, phone: true },
      { macApp: true, satellite: true },
      { macApp: true, agent: "worker" },
      { phone: true, agent: "worker" },
      { satellite: true, agent: "worker" },
    ]) {
      const bad = await new SignJWT({
        client_id: "c1",
        ...claims,
        scope: "life:read",
      })
        .setProtectedHeader({ alg: "EdDSA" })
        .setIssuer(ORIGIN)
        .setAudience(RESOURCE)
        .setSubject("owner")
        .setExpirationTime("1h")
        .sign(privateKey);
      const res = await verify(bad);
      expect("refusal" in res && res.refusal).toBe("forbidden");
    }
  });
});

describe("satellite photos store, strict validation & dirty-day reprocessing", () => {
  test("rejects mismatched description identity and reconstructs canonical events + holding/newest/offsets", () => {
    const bad = SatellitePhotosBatch.safeParse({
      removals: [],
      upserts: [
        {
          at: "2026-12-20T10:00:00.000Z",
          cloudGuid: "guid-1",
          description: {
            cloudGuid: "guid-WRONG",
            model: "qwen",
            text: "A beach.",
          },
          uuid: "U1",
        },
      ],
    });
    expect(bad.success).toBe(false);

    const dir = makeTmp("sat-photos");
    const dbPath = join(dir, "satellite-photos.sqlite");
    const descPath = join(dir, "photo-descriptions.sqlite");

    const res = upsertSatellitePhotos(
      SatellitePhotosBatch.parse({
        removals: [],
        upserts: [
          {
            at: "2026-12-10T08:00:00.000Z",
            cloudGuid: "guid-1",
            description: {
              cloudGuid: "guid-1",
              model: "qwen",
              text: "Sunrise over mountains.",
            },
            hasOffset: true,
            lat: 13.75,
            lon: 100.5,
            offsetSeconds: 25_200,
            place: "Bangkok",
            scenes: ["Sunrise"],
            uuid: "P1",
          },
        ],
      }),
      { dayOf: (iso) => iso.slice(0, 10), path: dbPath }
    );
    expect(res.upserted).toBe(1);
    expect(res.dirtyDays).toEqual(["2026-12-10"]);

    // Rejects description omitting cloudGuid when item has cloudGuid.
    expect(
      SatellitePhotosBatch.safeParse({
        removals: [],
        upserts: [
          {
            at: "2026-12-10T08:00:00.000Z",
            cloudGuid: "guid-1",
            description: { model: "qwen", text: "Missing guid." },
            uuid: "P2",
          },
        ],
      }).success
    ).toBe(false);

    expect(readSatellitePhotoHolding(dbPath)).toEqual({
      count: 1,
      earliest: "2026-12-10T08:00:00.000Z",
      noun: "photos",
    });
    expect(readSatellitePhotoNewest(dbPath)).toEqual({
      at: "2026-12-10T08:00:00.000Z",
    });
    expect(
      readSatellitePhotoOffsets(
        new Date("2026-12-01T00:00:00Z"),
        new Date("2026-12-31T00:00:00Z"),
        dbPath
      )
    ).toEqual([{ at: "2026-12-10T08:00:00.000Z", offset: 420 }]);

    const events = readSatellitePhotoEvents(
      new Date("2026-12-01T00:00:00Z"),
      new Date("2026-12-31T00:00:00Z"),
      { descriptions: descPath, path: dbPath }
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.id).toBe("photos:P1");
    expect(events[0]?.photo?.offset).toBe(25_200);
    expect(events[0]?.text).toContain("Bangkok");
    expect(events[0]?.text).toContain("described: Sunrise over mountains.");

    // Concurrent upsert bumps dirty_days generation so an in-flight snapshot does NOT erase the new change.
    const snap = readDirtyPhotoDayGenerations(dbPath);
    upsertSatellitePhotos(
      SatellitePhotosBatch.parse({
        removals: [],
        upserts: [{ at: "2026-12-10T09:00:00.000Z", uuid: "P1-NEW" }],
      }),
      { dayOf: (iso) => iso.slice(0, 10), path: dbPath }
    );
    clearDirtyPhotoDaysIfUnchanged(snap, ["2026-12-10"], dbPath);
    expect(readDirtyPhotoDays(dbPath)).toEqual(["2026-12-10"]);

    // Capture-date move marks BOTH old and new days dirty; removal marks current day dirty.
    clearDirtyPhotoDays(["2026-12-10"], dbPath);
    const moved = upsertSatellitePhotos(
      SatellitePhotosBatch.parse({
        removals: [],
        upserts: [{ at: "2026-12-15T08:00:00.000Z", uuid: "P1" }],
      }),
      { dayOf: (iso) => iso.slice(0, 10), path: dbPath }
    );
    expect(moved.dirtyDays).toEqual(["2026-12-10", "2026-12-15"]);

    const removed = upsertSatellitePhotos(
      SatellitePhotosBatch.parse({ removals: ["P1", "P1-NEW"], upserts: [] }),
      { dayOf: (iso) => iso.slice(0, 10), path: dbPath }
    );
    expect(removed.removed).toBe(2);
    expect(readSatellitePhotoHolding(dbPath).count).toBe(0);
  });

  test("reprocessDirtyPhotoDays covers completed weeks AND post-state.to gap, clearing only after commit", async () => {
    const dir = makeTmp("dirty-reprocess");
    const dbPath = join(dir, "satellite-photos.sqlite");
    const prevSettings = settings();
    setSettings({
      photos: { ...prevSettings.photos, source: "satellite" },
      sources: [...new Set([...prevSettings.sources, "photos"])],
    });
    try {
      // Today = 2026-12-26 (cutoff = 2026-12-18).
      // 2026-11-10 is inside a completed week <= state.to (2026-12-01);
      // 2026-12-12 is in the post-state.to gap (> 2026-12-01 and <= 2026-12-18).
      upsertSatellitePhotos(
        SatellitePhotosBatch.parse({
          removals: [],
          upserts: [
            { at: "2026-11-10T10:00:00.000Z", uuid: "OLD1" },
            { at: "2026-12-12T10:00:00.000Z", uuid: "GAP1" },
          ],
        }),
        { dayOf: (iso) => iso.slice(0, 10), path: dbPath }
      );
      const ranWindows: string[] = [];
      const state = {
        from: "2026-11-01",
        to: "2026-12-01",
        weeks: { "2026-11-09": 12 },
      };
      const ok = await reprocessDirtyPhotoDays(
        new Date("2026-12-26T12:00:00.000Z"),
        state,
        () => Promise.resolve(true),
        {
          canStart: () => Promise.resolve(true),
          collect: (w) => {
            ranWindows.push(`${w.from}..${w.to}`);
            return Promise.resolve({ deferred: [], failed: 0 });
          },
          episodes: () => Promise.resolve({ failed: 0 }),
          evidence: (w) =>
            Promise.resolve({
              at: new Date("2026-12-26T12:00:00.000Z"),
              built: [],
              conversations: [],
              engine: undefined,
              events: [],
              failed: [],
              fileEvents: [],
              fileLines: new Map(),
              files: {
                calls: 0,
                copied: 0,
                described: 0,
                failed: 0,
                failedRefs: [],
                missing: [],
                model: "",
                ms: 0,
                read: 0,
                run: "",
                waiting: 0,
              },
              read: {},
              skipped: [],
              truth: {
                areas: [],
                chats: [],
                me: { text: "" },
                organizations: [],
                people: [],
                projects: [],
              },
              window: w,
            } satisfies Evidence),
          extract: () => Promise.resolve({ failed: 0 }),
          hear: () => Promise.resolve(undefined),
          summaries: () => Promise.resolve(true),
          zones: () => Promise.resolve({ deferred: [], gaps: [], runs: [] }),
        },
        { photosDbPath: dbPath }
      );
      expect(ok).toBe(true);
      expect(ranWindows.length).toBe(2);
      expect(readDirtyPhotoDays(dbPath)).toEqual([]);

      // Absent backfill approval (`state.from` unset): zero processing, dirty days retained untouched.
      upsertSatellitePhotos(
        {
          removals: [],
          upserts: [
            {
              at: "2026-10-15T10:00:00.000Z",
              favorite: false,
              hasOffset: false,
              isVideo: false,
              ocr: [],
              pictured: [],
              scenes: [],
              uuid: "UNAPPROVED_OLD",
            },
            {
              at: "2026-12-05T10:00:00.000Z",
              favorite: false,
              hasOffset: false,
              isVideo: false,
              ocr: [],
              pictured: [],
              scenes: [],
              uuid: "APPROVED_MID",
            },
          ],
        },
        { dayOf: (iso) => iso.slice(0, 10), path: dbPath }
      );
      const unapprovedWindows: string[] = [];
      const noApprovalState = { weeks: {} };
      const noopSteps = {
        canStart: () => Promise.resolve(true),
        collect: (w: { from: string; to: string }) => {
          unapprovedWindows.push(`${w.from}..${w.to}`);
          return Promise.resolve({ deferred: [], failed: 0 });
        },
        episodes: () => Promise.resolve({ failed: 0 }),
        evidence: (w: { from: string; to: string }) =>
          Promise.resolve({
            at: new Date("2026-12-26T12:00:00.000Z"),
            built: [],
            conversations: [],
            engine: undefined,
            events: [],
            failed: [],
            fileEvents: [],
            fileLines: new Map(),
            files: {
              calls: 0,
              copied: 0,
              described: 0,
              failed: 0,
              failedRefs: [],
              missing: [],
              model: "",
              ms: 0,
              read: 0,
              run: "",
              waiting: 0,
            },
            read: {},
            skipped: [],
            truth: {
              areas: [],
              chats: [],
              me: { text: "" },
              organizations: [],
              people: [],
              projects: [],
            },
            window: w,
          } satisfies Evidence),
        extract: () => Promise.resolve({ failed: 0 }),
        hear: () => Promise.resolve(undefined),
        summaries: () => Promise.resolve(true),
        zones: () => Promise.resolve({ deferred: [], gaps: [], runs: [] }),
      };
      await reprocessDirtyPhotoDays(
        new Date("2026-12-26T12:00:00.000Z"),
        noApprovalState,
        () => Promise.resolve(true),
        noopSteps,
        { photosDbPath: dbPath }
      );
      expect(unapprovedWindows).toEqual([]);
      expect(readDirtyPhotoDays(dbPath)).toEqual(["2026-10-15", "2026-12-05"]);

      // Narrower approval (`state.from = "2026-12-01"`): processes only 2026-12-05 and retains 2026-10-15.
      const narrowState = { from: "2026-12-01", weeks: {} };
      await reprocessDirtyPhotoDays(
        new Date("2026-12-26T12:00:00.000Z"),
        narrowState,
        () => Promise.resolve(true),
        noopSteps,
        { photosDbPath: dbPath }
      );
      expect(unapprovedWindows.length).toBe(1);
      expect(readDirtyPhotoDays(dbPath)).toEqual(["2026-10-15"]);

      // Disable Photos / switch to local before processing -> dirty days retained across BOTH backfill and nightly,
      // then processed and cleared once satellite Photos is re-enabled.
      upsertSatellitePhotos(
        {
          removals: [],
          upserts: [
            {
              at: "2026-12-24T10:00:00.000Z",
              favorite: false,
              hasOffset: false,
              isVideo: false,
              ocr: [],
              pictured: [],
              scenes: [],
              uuid: "RECENT_DISABLED",
            },
            {
              at: "2026-12-08T10:00:00.000Z",
              favorite: false,
              hasOffset: false,
              isVideo: false,
              ocr: [],
              pictured: [],
              scenes: [],
              uuid: "HIST_DISABLED",
            },
          ],
        },
        { dayOf: (iso) => iso.slice(0, 10), path: dbPath }
      );
      setSettings({
        photos: { ...prevSettings.photos, source: "local" },
        sources: prevSettings.sources.filter((s) => s !== "photos"),
      });
      const beforeDisableCount = unapprovedWindows.length;
      await reprocessDirtyPhotoDays(
        new Date("2026-12-26T12:00:00.000Z"),
        { from: "2026-12-01", weeks: {} },
        () => Promise.resolve(true),
        noopSteps,
        { photosDbPath: dbPath }
      );
      clearProcessedNightlyDirtyPhotos(
        readDirtyPhotoDayGenerations(dbPath),
        { from: "2026-12-20", to: "2026-12-26" },
        { failed: [], skipped: [] },
        dbPath
      );
      expect(unapprovedWindows.length).toBe(beforeDisableCount);
      expect(readDirtyPhotoDays(dbPath)).toEqual([
        "2026-10-15",
        "2026-12-08",
        "2026-12-24",
      ]);

      // Re-enable satellite Photos -> both backfill and nightly now process and clear their covered dirty days.
      setSettings({
        photos: { ...prevSettings.photos, source: "satellite" },
        sources: [...new Set([...prevSettings.sources, "photos"])],
      });
      await reprocessDirtyPhotoDays(
        new Date("2026-12-26T12:00:00.000Z"),
        { from: "2026-12-01", weeks: {} },
        () => Promise.resolve(true),
        noopSteps,
        { photosDbPath: dbPath }
      );
      clearProcessedNightlyDirtyPhotos(
        readDirtyPhotoDayGenerations(dbPath),
        { from: "2026-12-20", to: "2026-12-26" },
        { failed: [], skipped: [] },
        dbPath
      );
      expect(unapprovedWindows.length).toBe(beforeDisableCount + 1);
      expect(readDirtyPhotoDays(dbPath)).toEqual(["2026-10-15"]);
    } finally {
      setSettings(prevSettings);
    }
  });

  test("syncPhotosPass retries idempotently on failure and emits removals on disappearance", async () => {
    const satRoot = makeTmp("sat-photo-sync");
    writeSatelliteConfig(
      {
        collectors: { photos: true, screenWords: false },
        origin: ORIGIN,
        photosFrom: "2026-12-01",
      },
      satRoot
    );
    writeSatelliteToken(
      {
        accessToken: "tok",
        clientId: "c1",
        expiresAt: Date.now() + 3_600_000,
        refreshToken: "ref",
        status: "ok",
      },
      satRoot
    );

    const posted: { removals: string[]; upserts: { uuid: string }[] }[] = [];
    let failPost = true;
    const mockFetch = (url: string | URL | Request, init?: RequestInit) => {
      const u =
        url instanceof Request
          ? url.url
          : url instanceof URL
            ? url.toString()
            : url;
      if (u.endsWith("/satellite/config")) {
        return Promise.resolve(
          Response.json({
            photos: { enabled: true, from: "2026-12-01" },
            screen: { enabled: false, excludedApps: [] },
          })
        );
      }
      if (failPost) {
        return Promise.resolve(new Response("boom", { status: 503 }));
      }
      const raw = typeof init?.body === "string" ? init.body : "{}";
      posted.push(SatellitePhotosBatch.parse(JSON.parse(raw)));
      return Promise.resolve(Response.json({ ok: true }));
    };

    const item = {
      at: "2026-12-20T10:00:00.000Z",
      favorite: false,
      hasOffset: false,
      isVideo: false,
      ocr: [],
      pictured: [],
      scenes: [],
      uuid: "SYNC1",
    };

    // Failed push must NOT advance photo-sync-state.sqlite.
    const r1 = await syncPhotosPass({
      fetchFn: mockFetch,
      readItems: () => [item],
      root: satRoot,
    });
    expect(r1.state).toBe("transient");
    expect(readSyncedPhotoHashes(satRoot).get("SYNC1")?.contentHash).toBe(
      "__pending__"
    );

    // Retry succeeds and commits SYNC1.
    failPost = false;
    const r2 = await syncPhotosPass({
      fetchFn: mockFetch,
      readItems: () => [item],
      root: satRoot,
    });
    expect(r2.state).toBe("ok");
    expect(r2.upserted).toBe(1);
    expect(readSyncedPhotoHashes(satRoot).has("SYNC1")).toBe(true);

    // Photo disappears -> emitted in removals and deleted from sync state.
    const r3 = await syncPhotosPass({
      fetchFn: mockFetch,
      readItems: () => [],
      root: satRoot,
    });
    expect(r3.state).toBe("ok");
    expect(r3.removed).toBe(1);
    expect(posted.at(-1)?.removals).toEqual(["SYNC1"]);
    expect(readSyncedPhotoHashes(satRoot).size).toBe(0);
  });
});

describe("parked-Mac isolation & screen spool disposal", () => {
  test("setLogDir + recordStatus: false + timedLocalModel keep primary sentinel dirs untouched", async () => {
    const satRoot = makeTmp("sat-isolated");
    const satLogDir = join(satRoot, "log");
    const sentinelPrimary = makeTmp("primary-sentinel");
    setLogDir(satLogDir);

    // Exercise real timedLocalModel -> log("model.local") + screenWords({ recordStatus: false }).
    const answer = await timedLocalModel("describer", 1, () =>
      Promise.resolve("A sunny park.")
    );
    expect(answer).toBe("A sunny park.");

    const loop = screenWords({
      isOn: () => false,
      keep: () => undefined,
      recordStatus: false,
    });
    await loop.tick();

    expect(readdirSync(sentinelPrimary)).toEqual([]);
    expect(existsSync(satLogDir)).toBe(true);
    expect(readdirSync(satLogDir).some((f) => f.endsWith(".jsonl"))).toBe(true);
  });

  test("409 screen_disabled purges queued screen spool", async () => {
    const satRoot = makeTmp("sat-spool-409");
    writeSatelliteConfig(
      { collectors: { photos: false, screenWords: true }, origin: ORIGIN },
      satRoot
    );
    writeSatelliteToken(
      {
        accessToken: "tok",
        clientId: "c1",
        expiresAt: Date.now() + 3_600_000,
        refreshToken: "ref",
        status: "ok",
      },
      satRoot
    );
    appendScreenSpool(
      {
        app: "com.apple.Safari",
        appName: "Safari",
        at: new Date().toISOString(),
        lines: ["hello"],
        title: "Page",
      },
      satRoot
    );
    const res = await flushScreenSpoolOnce({
      fetchFn: () =>
        Promise.resolve(
          Response.json({ error: "screen_disabled" }, { status: 409 })
        ),
      root: satRoot,
    });
    expect(res).toBe("disabled");
    expect(readScreenSpool(satRoot)).toEqual([]);
  });

  test("pre-spool privacy filter blocks private windows & password managers, HTTPS is enforced, settings are registered, and pending batch retries idempotently", async () => {
    expect(
      isScreenLookExcluded({
        app: "com.apple.Safari",
        appName: "Safari",
        lines: ["secret"],
        title: "Bank — Private Browsing",
      })
    ).toBe(true);
    expect(
      isScreenLookExcluded({
        app: "com.1password.1password",
        appName: "1Password",
        lines: ["vault"],
        title: "Vault",
      })
    ).toBe(true);
    expect(
      isScreenLookExcluded({
        app: "com.apple.Safari",
        appName: "Safari",
        lines: ["normal page"],
        title: "Docs",
      })
    ).toBe(false);

    expect(
      SatelliteConfig.safeParse({
        collectors: { photos: true, screenWords: true },
        origin: "http://insecure.example.test",
      }).success
    ).toBe(false);
    expect(
      await runSatelliteCli([
        "pair",
        "http://insecure.example.test",
        "ABC123",
        "proof",
      ])
    ).toBe(2);

    expect(settingDefinitionOf("screen.source")).toBeDefined();
    expect(settingDefinitionOf("photos.source")).toBeDefined();

    const satRoot = makeTmp("sat-pending");
    writeSatelliteConfig(
      { collectors: { photos: false, screenWords: true }, origin: ORIGIN },
      satRoot
    );
    writeSatelliteToken(
      {
        accessToken: "tok",
        clientId: "c1",
        expiresAt: Date.now() + 3_600_000,
        refreshToken: "ref",
        status: "ok",
      },
      satRoot
    );
    appendScreenSpool(
      {
        app: "com.apple.Notes",
        appName: "Notes",
        at: new Date().toISOString(),
        lines: ["note 1"],
        title: "Notes",
      },
      satRoot
    );
    const seenSeqs: number[] = [];
    const rFail = await flushScreenSpoolOnce({
      fetchFn: (_u, init) => {
        const body = z
          .object({ seq: z.number() })
          .parse(JSON.parse(typeof init?.body === "string" ? init.body : "{}"));
        seenSeqs.push(body.seq);
        return Promise.resolve(new Response("err", { status: 503 }));
      },
      root: satRoot,
    });
    expect(rFail).toBe("transient");
    expect(readPendingScreenBatch(satRoot)?.seq).toBe(1);

    const rOk = await flushScreenSpoolOnce({
      fetchFn: (_u, init) => {
        const body = z
          .object({ seq: z.number() })
          .parse(JSON.parse(typeof init?.body === "string" ? init.body : "{}"));
        seenSeqs.push(body.seq);
        return Promise.resolve(Response.json({ kept: 1 }));
      },
      root: satRoot,
    });
    expect(rOk).toBe("flushed");
    expect(seenSeqs).toEqual([1, 1]);
    expect(readPendingScreenBatch(satRoot)).toBeUndefined();

    // Real isolated child-process run exercising CLI, screen collector, and local model logging against connected sentinel dirs.
    const sentinelState = makeTmp("sentinel-state");
    const sentinelData = makeTmp("sentinel-data");
    const childSatRoot = makeTmp("child-sat-root");
    const proc = Bun.spawn(
      [
        "bun",
        "apps/server/src/agent-service/life-entry.ts",
        "satellite",
        "status",
      ],
      {
        env: {
          ...process.env,
          LIFE_OWNER_DATA_DIR: sentinelData,
          LIFE_STATE_DIR: sentinelState,
        },
        stderr: "pipe",
        stdout: "pipe",
      }
    );
    expect(await proc.exited).toBe(0);

    const childLogDir = join(childSatRoot, "log");
    const helperScript = join(childSatRoot, "emit-look.ts");
    writeFileSync(
      helperScript,
      `console.log(JSON.stringify({ app: "com.apple.Notes", appName: "Notes", lines: ["isolated capture"], title: "Notes" }));\n`,
      "utf8"
    );
    const probeScript = join(childSatRoot, "probe.ts");
    writeFileSync(
      probeScript,
      `
import { setLogDir, timedLocalModel } from ${JSON.stringify(join(process.cwd(), "apps/server/src/core/log.ts"))};
import { screenWords } from ${JSON.stringify(join(process.cwd(), "apps/server/src/host/processes/remember-screen.ts"))};
setLogDir(${JSON.stringify(childLogDir)});
const kept = [];
let active = true;
const loop = screenWords({
  command: () => [process.execPath, ${JSON.stringify(helperScript)}],
  excluded: () => [],
  isOn: () => active,
  isPaused: () => false,
  keep: (look) => { kept.push(look); },
  recordStatus: false,
});
await loop.tick();
const deadline = Date.now() + 3000;
while (kept.length === 0 && Date.now() < deadline) {
  await Bun.sleep(25);
}
active = false;
await loop.tick();
if (kept.length < 1) throw new Error("expected kept look");
const out = await timedLocalModel("describer", 1, () => Promise.resolve("ok"));
if (out !== "ok") throw new Error("expected ok");
`,
      "utf8"
    );
    const collectorProc = Bun.spawn([process.execPath, probeScript], {
      env: {
        ...process.env,
        LIFE_OWNER_DATA_DIR: sentinelData,
        LIFE_STATE_DIR: sentinelState,
      },
      stderr: "pipe",
      stdout: "pipe",
    });
    const collectorExit = await collectorProc.exited;
    if (collectorExit !== 0) {
      const errText = await new Response(collectorProc.stderr).text();
      throw new Error(`collectorProc failed (${collectorExit}): ${errText}`);
    }
    expect(readdirSync(sentinelState)).toEqual([]);
    expect(readdirSync(sentinelData)).toEqual([]);
    expect(readdirSync(childLogDir).some((f) => f.endsWith(".jsonl"))).toBe(
      true
    );
  });

  test("revocation during refresh never grants ordinary MCP access, screen ack/split preserve captures, and photo sync handles bad items, describe failure, and mid-pass disable", async () => {
    // 1. Revocation during refresh race: satellite client revoked between refresh check and token commit.
    const prevOAuth = readOAuthState();
    try {
      const issuer = createIssuer(ORIGIN, RESOURCE);
      const satelliteProof = randomBytes(32).toString("base64url");
      const code = pair(undefined, Date.now(), undefined, satelliteProof);
      const issued = await issueClientTokens(issuer, { code, satelliteProof });
      expect(issued.refused).toBe(false);
      if (issued.refused) throw new Error("expected satellite pairing");
      const refreshPromise = issuer.app.request(`${ORIGIN}/auth/oauth2/token`, {
        body: new URLSearchParams({
          client_id: issued.clientId,
          grant_type: "refresh_token",
          refresh_token: issued.refreshToken,
        }),
        headers: { "content-type": "application/x-www-form-urlencoded" },
        method: "POST",
      });
      await Promise.resolve();
      revokePairedApp(issued.clientId, "unit test", "terminal");
      const raceRes = await refreshPromise;
      expect(raceRes.status).toBe(400);
      const raceBody = z
        .object({ error: z.string(), error_description: z.string().optional() })
        .parse(await raceRes.json());
      expect(raceBody.error).toBe("invalid_grant");
      expect(isSatelliteClient(readOAuthState(), issued.clientId)).toBe(false);
      expect(
        Object.values(readOAuthState().refresh).some(
          (r) => r.client === issued.clientId
        )
      ).toBe(false);
    } finally {
      updateOAuthState(() => prevOAuth);
    }

    // 2. Screen ack crash safety: seq advances before pending batch is cleared; 413 split keeps second half in spool.
    const satRoot = makeTmp("sat-ack-split");
    writeSatelliteConfig(
      { collectors: { photos: false, screenWords: true }, origin: ORIGIN },
      satRoot
    );
    writeSatelliteToken(
      {
        accessToken: "tok",
        clientId: "c1",
        expiresAt: Date.now() + 3_600_000,
        refreshToken: "ref",
        status: "ok",
      },
      satRoot
    );
    appendScreenSpool(
      {
        app: "com.apple.Notes",
        appName: "Notes",
        at: "2026-12-26T10:00:00.000Z",
        lines: ["first"],
        title: "Notes",
      },
      satRoot
    );
    appendScreenSpool(
      {
        app: "com.apple.Notes",
        appName: "Notes",
        at: "2026-12-26T10:01:00.000Z",
        lines: ["second"],
        title: "Notes",
      },
      satRoot
    );
    const splitRes = await flushScreenSpoolOnce({
      fetchFn: () => Promise.resolve(new Response("too big", { status: 413 })),
      root: satRoot,
    });
    expect(splitRes).toBe("transient");
    expect(readPendingScreenBatch(satRoot)?.items.length).toBe(1);
    expect(readScreenSpool(satRoot).length).toBe(1);

    // Flush first half -> seq advances to 2 before pending is cleared.
    expect(
      await flushScreenSpoolOnce({
        fetchFn: () => Promise.resolve(Response.json({ kept: 1 })),
        root: satRoot,
      })
    ).toBe("flushed");
    expect(readNextScreenSeq(satRoot)).toBe(2);
    expect(readPendingScreenBatch(satRoot)).toBeUndefined();

    // Simulate crash where pending batch still holds seq 1 while seq already advanced to 2.
    writePendingScreenBatch(
      {
        items: [
          {
            app: "com.apple.Notes",
            appName: "Notes",
            at: "2026-12-26T10:00:00.000Z",
            lines: ["first"],
            title: "Notes",
          },
        ],
        seq: 1,
      },
      satRoot
    );
    const seenAckSeqs: number[] = [];
    expect(
      await flushScreenSpoolOnce({
        fetchFn: (_u, init) => {
          const b = z
            .object({ seq: z.number() })
            .parse(
              JSON.parse(typeof init?.body === "string" ? init.body : "{}")
            );
          seenAckSeqs.push(b.seq);
          return Promise.resolve(Response.json({ duplicate: true, kept: 0 }));
        },
        root: satRoot,
      })
    ).toBe("flushed");
    expect(readNextScreenSeq(satRoot)).toBe(2);
    expect(
      await flushScreenSpoolOnce({
        fetchFn: (_u, init) => {
          const b = z
            .object({ seq: z.number() })
            .parse(
              JSON.parse(typeof init?.body === "string" ? init.body : "{}")
            );
          seenAckSeqs.push(b.seq);
          return Promise.resolve(Response.json({ kept: 1 }));
        },
        root: satRoot,
      })
    ).toBe("flushed");
    expect(seenAckSeqs).toEqual([1, 2]);
    expect(readNextScreenSeq(satRoot)).toBe(3);

    // 3. Photos: oversized fields are bounded, describe failure does not stall metadata sync, and a 400 poison photo does not block valid ones.
    const photoRoot = makeTmp("sat-photo-resilient");
    writeSatelliteConfig(
      {
        collectors: { photos: true, screenWords: false },
        origin: ORIGIN,
        photosFrom: "2026-12-01",
      },
      photoRoot
    );
    writeSatelliteToken(
      {
        accessToken: "tok",
        clientId: "c1",
        expiresAt: Date.now() + 3_600_000,
        refreshToken: "ref",
        status: "ok",
      },
      photoRoot
    );
    const uploadedUuids: string[] = [];
    const syncRes = await syncPhotosPass({
      describe: () => Promise.reject(new Error("llama-server missing")),
      fetchFn: (url, init) => {
        const href =
          typeof url === "string"
            ? url
            : url instanceof URL
              ? url.href
              : url.url;
        if (href.endsWith("/satellite/config")) {
          return Promise.resolve(
            Response.json({
              // A newer host's unknown computer shape never stops the helper's sync.
              hostComputer: { shape: "tower" },
              photos: {
                describeEnabled: true,
                enabled: true,
                from: "2026-12-01",
                prompt: "Describe briefly.",
              },
              screen: { enabled: false, excludedApps: [] },
            })
          );
        }
        const body = z
          .object({
            removals: z.array(z.string()),
            upserts: z.array(
              z.object({
                caption: z.string().optional(),
                ocr: z.array(z.string()),
                uuid: z.string(),
              })
            ),
          })
          .parse(JSON.parse(typeof init?.body === "string" ? init.body : "{}"));
        for (const u of body.upserts) {
          expect((u.caption ?? "").length).toBeLessThanOrEqual(2000);
          expect(u.ocr.length).toBeLessThanOrEqual(200);
        }
        if (body.upserts.some((u) => u.uuid === "BAD")) {
          return Promise.resolve(
            Response.json({ error: "invalid_item" }, { status: 400 })
          );
        }
        uploadedUuids.push(...body.upserts.map((u) => u.uuid));
        return Promise.resolve(
          Response.json({ removed: 0, upserted: body.upserts.length })
        );
      },
      readItems: () => [
        {
          at: "2026-12-26T09:00:00.000Z",
          caption: "x".repeat(3000),
          favorite: false,
          hasOffset: false,
          isVideo: false,
          ocr: Array.from({ length: 250 }, (_, i) => `line-${i}`),
          pictured: [],
          scenes: [],
          uuid: "GOOD",
        },
        {
          at: "2026-12-26T09:05:00.000Z",
          favorite: false,
          hasOffset: false,
          isVideo: false,
          ocr: [],
          pictured: [],
          scenes: [],
          uuid: "BAD",
        },
      ],
      root: photoRoot,
    });
    expect(syncRes.state).toBe("ok");
    expect(syncRes.upserted).toBe(1);
    expect(uploadedUuids).toEqual(["GOOD"]);

    // 4. Mid-pass Photos disable during describe stops upload before any POST /satellite/photos.
    let uploadsAfterDisable = 0;
    const midDisableRes = await syncPhotosPass({
      describe: () => {
        writeSatelliteConfig(
          {
            collectors: { photos: false, screenWords: false },
            origin: ORIGIN,
            photosFrom: "2026-12-01",
          },
          photoRoot
        );
        return Promise.resolve();
      },
      fetchFn: (url) => {
        const href =
          typeof url === "string"
            ? url
            : url instanceof URL
              ? url.href
              : url.url;
        if (href.endsWith("/satellite/config")) {
          return Promise.resolve(
            Response.json({
              photos: {
                describeEnabled: true,
                enabled: true,
                from: "2026-12-01",
                prompt: "Describe briefly.",
              },
              screen: { enabled: false, excludedApps: [] },
            })
          );
        }
        uploadsAfterDisable += 1;
        return Promise.resolve(Response.json({ removed: 0, upserted: 1 }));
      },
      readItems: () => [
        {
          at: "2026-12-26T10:00:00.000Z",
          favorite: false,
          hasOffset: false,
          isVideo: false,
          ocr: [],
          pictured: [],
          scenes: [],
          uuid: "AFTER_DISABLE",
        },
      ],
      root: photoRoot,
    });
    expect(midDisableRes.state).toBe("disabled");
    expect(uploadsAfterDisable).toBe(0);
  });

  test("suspended refresh respects disable and unpair, atomic spool write survives ENOSPC, and rolling photo window never ages out older photos", async () => {
    // 1a. Disable Photos while token refresh is suspended -> zero POST /satellite/photos uploads.
    const rDisable = makeTmp("sat-refresh-disable");
    writeSatelliteConfig(
      { collectors: { photos: true, screenWords: false }, origin: ORIGIN },
      rDisable
    );
    writeSatelliteToken(
      {
        accessToken: "expired",
        clientId: "c-dis",
        expiresAt: 0,
        refreshToken: "ref-dis",
        status: "ok",
      },
      rDisable
    );
    let resolveDisRefresh!: (r: Response) => void;
    let markSecondRefresh!: () => void;
    const secondRefreshStarted = new Promise<void>((resolve) => {
      markSecondRefresh = resolve;
    });
    let disPhotosPosts = 0;
    let refreshCall = 0;
    const disPromise = syncPhotosPass({
      fetchFn: (url) => {
        const href =
          typeof url === "string"
            ? url
            : url instanceof URL
              ? url.href
              : url.url;
        if (href.endsWith("/auth/oauth2/token")) {
          refreshCall += 1;
          if (refreshCall === 1) {
            return Promise.resolve(
              Response.json({
                access_token: "fresh-1",
                expires_in: 10,
                refresh_token: "ref-2",
              })
            );
          }
          markSecondRefresh();
          return new Promise<Response>((resolve) => {
            resolveDisRefresh = resolve;
          });
        }
        if (href.endsWith("/satellite/config")) {
          return Promise.resolve(
            Response.json({
              photos: { enabled: true },
              screen: { enabled: false, excludedApps: [] },
            })
          );
        }
        disPhotosPosts += 1;
        return Promise.resolve(Response.json({ removed: 0, upserted: 1 }));
      },
      now: () => new Date("2026-12-26T12:00:00.000Z"),
      readItems: () => [
        {
          at: "2026-12-26T10:00:00.000Z",
          favorite: false,
          hasOffset: false,
          isVideo: false,
          ocr: [],
          pictured: [],
          scenes: [],
          uuid: "P_DIS",
        },
      ],
      root: rDisable,
    });
    // Wait until second refresh (for POST /satellite/photos) is suspended, then disable Photos.
    await secondRefreshStarted;
    writeSatelliteConfig(
      { collectors: { photos: false, screenWords: false }, origin: ORIGIN },
      rDisable
    );
    resolveDisRefresh(
      Response.json({
        access_token: "fresh-2",
        expires_in: 3600,
        refresh_token: "ref-3",
      })
    );
    const disRes = await disPromise;
    expect(disRes.state).toBe("disabled");
    expect(disPhotosPosts).toBe(0);

    // 1b. Unpair while token refresh is suspended -> refresh does NOT recreate deleted token.
    const rUnpair = makeTmp("sat-refresh-unpair");
    writeSatelliteConfig(
      { collectors: { photos: true, screenWords: true }, origin: ORIGIN },
      rUnpair
    );
    writeSatelliteToken(
      {
        accessToken: "expired",
        clientId: "c-unpair",
        expiresAt: 0,
        refreshToken: "ref-unpair",
        status: "ok",
      },
      rUnpair
    );
    let resolveUnpairRefresh!: (r: Response) => void;
    const unpairPromise = ensureValidAccessToken({
      fetchFn: () =>
        new Promise<Response>((resolve) => {
          resolveUnpairRefresh = resolve;
        }),
      forceRefresh: true,
      root: rUnpair,
    });
    await Promise.resolve();
    purgeSatelliteAuthAndSpool(rUnpair);
    rmSync(satellitePaths(rUnpair).config, { force: true });
    resolveUnpairRefresh(
      Response.json({
        access_token: "ghost-tok",
        expires_in: 3600,
        refresh_token: "ghost-ref",
      })
    );
    const unpairRes = await unpairPromise;
    expect(unpairRes.state).toBe("missing");
    expect(readSatelliteToken(rUnpair)).toBeUndefined();

    // 2. Atomic screen spool rewrite: failed temp write leaves original spool intact and removes temp file.
    const rSpool = makeTmp("sat-atomic-spool");
    appendScreenSpool(
      {
        app: "com.apple.Notes",
        appName: "Notes",
        at: "2026-12-26T10:00:00.000Z",
        lines: ["must survive"],
        title: "Notes",
      },
      rSpool
    );
    expect(() =>
      writeScreenSpool(
        [
          {
            app: "com.apple.Notes",
            appName: "Notes",
            at: "2026-12-26T10:01:00.000Z",
            lines: ["will fail"],
            title: "Notes",
          },
        ],
        rSpool,
        {
          writeFile: () => {
            throw new Error("ENOSPC: no space left on device");
          },
        }
      )
    ).toThrow("ENOSPC");
    expect(readScreenSpool(rSpool).map((i) => i.lines[0])).toEqual([
      "must survive",
    ]);
    expect(readdirSync(rSpool).filter((f) => f.endsWith(".tmp"))).toEqual([]);

    // 3. Rolling 30-day photo window on consecutive days never ages out older synced photos as false removals.
    const rRoll = makeTmp("sat-rolling-photos");
    writeSatelliteConfig(
      { collectors: { photos: true, screenWords: false }, origin: ORIGIN },
      rRoll
    );
    writeSatelliteToken(
      {
        accessToken: "tok",
        clientId: "c-roll",
        expiresAt: Date.now() + 86_400_000 * 5,
        refreshToken: "ref",
        status: "ok",
      },
      rRoll
    );
    const library = [
      {
        at: "2026-11-26T10:00:00.000Z",
        favorite: false,
        hasOffset: false,
        isVideo: false,
        ocr: [],
        pictured: [],
        scenes: [],
        uuid: "P_OLD",
      },
      {
        at: "2026-12-20T10:00:00.000Z",
        favorite: false,
        hasOffset: false,
        isVideo: false,
        ocr: [],
        pictured: [],
        scenes: [],
        uuid: "P_RECENT",
      },
    ];
    const seenRemovals: string[][] = [];
    const rollFetch: SatelliteFetch = (url, init) => {
      const href =
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      if (href.endsWith("/satellite/config")) {
        return Promise.resolve(
          Response.json({
            photos: { enabled: true },
            screen: { enabled: false, excludedApps: [] },
          })
        );
      }
      const body = z
        .object({
          removals: z.array(z.string()),
          upserts: z.array(z.unknown()),
        })
        .parse(JSON.parse(typeof init?.body === "string" ? init.body : "{}"));
      seenRemovals.push(body.removals);
      return Promise.resolve(
        Response.json({
          removed: body.removals.length,
          upserted: body.upserts.length,
        })
      );
    };
    const day1 = await syncPhotosPass({
      fetchFn: rollFetch,
      now: () => new Date("2026-12-26T12:00:00.000Z"),
      readItems: (since) => library.filter((p) => p.at >= since.toISOString()),
      root: rRoll,
    });
    expect(day1).toEqual({ removed: 0, state: "ok", upserted: 2 });

    // Next day: default window moves to 2026-11-27, so P_OLD is outside readItems(since) but must NOT be removed.
    const day2 = await syncPhotosPass({
      fetchFn: rollFetch,
      now: () => new Date("2026-12-27T12:00:00.000Z"),
      readItems: (since) => library.filter((p) => p.at >= since.toISOString()),
      root: rRoll,
    });
    expect(day2).toEqual({ removed: 0, state: "ok", upserted: 0 });
    expect(readSyncedPhotoHashes(rRoll).has("P_OLD")).toBe(true);

    // Actual deletion inside the authoritative scan window (P_RECENT disappears) IS emitted as a removal.
    const day2Deleted = await syncPhotosPass({
      fetchFn: rollFetch,
      now: () => new Date("2026-12-27T12:00:00.000Z"),
      readItems: () => [],
      root: rRoll,
    });
    expect(day2Deleted).toEqual({ removed: 1, state: "ok", upserted: 0 });
    expect(seenRemovals.at(-1)).toEqual(["P_RECENT"]);
    expect(readSyncedPhotoHashes(rRoll).has("P_OLD")).toBe(true);
    expect(readSyncedPhotoHashes(rRoll).has("P_RECENT")).toBe(false);

    // 4. Unpair during suspended multi-item upload + 413 must NOT resurrect spool or pending batch files.
    const rSuspended = makeTmp("sat-suspended-413");
    writeSatelliteConfig(
      { collectors: { photos: false, screenWords: true }, origin: ORIGIN },
      rSuspended
    );
    writeSatelliteToken(
      {
        accessToken: "tok-susp",
        clientId: "c-susp",
        expiresAt: Date.now() + 3_600_000,
        refreshToken: "ref-susp",
        status: "ok",
      },
      rSuspended
    );
    appendScreenSpool(
      {
        app: "com.apple.Notes",
        appName: "Notes",
        at: "2026-12-26T10:00:00.000Z",
        lines: ["secret 1"],
        title: "Notes",
      },
      rSuspended
    );
    appendScreenSpool(
      {
        app: "com.apple.Notes",
        appName: "Notes",
        at: "2026-12-26T10:01:00.000Z",
        lines: ["secret 2"],
        title: "Notes",
      },
      rSuspended
    );
    let resolveSuspUpload!: (r: Response) => void;
    let markSuspUpload!: () => void;
    const suspUploadStarted = new Promise<void>((resolve) => {
      markSuspUpload = resolve;
    });
    const suspPromise = flushScreenSpoolOnce({
      fetchFn: () => {
        markSuspUpload();
        return new Promise<Response>((resolve) => {
          resolveSuspUpload = resolve;
        });
      },
      root: rSuspended,
    });
    await suspUploadStarted;
    purgeSatelliteAuthAndSpool(rSuspended);
    rmSync(satellitePaths(rSuspended).config, { force: true });
    resolveSuspUpload(new Response("too large", { status: 413 }));
    expect(await suspPromise).toBe("reauth_required");
    expect(existsSync(satellitePaths(rSuspended).screenSpool)).toBe(false);
    expect(existsSync(satellitePaths(rSuspended).pendingScreenBatch)).toBe(
      false
    );

    // 5. Re-pairing to host B while host A returns 401 must NEVER retry with host B's token against host A.
    const rRepair = makeTmp("sat-repair-401");
    const hostA = "https://host-a.example.test";
    const hostB = "https://host-b.example.test";
    writeSatelliteConfig(
      { collectors: { photos: false, screenWords: true }, origin: hostA },
      rRepair
    );
    writeSatelliteToken(
      {
        accessToken: "tok-a",
        clientId: "c-a",
        expiresAt: Date.now() + 3_600_000,
        refreshToken: "ref-a",
        status: "ok",
      },
      rRepair
    );
    appendScreenSpool(
      {
        app: "com.apple.Notes",
        appName: "Notes",
        at: "2026-12-26T10:00:00.000Z",
        lines: ["hello"],
        title: "Notes",
      },
      rRepair
    );
    const seenCalls: { auth: string | null; url: string }[] = [];
    let resolveHostA!: (r: Response) => void;
    let markHostA!: () => void;
    const hostAStarted = new Promise<void>((resolve) => {
      markHostA = resolve;
    });
    const repairPromise = flushScreenSpoolOnce({
      fetchFn: (url, init) => {
        const href =
          typeof url === "string"
            ? url
            : url instanceof URL
              ? url.href
              : url.url;
        const headers = new Headers(init?.headers);
        seenCalls.push({ auth: headers.get("authorization"), url: href });
        markHostA();
        return new Promise<Response>((resolve) => {
          resolveHostA = resolve;
        });
      },
      root: rRepair,
    });
    await hostAStarted;
    writeSatelliteConfig(
      { collectors: { photos: false, screenWords: true }, origin: hostB },
      rRepair
    );
    writeSatelliteToken(
      {
        accessToken: "tok-b",
        clientId: "c-b",
        expiresAt: Date.now() + 3_600_000,
        refreshToken: "ref-b",
        status: "ok",
      },
      rRepair
    );
    resolveHostA(new Response("unauthorized", { status: 401 }));
    expect(await repairPromise).toBe("reauth_required");
    expect(seenCalls).toEqual([
      { auth: "Bearer tok-a", url: `${hostA}/satellite/screen-words` },
    ]);

    // Next flush after switching to host B must NOT send host A's queued screen batch to host B.
    let hostBCalls = 0;
    expect(
      await flushScreenSpoolOnce({
        fetchFn: () => {
          hostBCalls += 1;
          return Promise.resolve(Response.json({ kept: 1 }));
        },
        root: rRepair,
      })
    ).toBe("empty");
    expect(hostBCalls).toBe(0);

    // 6. Re-pairing to host B during describePhotos() must abort the photo pass and wipe host A's photo sync DB.
    const rPhotoSwitch = makeTmp("sat-photo-host-switch");
    writeSatelliteConfig(
      {
        collectors: { photos: true, screenWords: false },
        origin: hostA,
        photosFrom: "2026-12-01",
      },
      rPhotoSwitch
    );
    writeSatelliteToken(
      {
        accessToken: "tok-a",
        clientId: "c-a",
        expiresAt: Date.now() + 3_600_000,
        origin: hostA,
        refreshToken: "ref-a",
        status: "ok",
      },
      rPhotoSwitch
    );
    // Seed an existing synced photo hash for host A to prove cross-host re-pairing purges it.
    commitPhotoSyncBatch(
      [
        {
          at: "2026-12-20T10:00:00.000Z",
          contentHash: "hash-a",
          uuid: "SEED_A",
        },
      ],
      [],
      rPhotoSwitch
    );
    expect(readSyncedPhotoHashes(rPhotoSwitch).has("SEED_A")).toBe(true);
    let hostBPhotoPosts = 0;
    const switchRes = await syncPhotosPass({
      describe: () => {
        writeSatelliteConfig(
          {
            collectors: { photos: true, screenWords: false },
            origin: hostB,
            photosFrom: "2026-12-01",
          },
          rPhotoSwitch
        );
        writeSatelliteToken(
          {
            accessToken: "tok-b",
            clientId: "c-b",
            expiresAt: Date.now() + 3_600_000,
            refreshToken: "ref-b",
            status: "ok",
          },
          rPhotoSwitch
        );
        return Promise.resolve();
      },
      fetchFn: (url) => {
        const href =
          typeof url === "string"
            ? url
            : url instanceof URL
              ? url.href
              : url.url;
        if (href.endsWith("/satellite/config")) {
          return Promise.resolve(
            Response.json({
              photos: {
                describeEnabled: true,
                enabled: true,
                from: "2026-12-01",
                prompt: "Describe briefly.",
              },
              screen: { enabled: false, excludedApps: [] },
            })
          );
        }
        hostBPhotoPosts += 1;
        return Promise.resolve(Response.json({ removed: 0, upserted: 1 }));
      },
      readItems: () => [
        {
          at: "2026-12-26T10:00:00.000Z",
          favorite: false,
          hasOffset: false,
          isVideo: false,
          ocr: [],
          pictured: [],
          scenes: [],
          uuid: "P_SWITCH",
        },
      ],
      root: rPhotoSwitch,
    });
    expect(switchRes.state).toBe("reauth_required");
    expect(hostBPhotoPosts).toBe(0);
    expect(readSyncedPhotoHashes(rPhotoSwitch).size).toBe(0);

    // 7. Interrupted cross-host pairing: mismatched token.origin vs config.origin never sends A's refresh token to B,
    // and switching config from host A -> host B immediately deletes host A's token.
    const rInterrupt = makeTmp("sat-interrupted-pair");
    writeSatelliteConfig(
      { collectors: { photos: true, screenWords: true }, origin: hostA },
      rInterrupt
    );
    writeSatelliteToken(
      {
        accessToken: "tok-a",
        clientId: "c-a",
        expiresAt: 0,
        origin: hostA,
        refreshToken: "ref-a",
        status: "ok",
      },
      rInterrupt
    );
    // Switching config to host B purges host A's token immediately before host B's token is written.
    writeSatelliteConfig(
      { collectors: { photos: true, screenWords: true }, origin: hostB },
      rInterrupt
    );
    expect(readSatelliteToken(rInterrupt)).toBeUndefined();

    // Even if a stale host-A token file is observed alongside host-B config, refresh refuses with 0 HTTP calls.
    writeSatelliteToken(
      {
        accessToken: "tok-a",
        clientId: "c-a",
        expiresAt: 0,
        origin: hostA,
        refreshToken: "ref-a",
        status: "ok",
      },
      rInterrupt
    );
    let leakedRefreshCalls = 0;
    const mismatchTok = await ensureValidAccessToken({
      fetchFn: () => {
        leakedRefreshCalls += 1;
        return Promise.resolve(Response.json({}));
      },
      forceRefresh: true,
      root: rInterrupt,
    });
    expect(mismatchTok.state).toBe("missing");
    expect(leakedRefreshCalls).toBe(0);

    // 8. Cross-host switch between temp-file write and rename must NEVER resurrect host A's captures for host B.
    const rRenameRace = makeTmp("sat-spool-rename-race");
    writeSatelliteConfig(
      { collectors: { photos: false, screenWords: true }, origin: hostA },
      rRenameRace
    );
    writeSatelliteToken(
      {
        accessToken: "tok-a",
        clientId: "c-a",
        expiresAt: Date.now() + 3_600_000,
        origin: hostA,
        refreshToken: "ref-a",
        status: "ok",
      },
      rRenameRace
    );
    writeScreenSpool(
      [
        {
          app: "com.apple.Notes",
          appName: "Notes",
          at: "2026-12-26T10:00:00.000Z",
          lines: ["host-a secret"],
          origin: hostA,
          title: "Notes",
        },
      ],
      rRenameRace,
      {
        beforeRename: () => {
          // Concurrent CLI pairs host B and purges host A's spool between temp write and rename.
          writeSatelliteConfig(
            { collectors: { photos: false, screenWords: true }, origin: hostB },
            rRenameRace
          );
          writeSatelliteToken(
            {
              accessToken: "tok-b",
              clientId: "c-b",
              expiresAt: Date.now() + 3_600_000,
              origin: hostB,
              refreshToken: "ref-b",
              status: "ok",
            },
            rRenameRace
          );
        },
        expectedOrigin: hostA,
      }
    );
    // Even if a late rename DID land a host-A tagged item on disk, host B's flush filters by origin and sends 0 items.
    writeScreenSpool(
      [
        {
          app: "com.apple.Notes",
          appName: "Notes",
          at: "2026-12-26T10:00:00.000Z",
          lines: ["host-a late rename"],
          origin: hostA,
          title: "Notes",
        },
      ],
      rRenameRace
    );
    let hostBRaceCalls = 0;
    expect(
      await flushScreenSpoolOnce({
        fetchFn: () => {
          hostBRaceCalls += 1;
          return Promise.resolve(Response.json({ kept: 1 }));
        },
        root: rRenameRace,
      })
    ).toBe("empty");
    expect(hostBRaceCalls).toBe(0);

    // 9. Capture callback bound to host A must NEVER tag A's capture as host B if pairing switches before spooling.
    const keptAfterSwitch = keepSatelliteScreenLook(
      {
        app: "com.apple.Notes",
        appName: "Notes",
        lines: ["A-only fixture"],
        title: "Notes",
      },
      [],
      { clientId: "c-a", origin: hostA },
      { root: rRenameRace }
    );
    expect(keptAfterSwitch).toBe(false);
    expect(readScreenSpool(rRenameRace, hostB)).toEqual([]);

    // 10. Lost screen ack -> disable -> re-enable -> fresh capture gets seq 2 (never reuses committed seq 1).
    const rSeqReserve = makeTmp("sat-seq-reserve");
    writeSatelliteConfig(
      { collectors: { photos: false, screenWords: true }, origin: ORIGIN },
      rSeqReserve
    );
    writeSatelliteToken(
      {
        accessToken: "tok",
        clientId: "c-seq",
        expiresAt: Date.now() + 3_600_000,
        origin: ORIGIN,
        refreshToken: "ref",
        status: "ok",
      },
      rSeqReserve
    );
    appendScreenSpool(
      {
        app: "com.apple.Notes",
        appName: "Notes",
        at: "2026-12-26T10:00:00.000Z",
        lines: ["batch 1"],
        title: "Notes",
      },
      rSeqReserve
    );
    const seqsObserved: number[] = [];
    expect(
      await flushScreenSpoolOnce({
        fetchFn: (_u, init) => {
          const b = z
            .object({ seq: z.number() })
            .parse(
              JSON.parse(typeof init?.body === "string" ? init.body : "{}")
            );
          seqsObserved.push(b.seq);
          // Simulate primary committing batch 1 while response is lost.
          return Promise.reject(new Error("connection reset"));
        },
        root: rSeqReserve,
      })
    ).toBe("transient");
    // Disable collection (purges pending batch), then re-enable and capture fresh text.
    writeSatelliteConfig(
      { collectors: { photos: false, screenWords: false }, origin: ORIGIN },
      rSeqReserve
    );
    expect(await flushScreenSpoolOnce({ root: rSeqReserve })).toBe("disabled");
    writeSatelliteConfig(
      { collectors: { photos: false, screenWords: true }, origin: ORIGIN },
      rSeqReserve
    );
    appendScreenSpool(
      {
        app: "com.apple.Notes",
        appName: "Notes",
        at: "2026-12-26T10:05:00.000Z",
        lines: ["fresh after re-enable"],
        title: "Notes",
      },
      rSeqReserve
    );
    expect(
      await flushScreenSpoolOnce({
        fetchFn: (_u, init) => {
          const b = z
            .object({ seq: z.number() })
            .parse(
              JSON.parse(typeof init?.body === "string" ? init.body : "{}")
            );
          seqsObserved.push(b.seq);
          return Promise.resolve(Response.json({ kept: 1 }));
        },
        root: rSeqReserve,
      })
    ).toBe("flushed");
    expect(seqsObserved).toEqual([1, 2]);

    // 11. Lost photo ack + photo deleted/hidden before next pass -> next pass emits removal for that UUID.
    const rLostPhotoAck = makeTmp("sat-lost-photo-ack");
    writeSatelliteConfig(
      {
        collectors: { photos: true, screenWords: false },
        origin: ORIGIN,
        photosFrom: "2026-12-01",
      },
      rLostPhotoAck
    );
    writeSatelliteToken(
      {
        accessToken: "tok",
        clientId: "c-lpa",
        expiresAt: Date.now() + 3_600_000,
        origin: ORIGIN,
        refreshToken: "ref",
        status: "ok",
      },
      rLostPhotoAck
    );
    const lostAckFail = await syncPhotosPass({
      fetchFn: (url) => {
        const href =
          typeof url === "string"
            ? url
            : url instanceof URL
              ? url.href
              : url.url;
        if (href.endsWith("/satellite/config")) {
          return Promise.resolve(
            Response.json({
              photos: { enabled: true, from: "2026-12-01" },
              screen: { enabled: false, excludedApps: [] },
            })
          );
        }
        // Primary commits photo, response is lost.
        return Promise.reject(new Error("socket hang up"));
      },
      now: () => new Date("2026-12-26T12:00:00.000Z"),
      readItems: () => [
        {
          at: "2026-12-25T10:00:00.000Z",
          favorite: false,
          hasOffset: false,
          isVideo: false,
          ocr: [],
          pictured: [],
          scenes: [],
          uuid: "GHOST_PHOTO",
        },
      ],
      root: rLostPhotoAck,
    });
    expect(lostAckFail.state).toBe("transient");
    // Owner deletes/hides GHOST_PHOTO before next reconciliation -> next pass must emit removal.
    const emittedRemovals: string[] = [];
    const lostAckReconcile = await syncPhotosPass({
      fetchFn: (url, init) => {
        const href =
          typeof url === "string"
            ? url
            : url instanceof URL
              ? url.href
              : url.url;
        if (href.endsWith("/satellite/config")) {
          return Promise.resolve(
            Response.json({
              photos: { enabled: true, from: "2026-12-01" },
              screen: { enabled: false, excludedApps: [] },
            })
          );
        }
        const body = z
          .object({
            removals: z.array(z.string()),
            upserts: z.array(z.unknown()),
          })
          .parse(JSON.parse(typeof init?.body === "string" ? init.body : "{}"));
        emittedRemovals.push(...body.removals);
        return Promise.resolve(
          Response.json({
            removed: body.removals.length,
            upserted: body.upserts.length,
          })
        );
      },
      now: () => new Date("2026-12-26T12:05:00.000Z"),
      readItems: () => [],
      root: rLostPhotoAck,
    });
    expect(lostAckReconcile).toEqual({ removed: 1, state: "ok", upserted: 0 });
    expect(emittedRemovals).toEqual(["GHOST_PHOTO"]);
    expect(readSyncedPhotoHashes(rLostPhotoAck).size).toBe(0);

    // 12. Existing synced photo: (a) hide -> lost ack -> unhide re-uploads; (b) caption edit -> lost ack -> undo re-uploads.
    const existingItem = {
      at: "2026-12-24T10:00:00.000Z",
      caption: "original caption",
      favorite: false,
      hasOffset: false,
      isVideo: false,
      ocr: [],
      pictured: [],
      scenes: [],
      uuid: "EXIST_1",
    };
    const okPhotoFetch: SatelliteFetch = (url, init) => {
      const href =
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      if (href.endsWith("/satellite/config")) {
        return Promise.resolve(
          Response.json({
            photos: { enabled: true, from: "2026-12-01" },
            screen: { enabled: false, excludedApps: [] },
          })
        );
      }
      const body = z
        .object({
          removals: z.array(z.string()),
          upserts: z.array(z.unknown()),
        })
        .parse(JSON.parse(typeof init?.body === "string" ? init.body : "{}"));
      return Promise.resolve(
        Response.json({
          removed: body.removals.length,
          upserted: body.upserts.length,
        })
      );
    };
    const dropPostFetch: SatelliteFetch = (url) => {
      const href =
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      if (href.endsWith("/satellite/config")) {
        return Promise.resolve(
          Response.json({
            photos: { enabled: true, from: "2026-12-01" },
            screen: { enabled: false, excludedApps: [] },
          })
        );
      }
      return Promise.reject(new Error("response lost"));
    };
    // Initial sync
    expect(
      await syncPhotosPass({
        fetchFn: okPhotoFetch,
        now: () => new Date("2026-12-26T12:10:00.000Z"),
        readItems: () => [existingItem],
        root: rLostPhotoAck,
      })
    ).toEqual({ removed: 0, state: "ok", upserted: 1 });
    // (a) Hide -> removal committed on primary, response lost -> unhide -> must re-upload!
    expect(
      (
        await syncPhotosPass({
          fetchFn: dropPostFetch,
          now: () => new Date("2026-12-26T12:11:00.000Z"),
          readItems: () => [],
          root: rLostPhotoAck,
        })
      ).state
    ).toBe("transient");
    expect(
      await syncPhotosPass({
        fetchFn: okPhotoFetch,
        now: () => new Date("2026-12-26T12:12:00.000Z"),
        readItems: () => [existingItem],
        root: rLostPhotoAck,
      })
    ).toEqual({ removed: 0, state: "ok", upserted: 1 });
    // (b) Caption edit -> upsert committed on primary, response lost -> undo back to original -> must re-upload!
    expect(
      (
        await syncPhotosPass({
          fetchFn: dropPostFetch,
          now: () => new Date("2026-12-26T12:13:00.000Z"),
          readItems: () => [{ ...existingItem, caption: "edited caption" }],
          root: rLostPhotoAck,
        })
      ).state
    ).toBe("transient");
    expect(
      await syncPhotosPass({
        fetchFn: okPhotoFetch,
        now: () => new Date("2026-12-26T12:14:00.000Z"),
        readItems: () => [existingItem],
        root: rLostPhotoAck,
      })
    ).toEqual({ removed: 0, state: "ok", upserted: 1 });

    // 13. Overnight rolling cutoff: pending removal & lost-ack-then-unhide for a Nov 26 photo still reconcile on Dec 27
    // (rolling window starts Nov 27) while ordinary acknowledged Nov 26 photos do NOT age out.
    const rOvernight = makeTmp("sat-overnight-pending");
    writeSatelliteConfig(
      { collectors: { photos: true, screenWords: false }, origin: ORIGIN },
      rOvernight
    );
    writeSatelliteToken(
      {
        accessToken: "tok",
        clientId: "c-on",
        expiresAt: Date.now() + 86_400_000 * 5,
        origin: ORIGIN,
        refreshToken: "ref",
        status: "ok",
      },
      rOvernight
    );
    const agedKeep = {
      at: "2026-11-26T09:00:00.000Z",
      favorite: false,
      hasOffset: false,
      isVideo: false,
      ocr: [],
      pictured: [],
      scenes: [],
      uuid: "AGED_KEEP",
    };
    const agedHide = {
      at: "2026-11-26T10:00:00.000Z",
      favorite: false,
      hasOffset: false,
      isVideo: false,
      ocr: [],
      pictured: [],
      scenes: [],
      uuid: "AGED_HIDE",
    };
    const agedUnhide = {
      at: "2026-11-26T11:00:00.000Z",
      favorite: false,
      hasOffset: false,
      isVideo: false,
      ocr: [],
      pictured: [],
      scenes: [],
      uuid: "AGED_UNHIDE",
    };
    const overnightRemovals: string[] = [];
    const overnightUpserts: string[] = [];
    const overnightOkFetch: SatelliteFetch = (url, init) => {
      const href =
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      if (href.endsWith("/satellite/config")) {
        return Promise.resolve(
          Response.json({
            photos: { enabled: true },
            screen: { enabled: false, excludedApps: [] },
          })
        );
      }
      const body = z
        .object({
          removals: z.array(z.string()),
          upserts: z.array(z.object({ uuid: z.string() })),
        })
        .parse(JSON.parse(typeof init?.body === "string" ? init.body : "{}"));
      overnightRemovals.push(...body.removals);
      overnightUpserts.push(...body.upserts.map((u) => u.uuid));
      return Promise.resolve(
        Response.json({
          removed: body.removals.length,
          upserted: body.upserts.length,
        })
      );
    };
    const overnightDropFetch: SatelliteFetch = (url) => {
      const href =
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      if (href.endsWith("/satellite/config")) {
        return Promise.resolve(
          Response.json({
            photos: { enabled: true },
            screen: { enabled: false, excludedApps: [] },
          })
        );
      }
      return Promise.reject(new Error("network drop"));
    };
    // Dec 26: sync all three Nov 26 photos.
    expect(
      await syncPhotosPass({
        fetchFn: overnightOkFetch,
        now: () => new Date("2026-12-26T12:00:00.000Z"),
        readItems: (since) =>
          [agedKeep, agedHide, agedUnhide].filter(
            (p) => p.at >= since.toISOString()
          ),
        root: rOvernight,
      })
    ).toEqual({ removed: 0, state: "ok", upserted: 3 });
    // Dec 26 evening: hide AGED_HIDE and AGED_UNHIDE; removal fails / ack is lost.
    expect(
      (
        await syncPhotosPass({
          fetchFn: overnightDropFetch,
          now: () => new Date("2026-12-26T23:50:00.000Z"),
          readItems: (since) =>
            [agedKeep].filter((p) => p.at >= since.toISOString()),
          root: rOvernight,
        })
      ).state
    ).toBe("transient");
    // Dec 27 (rolling window now starts Nov 27): AGED_UNHIDE is unhidden, AGED_HIDE stays hidden, AGED_KEEP stays acknowledged.
    overnightRemovals.length = 0;
    overnightUpserts.length = 0;
    const dec27Res = await syncPhotosPass({
      fetchFn: overnightOkFetch,
      now: () => new Date("2026-12-27T08:00:00.000Z"),
      readItems: (since) =>
        [agedKeep, agedUnhide].filter((p) => p.at >= since.toISOString()),
      root: rOvernight,
    });
    expect(dec27Res).toEqual({ removed: 1, state: "ok", upserted: 1 });
    expect(overnightRemovals).toEqual(["AGED_HIDE"]);
    expect(overnightUpserts).toEqual(["AGED_UNHIDE"]);
    expect(readSyncedPhotoHashes(rOvernight).has("AGED_KEEP")).toBe(true);
    expect(readSyncedPhotoHashes(rOvernight).has("AGED_UNHIDE")).toBe(true);
    expect(readSyncedPhotoHashes(rOvernight).has("AGED_HIDE")).toBe(false);

    // 14. Fractional Apple timestamp boundary + >200 multi-chunk removal interrupted overnight both reconcile cleanly.
    const rMulti = makeTmp("sat-overnight-multi");
    writeSatelliteConfig(
      { collectors: { photos: true, screenWords: false }, origin: ORIGIN },
      rMulti
    );
    writeSatelliteToken(
      {
        accessToken: "tok",
        clientId: "c-mc",
        expiresAt: Date.now() + 86_400_000 * 5,
        origin: ORIGIN,
        refreshToken: "ref",
        status: "ok",
      },
      rMulti
    );
    // Apple CoreData timestamp 817380000.005 (~2026-11-26T10:00:00.005Z) + 201 removable photos on Nov 26.
    const fractionalAppleSec = 817_380_000.005;
    const APPLE_EPOCH_MS = Date.UTC(2001, 0, 1);
    const fractionalIso = new Date(
      APPLE_EPOCH_MS + fractionalAppleSec * 1000
    ).toISOString();
    const fracPhoto = {
      at: fractionalIso,
      favorite: false,
      hasOffset: false,
      isVideo: false,
      ocr: [],
      pictured: [],
      scenes: [],
      uuid: "FRAC_1",
    };
    const bulkRemovables = Array.from({ length: 201 }, (_, i) => ({
      at: "2026-11-26T12:00:00.000Z",
      favorite: false,
      hasOffset: false,
      isVideo: false,
      ocr: [],
      pictured: [],
      scenes: [],
      uuid: `BULK_${i}`,
    }));
    // Dec 26: sync fracPhoto + 201 bulk photos.
    expect(
      await syncPhotosPass({
        fetchFn: overnightOkFetch,
        now: () => new Date("2026-12-26T13:00:00.000Z"),
        readItems: () => [fracPhoto, ...bulkRemovables],
        root: rMulti,
      })
    ).toEqual({ removed: 0, state: "ok", upserted: 202 });
    // Dec 26 evening: edit fracPhoto AND hide all 201 bulk photos; first chunk fails before midnight.
    expect(
      (
        await syncPhotosPass({
          fetchFn: overnightDropFetch,
          now: () => new Date("2026-12-26T23:55:00.000Z"),
          readItems: () => [{ ...fracPhoto, caption: "edited" }],
          root: rMulti,
        })
      ).state
    ).toBe("transient");
    // Dec 27: use production `toAppleS(since.getTime())` so fractional Apple CoreData rounding is exercised faithfully.
    expect(
      fractionalAppleSec >= toAppleS(new Date(fractionalIso).getTime())
    ).toBe(false);
    overnightRemovals.length = 0;
    overnightUpserts.length = 0;
    const dec27Multi = await syncPhotosPass({
      fetchFn: overnightOkFetch,
      now: () => new Date("2026-12-27T08:00:00.000Z"),
      readItems: (since) => {
        const sinceAppleSec = toAppleS(since.getTime());
        return fractionalAppleSec >= sinceAppleSec
          ? [{ ...fracPhoto, caption: "edited" }]
          : [];
      },
      root: rMulti,
    });
    expect(dec27Multi).toEqual({ removed: 201, state: "ok", upserted: 1 });
    expect(overnightUpserts).toEqual(["FRAC_1"]);
    expect(overnightRemovals.length).toBe(201);
    expect(readSyncedPhotoHashes(rMulti).has("FRAC_1")).toBe(true);
    expect(readSyncedPhotoHashes(rMulti).size).toBe(1);
  });

  test("PR 2B: stdin-only pairing, heartbeat bounds/auth, pause preserves spool across refresh, and safe remote unpair", async () => {
    // 1. Argv `pair` is retired and `parseSatellitePairLink` strictly validates `LIFE1-<base64url>` keys.
    const r = mkdtempSync(join(tmpdir(), "sat-pr2b-"));
    expect(
      await runSatelliteCli(
        ["pair", "https://mini.example.com", "CODE1", "PROOF1"],
        r
      )
    ).toBe(2);
    expect(
      parseSatellitePairLink(
        "https://mini.example.com/satellite-pair#code=a&proof=b"
      )
    ).toHaveProperty("error");
    expect(
      parseSatellitePairLink(
        `LIFE1-${Buffer.from(JSON.stringify({ c: "a", o: "http://mini.example.com", p: "b" })).toString("base64url")}`
      )
    ).toHaveProperty("error");
    expect(
      parseSatellitePairLink(
        `LIFE1-${Buffer.from(JSON.stringify({ c: "a", extra: 1, o: "https://mini.example.com", p: "b" })).toString("base64url")}`
      )
    ).toHaveProperty("error");
    const validKey = encodeSatellitePairKey({
      code: "ABC",
      name: "Mac mini",
      origin: "https://mini.example.com",
      proof: "XYZ",
    });
    expect(validKey.startsWith("LIFE1-")).toBe(true);
    expect(parseSatellitePairLink(validKey)).toEqual({
      code: "ABC",
      name: "Mac mini",
      origin: "https://mini.example.com",
      proof: "XYZ",
    });
    expect(
      cleanComputerName("Sample Owner’s MacBook Pro", "Sample Owner")
    ).toBe("MacBook Pro");
    expect(cleanComputerName("Mac.lan")).toBe("Mac");

    // 2. Heartbeat route enforces 4 KB cap, strict schema, and persists status; remote unpair revokes & cleans up.
    const statusFile = join(r, "satellite-status.json");
    const satApp = new Hono<Admitted>()
      .use("*", async (c, next) => {
        c.set("auth", {
          clientId: "sat-client-hb",
          scopes: [],
          token: "tok",
        });
        return await next();
      })
      .route(
        "/",
        satelliteRoutes({
          now: () => new Date("2026-12-26T20:00:00.000Z"),
          statusFile,
        })
      );
    const oversized = await satApp.request(
      "http://localhost/satellite/heartbeat",
      {
        body: JSON.stringify({
          collectors: { photos: true, screenWords: true },
          missingPermissions: [],
          name: "x".repeat(5000),
          paused: false,
          state: "awake",
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      }
    );
    expect(oversized.status).toBe(413);
    // Forward-compat: unknown future fields are stripped (200) instead of making newer helpers look offline,
    // while invalid known fields are still rejected (400).
    const futureField = await satApp.request(
      "http://localhost/satellite/heartbeat",
      {
        body: JSON.stringify({
          collectors: { photos: true, screenWords: true },
          extra: true,
          missingPermissions: [],
          name: "MacBook Pro",
          paused: false,
          state: "awake",
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      }
    );
    expect(futureField.status).toBe(200);
    expect(
      Object.hasOwn(
        readSatelliteStatus(statusFile)["sat-client-hb"] ?? {},
        "extra"
      )
    ).toBe(false);
    const badField = await satApp.request(
      "http://localhost/satellite/heartbeat",
      {
        body: JSON.stringify({
          collectors: { photos: true, screenWords: true },
          missingPermissions: [],
          name: "MacBook Pro",
          paused: false,
          state: "bogus",
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      }
    );
    expect(badField.status).toBe(400);
    const okHb = await satApp.request("http://localhost/satellite/heartbeat", {
      body: JSON.stringify({
        collectors: { photos: true, screenWords: true },
        missingPermissions: [],
        name: "MacBook Pro",
        paused: true,
        state: "awake",
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    expect(okHb.status).toBe(200);
    expect(readSatelliteStatus(statusFile)["sat-client-hb"]?.paused).toBe(true);

    // 3. Mid-flight pause during token refresh preserves pending screen spool AND still allows heartbeats.
    const rPause = mkdtempSync(join(tmpdir(), "sat-pause-"));
    writeSatelliteConfig(
      {
        collectors: { photos: true, screenWords: true },
        origin: "https://mini.example.com",
        paused: false,
      },
      rPause
    );
    writeSatelliteToken(
      {
        accessToken: "expired-access",
        clientId: "sat-pause-1",
        expiresAt: Date.parse("2026-12-26T19:00:00.000Z"),
        origin: "https://mini.example.com",
        refreshToken: "ref-1",
        status: "ok",
      },
      rPause
    );
    appendScreenSpool(
      {
        app: "com.apple.Terminal",
        appName: "Terminal",
        at: "2026-12-26T19:55:00.000Z",
        lines: ["important spooled text"],
        origin: "https://mini.example.com",
        title: "shell",
      },
      rPause
    );
    let collectorUploadAttempted = false;
    let heartbeatReceived = false;
    const pauseFetch: SatelliteFetch = (input) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.endsWith("/auth/oauth2/token")) {
        // Flip paused=true while token refresh is in flight.
        const cfg = readSatelliteConfig(rPause);
        if (cfg) {
          writeSatelliteConfig({ ...cfg, paused: true }, rPause);
        }
        return Promise.resolve(
          Response.json(
            {
              access_token: "fresh-access",
              expires_in: 3600,
              refresh_token: "ref-2",
            },
            { status: 200 }
          )
        );
      }
      if (url.endsWith("/satellite/screen-words")) {
        collectorUploadAttempted = true;
        return Promise.resolve(
          Response.json({ kept: 1, seq: 1 }, { status: 200 })
        );
      }
      if (url.endsWith("/satellite/heartbeat")) {
        heartbeatReceived = true;
        return Promise.resolve(Response.json({ ok: true }, { status: 200 }));
      }
      return Promise.resolve(new Response("not found", { status: 404 }));
    };
    const flushRes = await flushScreenSpoolOnce({
      fetchFn: pauseFetch,
      now: () => new Date("2026-12-26T20:00:00.000Z"),
      root: rPause,
    });
    expect(flushRes).toBe("paused");
    expect(collectorUploadAttempted).toBe(false);
    // Pending batch is preserved (not purged!).
    expect(readPendingScreenBatch(rPause)?.items.length).toBe(1);
    // Heartbeats still work while paused so primary sees "Paused".
    const hbRes = await sendSatelliteHeartbeat("awake", {
      fetchFn: pauseFetch,
      name: "MacBook Pro",
      now: () => new Date("2026-12-26T20:00:00.000Z"),
      root: rPause,
    });
    expect(hbRes).toBe("ok");
    expect(heartbeatReceived).toBe(true);
    // Resuming delivers the preserved pending batch.
    const cfgPaused = readSatelliteConfig(rPause);
    if (cfgPaused) {
      writeSatelliteConfig({ ...cfgPaused, paused: false }, rPause);
    }
    const resumeRes = await flushScreenSpoolOnce({
      fetchFn: pauseFetch,
      now: () => new Date("2026-12-26T20:01:00.000Z"),
      root: rPause,
    });
    expect(resumeRes).toBe("flushed");
    expect(collectorUploadAttempted).toBe(true);
    expect(readPendingScreenBatch(rPause)).toBeUndefined();

    // 4. POST /satellite/collect persists pause BEFORE first heartbeat and survives an in-flight heartbeat with paused:false.
    const badCollect = await satApp.request(
      "http://localhost/satellite/collect",
      {
        body: JSON.stringify({ paused: "yes" }),
        headers: { "content-type": "application/json" },
        method: "POST",
      }
    );
    expect(badCollect.status).toBe(400);
    const preHbStatusFile = join(r, "pre-hb-status.json");
    const preHbApp = new Hono<Admitted>()
      .use("*", async (c, next) => {
        c.set("auth", {
          clientId: "sat-pre-hb",
          scopes: [],
          token: "tok",
        });
        return await next();
      })
      .route(
        "/",
        satelliteRoutes({
          now: () => new Date("2026-12-26T20:00:00.000Z"),
          statusFile: preHbStatusFile,
        })
      );
    expect(
      (
        await preHbApp.request("http://localhost/satellite/collect", {
          body: JSON.stringify({ paused: true }),
          headers: { "content-type": "application/json" },
          method: "POST",
        })
      ).status
    ).toBe(200);
    // In-flight heartbeat reporting paused:false must not undo the requested pause.
    expect(
      (
        await preHbApp.request("http://localhost/satellite/heartbeat", {
          body: JSON.stringify({
            collectors: { photos: true, screenWords: true },
            missingPermissions: [],
            name: "MacBook Pro",
            paused: false,
            state: "awake",
          }),
          headers: { "content-type": "application/json" },
          method: "POST",
        })
      ).status
    ).toBe(200);
    const cfgRes = await preHbApp.request("http://localhost/satellite/config");
    expect(cfgRes.status).toBe(200);
    const cfgJson = z
      .object({ name: z.string(), paused: z.boolean() })
      .parse(await cfgRes.json());
    expect(cfgJson.name.length).toBeGreaterThan(0);
    expect(cfgJson.paused).toBe(true);
    expect(readSatelliteStatus(preHbStatusFile)["sat-pre-hb"]?.paused).toBe(
      true
    );

    // 5. countAcknowledgedPhotos excludes __pending__ rows and historical rows before sinceIso.
    const rCount = mkdtempSync(join(tmpdir(), "sat-count-"));
    commitPhotoSyncBatch(
      [
        { at: "2026-11-01T00:00:00.000Z", contentHash: "h-old", uuid: "OLD" },
        { at: "2026-12-20T00:00:00.000Z", contentHash: "h-cur", uuid: "CUR" },
      ],
      [],
      rCount
    );
    markPendingPhotoBatch(
      [{ at: "2026-12-25T00:00:00.000Z", uuid: "PEND" }],
      [],
      rCount
    );
    expect(countAcknowledgedPhotos(rCount, "2026-12-01T00:00:00.000Z")).toBe(1);

    // 6. POST /satellite/photos/described matches by uuid/cloudGuid/fingerprint without returning text,
    // and sentinel primary rows are skipped by readHandled while ignored by readDescriptionDetails.
    const descPath = join(r, "primary-descs.sqlite");
    writeDescriptions(
      [
        {
          cloudGuid: "CG-1",
          model: "qwen",
          outcome: "described",
          text: "A sunny cafe",
          uuid: "UUID-1",
        },
        {
          fingerprint: "FP-2",
          model: "qwen",
          outcome: "described",
          text: "A mountain trail",
          uuid: "UUID-2",
        },
      ],
      descPath
    );
    const satSentinelPath = satellitePaths(r).photoDescriptions;
    writeDescriptions(
      [
        { model: "primary", outcome: "described", uuid: "UUID-1" },
        {
          model: "qwen",
          outcome: "described",
          text: "Local kept description",
          uuid: "UUID-LOCAL",
        },
      ],
      satSentinelPath
    );
    expect(readHandled(satSentinelPath).has("UUID-1")).toBe(true);
    expect(readDescriptionDetails(["UUID-1"], satSentinelPath).size).toBe(0);
    // Switching primary hosts purges primary-owned sentinels while preserving genuine local descriptions.
    writeSatelliteConfig(
      {
        collectors: { photos: true, screenWords: true },
        origin: "https://a.example.com",
      },
      r
    );
    writeSatelliteConfig(
      {
        collectors: { photos: true, screenWords: true },
        origin: "https://b.example.com",
      },
      r
    );
    expect(readHandled(satSentinelPath).has("UUID-1")).toBe(false);
    expect(readDescriptionDetails(["UUID-LOCAL"], satSentinelPath).size).toBe(
      1
    );

    const prevSources = settings().sources;
    const prevPhotos = settings().photos;
    setSettings({
      ...settings(),
      photos: { source: "satellite" },
      sources: [...new Set([...prevSources, "photos"])],
    });
    try {
      const descApp = new Hono<Admitted>()
        .use("*", async (c, next) => {
          c.set("auth", { clientId: "sat-desc", scopes: [], token: "tok" });
          return await next();
        })
        .route("/", satelliteRoutes({ descriptionsPath: descPath }));
      const descRes = await descApp.request(
        "http://localhost/satellite/photos/described",
        {
          body: JSON.stringify({
            items: [
              { uuid: "UUID-1" },
              { cloudGuid: "CG-1", uuid: "FRESH-LOCAL-UUID" },
              { fingerprint: "FP-2", uuid: "ANOTHER-LOCAL-UUID" },
              { uuid: "UNKNOWN-UUID" },
            ],
          }),
          headers: { "content-type": "application/json" },
          method: "POST",
        }
      );
      expect(descRes.status).toBe(200);
      const descJson = z
        .object({ described: z.array(z.string()) })
        .strict()
        .parse(await descRes.json());
      expect(descJson.described.sort()).toEqual([
        "ANOTHER-LOCAL-UUID",
        "FRESH-LOCAL-UUID",
        "UUID-1",
      ]);
    } finally {
      setSettings({
        ...settings(),
        ...(prevPhotos !== undefined ? { photos: prevPhotos } : {}),
        sources: prevSources,
      });
    }

    // 7. disconnectSatelliteOnPrimary cleans up stored status safely.
    await disconnectSatelliteOnPrimary({
      clientId: "sat-client-hb",
      statusFile,
    });
    expect(readSatelliteStatus(statusFile)["sat-client-hb"]).toBeUndefined();
  });
});
