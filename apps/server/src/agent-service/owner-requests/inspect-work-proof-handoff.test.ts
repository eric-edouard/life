import {
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { z } from "zod";

import {
  ASK_FILES_DIR,
  askFilePathOf,
  sweepAskFiles,
} from "../../agent-service-reads/ask-files";
import { clock, DAY, MIN } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import * as platform from "../../core/platform";
import { setSettings } from "../../core/settings";
import type { Caller } from "../../host/connector/tool-call";
import { askFileRoutes } from "../../host/http/ask-files-routes";
import { admittedPort } from "../../host/http/auth";
import { submitRequestAtConnector } from "../../host/http/tools/submit-request-for-owner";
import { readVisibleCards } from "../../host/messaging/chat-draft-visibility";
import { answerWithResult } from "../../host/owner-requests/answer-result";
import { cursorAt } from "../../memory/asks/draft";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import {
  agentQuestionCheckOf,
  agentQuestionVersionOf,
} from "../../memory/needs-owner/submitted-request-summary";
import { sendOnAnswer } from "../../memory/owner-requests/owner-request-send";
import { STALE_OWNER_REQUEST } from "../../memory/owner-requests/owner-request-version";
import { recordDelivered } from "../../memory/owner-requests/record-delivered";
import {
  Answered,
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
} from "../../memory/owner-requests/submitted-request-events";
import {
  readAll,
  sinceOf,
} from "../../memory/owner-requests/submitted-request-state";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { Correction } from "../../records/correction";
import { token, verify } from "../../test-data/connector/mcp-test-harness";
import { endAssignment, register } from "../assignments/assignment-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  ahead,
  callAgentToolOf,
  matterView,
  on,
  resultOf,
  seeding,
  setup,
  withMatters,
} from "../test-support/test-agent-service";
import { submitAgentRequest } from "./owner-request-asks";
import { resolveReviewFilesForTurn } from "./owner-request-review-files";

// Synthetic end-to-end coverage for "Inspect the work before deciding" (plan/2026-12-24-conversation-requests.md):
// - Amended two-sided design (keep_picture + direct path + revision + worker finish + storage cleanup)
// - Revised multi-page PDF agreement (direct PDF + revision + worker finish + storage cleanup)
// - Cross-device stale actions, tampered/deleted proof bytes, offline retry/restore, correction notes
// - Unauthorized files, pasted hashes, arbitrary paths, reads-only turns, paired agents, unheld-picture refusal
// - Option artwork variants & unrelated file-free choices; review files stay separate from outbound draft attachments.

const makePng = (tag: string) =>
  Buffer.concat([
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpEvgAAAABJRU5ErkJggg==",
      "base64"
    ),
    Buffer.from(`TAG:${tag}`),
  ]);

const makeMultiPagePdf = (revision: string) =>
  Buffer.from(
    [
      "%PDF-1.4",
      "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
      "2 0 obj << /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >> endobj",
      `3 0 obj << /Type /Page /Parent 2 0 R /Contents (${revision} page 1) >> endobj`,
      `4 0 obj << /Type /Page /Parent 2 0 R /Contents (${revision} page 2) >> endobj`,
      "%%EOF",
    ].join("\n"),
    "utf8"
  );

const app = admittedPort(askFileRoutes(), verify);
const Answer = z.object({
  content: z.array(z.object({ text: z.string() })),
  isError: z.boolean(),
});

const must = <T>(value: T | undefined, label = "value"): T => {
  if (value === undefined) {
    throw new Error(`expected ${label}`);
  }
  return value;
};

let t: TestAgentService;
let folder: string;
let own: ReturnType<typeof spyOn<typeof platform, "isOwnLife">>;

const writeAsset = (name: string, bytes: Buffer) => {
  const path = join(folder, name);
  writeFileSync(path, bytes);
  return path;
};

const hisAuth = async () => `Bearer ${await token({ agent: undefined })}`;
const pairedAgentAuth = async () =>
  `Bearer ${await token({ agent: "PairedBot" })}`;

const fetchReview = async (
  card: string,
  index: number,
  {
    authorization,
    thumb = false,
  }: { authorization?: string; thumb?: boolean } = {}
) =>
  await app.request(
    `/files/${card}/review/${index}${thumb ? "?form=thumb" : ""}`,
    {
      headers: authorization === undefined ? {} : { authorization },
    }
  );

const fetchAskFile = async (id: string, authorization?: string) =>
  await app.request(`/files/${id}`, {
    headers: authorization === undefined ? {} : { authorization },
  });

const keepPictureByWorker = async (workerId: string, path: string) => {
  const raw = Answer.parse(
    resultOf(await callAgentToolOf(t, workerId, "keep_picture", { path }))
  );
  expect(raw.isError).toBe(false);
  const text = raw.content[0]?.text ?? "";
  const id = /file_[0-9a-f]{64}/.exec(text)?.[0] ?? "";
  expect(id).toMatch(/^file_[0-9a-f]{64}$/);
  return id;
};

const setupOpenWorker = (name: string, matterId?: string) => {
  const workerId = register(t.agentService, {
    brief: `Test brief: ${name}`,
    folder,
    runtime: "fake",
  });
  const assignment = on(t.agentService, workerId);
  if (matterId !== undefined) {
    seeding(t.agentService.db).run(
      "update assignment set matter_id = ?, opened_by = 'owner', said = 'Prepare and revise the deliverable for review' where id = ?",
      [matterId, assignment.id]
    );
  } else {
    seeding(t.agentService.db).run(
      "update assignment set opened_by = 'owner', said = 'Prepare and revise the deliverable for review' where id = ?",
      [assignment.id]
    );
  }
  seeding(t.agentService.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'first turn', ?)",
    [workerId, assignment.id, clock().toISOString()]
  );
  const refreshed = on(t.agentService, workerId);
  return { assignment: refreshed, workerId };
};

beforeEach(() => {
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(CORRECTIONS, { force: true });
  t = setup();
  setSystemTime();
  t.agentService.db = openAgentServiceStore();
  t.agentService.runtimes = { claude: t.fake.runtime, fake: t.fake.runtime };
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
  own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  folder = mkdtempSync(join(tmpdir(), "inspect-work-proof-"));
});

afterEach(() => {
  own.mockRestore();
  setSystemTime();
  t.agentService.db.close();
  setSettings({ agentService: null });
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(CORRECTIONS, { force: true });
  rmSync(folder, { force: true, recursive: true });
});

test("amended two-sided design: keep_picture + direct attachment, atomic revision, survives worker finish and storage cleanup, never infers consent", async () => {
  const matter = matterView("matter_flyer_01", ["obs_flyer_01"]);
  await withMatters([matter], async () => {
    const { assignment, workerId } = setupOpenWorker(
      "flyer designer",
      matter.id
    );
    const frontBytes = makePng("front-v1");
    const backV1Bytes = makePng("back-v1");
    const backV2Bytes = makePng("back-v2-updated");
    const frontPath = writeAsset("front-v1.png", frontBytes);
    const backV1Path = writeAsset("back-v1.png", backV1Bytes);
    const backV2Path = writeAsset("back-v2.png", backV2Bytes);

    // 1. Worker keeps front via keep_picture, attaches front by kept id and back v1 by local path.
    //    Linking life:file:<frontId> in context is refused because GET /files/:id 404s review-only files.
    const frontId = await keepPictureByWorker(workerId, frontPath);
    await expect(
      submitAgentRequest(t.agentService, assignment, {
        ask: "Approve the two-sided flyer",
        context: `Prepared both sides: [Front](life:file:${frontId}) and back v1.`,
        deadline: ahead(DAY),
        onSilence: null,
        options: [
          { id: "approve", label: "Approve print" },
          { icon: "drop", id: "decline", label: "Not yet" },
        ],
        push: "none",
        question: "Send this two-sided flyer to print?",
        recommended: "approve",
        reviewFiles: [
          {
            changed: false,
            file: frontId,
            label: "Front side",
            name: "front-v1.png",
          },
        ],
        title: "Two-sided flyer proof",
      })
    ).rejects.toThrow("opens nothing");
    const v1 = await submitAgentRequest(t.agentService, assignment, {
      ask: "Approve the two-sided flyer",
      context: "Prepared both sides (front-v1.png and back-v1.png) for review.",
      deadline: ahead(DAY),
      onSilence: null,
      options: [
        { id: "approve", label: "Approve print" },
        { icon: "drop", id: "decline", label: "Not yet" },
      ],
      push: "none",
      question: "Send this two-sided flyer to print?",
      recommended: "approve",
      reviewFiles: [
        {
          changed: false,
          file: frontId,
          label: "Front side",
          name: "front-v1.png",
        },
        {
          changed: true,
          label: "Back side v1",
          name: "back-v1.png",
          path: backV1Path,
        },
      ],
      title: "Two-sided flyer proof",
    });

    expect(v1.attachedFiles).toHaveLength(2);
    expect(v1.attachedFiles?.[0]).toMatchObject({
      changed: false,
      id: frontId,
      index: 0,
      label: "Front side",
      mime: "image/png",
      name: "front-v1.png",
    });
    expect(v1.attachedFiles?.[1]).toMatchObject({
      changed: true,
      index: 1,
      label: "Back side v1",
      mime: "image/png",
      name: "back-v1.png",
    });
    expect(v1.shown).toContain("Review file: back-v1.png");
    expect(v1.shown).toContain("Review file: front-v1.png");
    // Review files are strictly separate from outbound draft attachments.
    const storedV1 = readAll().get(v1.id);
    expect(storedV1?.draft).toBeUndefined();
    expect(storedV1?.reviewFiles).toHaveLength(2);

    // Deliver v1 so it is visible to the owner.
    recordDelivered(v1.id, { verdict: "deliver" });
    const v1CardVersion = agentQuestionVersionOf(
      must(readAll().get(v1.id), "v1 card")
    );

    // Unheld-picture refusal on GET /files/:id is strictly preserved!
    expect((await fetchAskFile(frontId, await hisAuth())).status).toBe(404);
    // Card-bound review route serves bytes to owner's app alone (401 unauth, 403 paired agent).
    expect((await fetchReview(v1.id, 0)).status).toBe(401);
    expect(
      (await fetchReview(v1.id, 0, { authorization: await pairedAgentAuth() }))
        .status
    ).toBe(403);
    const v1FrontRes = await fetchReview(v1.id, 0, {
      authorization: await hisAuth(),
    });
    expect(v1FrontRes.status).toBe(200);
    expect(v1FrontRes.headers.get("cache-control")).toBe("no-store");
    expect(v1FrontRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await v1FrontRes.arrayBuffer())).toEqual(
      new Uint8Array(frontBytes)
    );
    // Opening/downloading a proof file never infers consent or settles the request.
    expect(readAll().get(v1.id)?.answer).toBeUndefined();

    // 2. Back side is amended -> worker replaces v1 with v2, carrying unchanged front and updated back.
    const backV1Id = must(v1.attachedFiles?.[1], "v1 back file").id;
    const v2 = await submitAgentRequest(t.agentService, assignment, {
      ask: "Approve the revised two-sided flyer",
      changed: ["condition"],
      context:
        "Updated the back side with the larger venue map; front is unchanged.",
      deadline: ahead(DAY),
      onSilence: null,
      options: [
        { id: "approve", label: "Approve print" },
        { icon: "drop", id: "decline", label: "Cancel print" },
      ],
      push: "none",
      question: "Approve the revised flyer for print?",
      recommended: "approve",
      reviewFiles: [
        {
          changed: true,
          label: "Back side v2 (updated map)",
          name: "back-v2.png",
          path: backV2Path,
        },
        {
          changed: false,
          file: frontId,
          label: "Front side (unchanged)",
          name: "front-v1.png",
        },
      ],
      revises: v1.id,
      title: "Two-sided flyer proof v2",
    });

    const v1After = agentQuestionsNow().find((d) => d.id === v1.id);
    const v2After = agentQuestionsNow().find((d) => d.id === v2.id);
    expect(v1After?.state).toBe("withdrawn");
    expect(v1After?.withdrawn?.replacedBy).toBe(v2.id);
    expect(v2After?.state).toBe("open");
    const v2CardVersion = agentQuestionVersionOf(must(v2After, "v2 card"));
    expect(v2CardVersion).not.toBe(v1CardVersion);

    // 3. Worker finishes its assignment (delivered Matter card stays open) AND storage cleanup runs 2 days later.
    await endAssignment(
      t.agentService,
      assignment,
      "Delivered revised flyer proof."
    );
    const backV2Id = must(v2.attachedFiles?.[0], "v2 back file").id;
    setSystemTime(new Date(clock().getTime() + 2 * DAY));
    sweepAskFiles(t.agentService.db);

    // Both active v2 files survive cleanup without asking again; superseded back-v1 is swept.
    expect(existsSync(askFilePathOf(backV2Id))).toBe(true);
    expect(existsSync(askFilePathOf(frontId))).toBe(true);
    expect(existsSync(askFilePathOf(backV1Id))).toBe(false);

    // Active v2 files download cleanly with exact bytes.
    const v2BackRes = await fetchReview(v2.id, 0, {
      authorization: await hisAuth(),
    });
    expect(v2BackRes.status).toBe(200);
    expect(new Uint8Array(await v2BackRes.arrayBuffer())).toEqual(
      new Uint8Array(backV2Bytes)
    );
    const v2FrontRes = await fetchReview(v2.id, 1, {
      authorization: await hisAuth(),
    });
    expect(v2FrontRes.status).toBe(200);
    expect(new Uint8Array(await v2FrontRes.arrayBuffer())).toEqual(
      new Uint8Array(frontBytes)
    );

    // 4. Cross-device stale actions: Device B tapping old v1 OR tapping v2 with v1's cardVersion is rejected!
    await expect(
      answerSubmittedRequest(v1.id, ["approve"], undefined, {
        version: { named: v1CardVersion, shown: v1CardVersion },
        via: "connector",
      })
    ).rejects.toThrow("withdrawn");
    await expect(
      answerSubmittedRequest(v2.id, ["approve"], undefined, {
        version: { named: v1CardVersion, shown: v2CardVersion },
        via: "connector",
      })
    ).rejects.toThrow(STALE_OWNER_REQUEST);
    expect(readAll().get(v2.id)?.answer).toBeUndefined();

    // Approving v2 with its current cardVersion succeeds.
    const approved = await answerSubmittedRequest(
      v2.id,
      ["approve"],
      undefined,
      {
        version: { named: v2CardVersion, shown: v2CardVersion },
        via: "connector",
      }
    );
    expect(approved[0]).toMatchObject({
      kind: "answered",
      options: ["approve"],
    });
  });
});

test("revised multi-page PDF agreement: survives worker finish + cleanup, rejects tampered/missing bytes while allowing correction notes and restore retry", async () => {
  const matter = matterView("matter_lease_01", ["obs_lease_01"]);
  await withMatters([matter], async () => {
    const { assignment } = setupOpenWorker("lease reviewer", matter.id);
    const pdfV1Bytes = makeMultiPagePdf("v1-draft");
    const pdfV2Bytes = makeMultiPagePdf("v2-final");
    const scheduleBytes = makeMultiPagePdf("schedule-a");
    const pdfV1Path = writeAsset("studio-lease-v1.pdf", pdfV1Bytes);
    const pdfV2Path = writeAsset("studio-lease-v2.pdf", pdfV2Bytes);
    const schedulePath = writeAsset("schedule-a.pdf", scheduleBytes);

    const v1 = await submitAgentRequest(t.agentService, assignment, {
      ask: "Review the studio lease draft",
      context: "Attached the 2-page lease draft and Schedule A.",
      deadline: ahead(DAY),
      onSilence: null,
      options: [
        { id: "sign", label: "Ready to sign" },
        { icon: "drop", id: "drop", label: "Decline" },
      ],
      push: "none",
      question: "Approve the lease draft to sign?",
      recommended: "sign",
      reviewFiles: [
        {
          changed: true,
          label: "Draft v1",
          name: "Studio Lease v1",
          path: pdfV1Path,
        },
        {
          changed: false,
          label: "Schedule A",
          name: "Schedule A.pdf",
          path: schedulePath,
        },
      ],
      title: "Studio lease v1",
    });
    recordDelivered(v1.id, { verdict: "deliver" });
    const scheduleId = must(v1.attachedFiles?.[1], "schedule file").id;
    // PDF extension is appended automatically when omitted so Quick Look recognizes it.
    expect(v1.attachedFiles?.[0]?.name).toBe("Studio Lease v1.pdf");
    expect(v1.attachedFiles?.[0]?.mime).toBe("application/pdf");

    // Revised agreement v2 replaces v1, carrying unchanged Schedule A by kept id.
    const v2 = await submitAgentRequest(t.agentService, assignment, {
      ask: "Review revised studio lease v2",
      changed: ["condition"],
      context: "Page 2 deposit clause updated; Schedule A unchanged.",
      deadline: ahead(DAY),
      onSilence: null,
      options: [
        { id: "sign", label: "Ready to sign" },
        { icon: "drop", id: "drop", label: "Decline" },
      ],
      push: "none",
      question: "Approve the revised studio lease v2?",
      recommended: "sign",
      reviewFiles: [
        {
          changed: true,
          label: "Page 2 deposit revised",
          name: "Studio Lease v2.pdf",
          path: pdfV2Path,
        },
        {
          changed: false,
          file: scheduleId,
          label: "Schedule A (unchanged)",
          name: "Schedule A.pdf",
        },
      ],
      revises: v1.id,
      title: "Studio lease v2",
    });

    await endAssignment(t.agentService, assignment, "Delivered revised lease.");
    setSystemTime(new Date(clock().getTime() + 2 * DAY));
    sweepAskFiles(t.agentService.db);

    const v2Stored = must(readAll().get(v2.id), "v2 lease card");
    const v2Version = agentQuestionVersionOf(v2Stored);
    const v2PdfId = must(v2.attachedFiles?.[0], "v2 lease pdf").id;
    const v2PdfDiskPath = askFilePathOf(v2PdfId);

    // Wire projection shows both PDFs available; download returns exact PDF bytes; ?form=thumb on PDF returns 404.
    const wire = agentQuestionCheckOf(v2Stored, { statuses: {} });
    expect(wire.reviewFiles).toHaveLength(2);
    expect(wire.options.map((o) => [o.id, o.requiresProofReview])).toEqual([
      ["sign", true],
      ["drop", false],
    ]);
    expect(wire.reviewFiles?.[0]).toMatchObject({
      available: true,
      changed: true,
      index: 0,
      label: "Page 2 deposit revised",
      mime: "application/pdf",
      name: "Studio Lease v2.pdf",
    });
    const pdfRes = await fetchReview(v2.id, 0, {
      authorization: await hisAuth(),
    });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get("content-type")).toBe("application/pdf");
    expect(new Uint8Array(await pdfRes.arrayBuffer())).toEqual(
      new Uint8Array(pdfV2Bytes)
    );
    expect(
      (
        await fetchReview(v2.id, 0, {
          authorization: await hisAuth(),
          thumb: true,
        })
      ).status
    ).toBe(404);

    // Tamper 1 byte in place (same byte length, still starts with %PDF-1.4!) -> sha256 mismatch!
    const originalBytes = readFileSync(v2PdfDiskPath);
    const tamperedBytes = Buffer.from(originalBytes);
    const tamperAt = tamperedBytes.length - 7;
    const prevByte = tamperedBytes[tamperAt] ?? 65;
    tamperedBytes[tamperAt] = prevByte === 65 ? 66 : 65;
    writeFileSync(v2PdfDiskPath, tamperedBytes);

    // Route refuses tampered bytes (404), AND approval is rejected with zero side effects!
    expect(
      (await fetchReview(v2.id, 0, { authorization: await hisAuth() })).status
    ).toBe(404);
    await expect(
      answerSubmittedRequest(v2.id, ["sign"], undefined, {
        version: { named: v2Version, shown: v2Version },
        via: "connector",
      })
    ).rejects.toThrow("required proof");
    expect(readAll().get(v2.id)?.answer).toBeUndefined();

    // Missing file on disk also reports available: false on wire and refuses approval.
    rmSync(v2PdfDiskPath, { force: true });
    expect(
      agentQuestionCheckOf(must(readAll().get(v2.id), "v2 card"), {
        statuses: {},
      }).reviewFiles?.[0]?.available
    ).toBe(false);
    await expect(
      answerSubmittedRequest(v2.id, ["sign"], undefined, {
        version: { named: v2Version, shown: v2Version },
        via: "connector",
      })
    ).rejects.toThrow("required proof");

    // Offline/retry recovery: once valid bytes are back, download returns 200 and approval works!
    writeFileSync(v2PdfDiskPath, originalBytes);
    expect(
      (await fetchReview(v2.id, 0, { authorization: await hisAuth() })).status
    ).toBe(200);
    // Asking for a correction in own words works even if a file is broken: verify on a fresh card below.
    const signed = await answerSubmittedRequest(v2.id, ["sign"], undefined, {
      version: { named: v2Version, shown: v2Version },
      via: "connector",
    });
    expect(signed[0]).toMatchObject({ kind: "answered", options: ["sign"] });
  });
});

test("deleted proof card denies download and cleans bytes; correction note and decline remain available when proof fails", async () => {
  const { assignment } = setupOpenWorker("contract reviewer");
  const pdfPath = writeAsset("nda.pdf", makeMultiPagePdf("nda-v1"));
  const card = await submitAgentRequest(t.agentService, assignment, {
    ask: "Approve NDA",
    context: "Attached the draft NDA.",
    deadline: ahead(DAY),
    onSilence: null,
    options: [
      { id: "approve", label: "Approve" },
      { icon: "drop", id: "decline", label: "Decline" },
    ],
    push: "none",
    question: "Approve this NDA?",
    recommended: "approve",
    reviewFiles: [{ label: "NDA v1", name: "nda.pdf", path: pdfPath }],
    title: "NDA review",
  });
  recordDelivered(card.id, { verdict: "deliver" });
  const version = agentQuestionVersionOf(
    must(readAll().get(card.id), "nda card")
  );
  const fileId = must(card.attachedFiles?.[0], "nda file").id;

  // Remove proof bytes: approval is blocked, but owner can still send a correction note!
  rmSync(askFilePathOf(fileId), { force: true });
  await expect(
    answerSubmittedRequest(card.id, ["approve"], undefined, {
      version: { named: version, shown: version },
      via: "connector",
    })
  ).rejects.toThrow("required proof");

  const correction = await answerSubmittedRequest(
    card.id,
    [],
    "Please re-attach the NDA PDF so I can read it.",
    {
      version: { named: version, shown: version },
      via: "connector",
    }
  );
  expect(correction[0]).toMatchObject({
    kind: "answered",
    note: "Please re-attach the NDA PDF so I can read it.",
    options: [],
  });

  // On a second card with its own unique file: deleting the card via a `deleted` correction immediately returns 404 and lets cleanup sweep bytes immediately.
  const briefPath = writeAsset(
    "brief.pdf",
    makeMultiPagePdf("brief-unique-v1")
  );
  const card2 = await submitAgentRequest(t.agentService, assignment, {
    ask: "Approve brief",
    context: "Attached the brief.",
    deadline: ahead(DAY),
    onSilence: null,
    options: [
      { id: "approve", label: "Approve" },
      { icon: "drop", id: "decline", label: "Decline" },
    ],
    push: "none",
    question: "Approve this brief?",
    recommended: "approve",
    reviewFiles: [{ name: "brief.pdf", path: briefPath }],
    title: "Brief review",
  });
  recordDelivered(card2.id, { verdict: "deliver" });
  const fileId2 = must(card2.attachedFiles?.[0], "brief file").id;
  expect(
    (await fetchReview(card2.id, 0, { authorization: await hisAuth() })).status
  ).toBe(200);

  appendJsonl(CORRECTIONS, Correction, [
    {
      at: clock().toISOString(),
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: [card2.id],
      said: "delete the brief review",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);
  expect(
    (await fetchReview(card2.id, 0, { authorization: await hisAuth() })).status
  ).toBe(404);
  sweepAskFiles(t.agentService.db);
  expect(existsSync(askFilePathOf(fileId2))).toBe(false);
});

test("rejects unauthorized files, pasted hashes, arbitrary paths, reads-only turns, paired agents, and unsupported file types with clear failure reports", async () => {
  const workerA = setupOpenWorker("worker A");
  const workerB = setupOpenWorker("worker B");
  const validImg = writeAsset("design.png", makePng("owned-by-a"));
  const textFile = writeAsset("notes.txt", Buffer.from("not an image or pdf"));
  const htmlFile = writeAsset(
    "page.html",
    Buffer.from("<html><body>hi</body></html>")
  );
  const dirPath = join(folder, "subdir.png");
  mkdirSync(dirPath);

  // Worker A keeps a private picture; Worker B tries to steal/paste its hash -> REFUSED!
  const workerAFileId = await keepPictureByWorker(workerA.workerId, validImg);
  await expect(
    submitAgentRequest(t.agentService, workerB.assignment, {
      ask: "Approve stolen hash",
      context: "Trying to paste another worker's kept file id.",
      deadline: ahead(DAY),
      onSilence: null,
      options: [
        { id: "go", label: "Go" },
        { icon: "drop", id: "no", label: "No" },
      ],
      push: "none",
      question: "Approve?",
      recommended: "go",
      reviewFiles: [{ file: workerAFileId, name: "stolen.png" }],
      title: "Stolen hash test",
    })
  ).rejects.toThrow("not authorized");

  // Unheld file sitting in ASK_FILES_DIR -> pasted hash refused in both reviewFiles AND context link!
  const unheldId = `file_${"e".repeat(64)}`;
  mkdirSync(ASK_FILES_DIR, { recursive: true });
  writeFileSync(askFilePathOf(unheldId), makePng("unheld"));
  await expect(
    submitAgentRequest(t.agentService, workerB.assignment, {
      ask: "Approve unheld",
      context: `Check [this](life:file:${unheldId}).`,
      deadline: ahead(DAY),
      onSilence: null,
      options: [
        { id: "go", label: "Go" },
        { icon: "drop", id: "no", label: "No" },
      ],
      push: "none",
      question: "Approve?",
      recommended: "go",
      title: "Unheld context link",
    })
  ).rejects.toThrow("opens nothing");
  expect((await fetchAskFile(unheldId, await hisAuth())).status).toBe(404);

  // Mixed valid + unsupported/missing files: fails closed, listing EVERY failure AND ready items clearly!
  const mixedError = await submitAgentRequest(
    t.agentService,
    workerA.assignment,
    {
      ask: "Approve mixed",
      context: "Mixed attachments.",
      deadline: ahead(DAY),
      onSilence: null,
      options: [
        { id: "go", label: "Go" },
        { icon: "drop", id: "no", label: "No" },
      ],
      push: "none",
      question: "Approve?",
      recommended: "go",
      reviewFiles: [
        { name: "ok.png", path: validImg },
        { name: "notes.txt", path: textFile },
        { name: "page.html", path: htmlFile },
        { name: "dir.png", path: dirPath },
        { name: "relative.png", path: "relative.png" },
      ],
      title: "Mixed review files",
    }
  ).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
  expect(mixedError).toContain("reviewFiles failed (4 of 5)");
  expect(mixedError).toContain("notes.txt");
  expect(mixedError).toContain("page.html");
  expect(mixedError).toContain("dir.png");
  expect(mixedError).toContain("relative.png");
  expect(mixedError).toContain("Ready: #1 ok.png");

  // Reads-only assignment (stranger-started, opened_by = 'agent_service' with no authorized matter) cannot attach local paths!
  const reader = register(t.agentService, {
    brief: "Test brief: read-only worker",
    folder,
    runtime: "fake",
  });
  const readerAsg = on(t.agentService, reader);
  seeding(t.agentService.db).run(
    "update assignment set opened_by = 'agent_service', matter_id = null where id = ?",
    [readerAsg.id]
  );
  await expect(
    submitAgentRequest(t.agentService, on(t.agentService, reader), {
      ask: "Approve read-only path",
      context: "Attempting disk read from read-only turn.",
      deadline: ahead(DAY),
      onSilence: null,
      options: [
        { id: "go", label: "Go" },
        { icon: "drop", id: "no", label: "No" },
      ],
      push: "none",
      question: "Approve?",
      recommended: "go",
      reviewFiles: [{ path: validImg }],
      title: "Read-only refusal",
    })
  ).rejects.toThrow("read-only");

  // Paired connector agent cannot attach arbitrary paths or pasted hashes!
  const pairedCaller: Caller = {
    agent: "PairedBot",
    can: {
      actsOnHisTurnOnly: false,
      isHisRead: false,
      requiresSaid: false,
      word: "agent",
      writesQuietLine: false,
    },
    isHisPhone: false,
    reader: { id: "PairedBot", kind: "agent" },
    report: () => undefined,
    server: { mode: "connector" },
  };
  await expect(
    submitRequestAtConnector(
      pairedCaller,
      {
        ask: "Approve paired file",
        context: "Paired agent attempting path attach.",
        deadline: ahead(DAY),
        onSilence: null,
        options: [
          { id: "go", label: "Go" },
          { icon: "drop", id: "no", label: "No" },
        ],
        push: "none",
        question: "Approve?",
        recommended: "go",
        reviewFiles: [{ path: validImg }],
        title: "Paired refusal",
      },
      undefined
    )
  ).rejects.toThrow("authorized full-power turn");
});

test("option artwork variants bind per-option proof independently; unrelated file-free choice stays clean and unaffected", async () => {
  const { assignment } = setupOpenWorker("variant designer");
  const variantAPath = writeAsset("option-a.png", makePng("terracotta"));
  const variantBPath = writeAsset("option-b.png", makePng("deep-navy"));

  // Unknown optionId is rejected at submission.
  await expect(
    submitAgentRequest(t.agentService, assignment, {
      ask: "Pick a color variant",
      context: "Two color studies.",
      deadline: ahead(DAY),
      onSilence: null,
      options: [
        { id: "opt_a", label: "Terracotta" },
        { id: "opt_b", label: "Deep navy" },
      ],
      push: "none",
      question: "Which palette?",
      recommended: "opt_a",
      reviewFiles: [{ optionId: "nonexistent", path: variantAPath }],
      title: "Color study",
    })
  ).rejects.toThrow('optionId "nonexistent"');

  const variants = await submitAgentRequest(t.agentService, assignment, {
    ask: "Pick a color variant",
    context: "Compare terracotta vs deep navy.",
    deadline: ahead(DAY),
    onSilence: null,
    options: [
      { id: "opt_a", label: "Terracotta" },
      { id: "opt_b", label: "Deep navy" },
    ],
    push: "none",
    question: "Which cover palette?",
    recommended: "opt_a",
    reviewFiles: [
      {
        changed: true,
        label: "Warm terracotta",
        name: "terracotta.png",
        optionId: "opt_a",
        path: variantAPath,
      },
      {
        changed: true,
        label: "Deep navy",
        name: "deep-navy.png",
        optionId: "opt_b",
        path: variantBPath,
      },
    ],
    title: "Cover palette",
  });
  recordDelivered(variants.id, { verdict: "deliver" });
  const version = agentQuestionVersionOf(
    must(readAll().get(variants.id), "variants card")
  );

  // Break Option A's proof file: picking opt_a is blocked, while picking opt_b (whose proof is intact!) succeeds!
  const optAFileId = must(variants.attachedFiles?.[0], "opt A file").id;
  rmSync(askFilePathOf(optAFileId), { force: true });
  await expect(
    answerSubmittedRequest(variants.id, ["opt_a"], undefined, {
      version: { named: version, shown: version },
      via: "connector",
    })
  ).rejects.toThrow("required proof");
  const pickedB = await answerSubmittedRequest(
    variants.id,
    ["opt_b"],
    undefined,
    {
      version: { named: version, shown: version },
      via: "connector",
    }
  );
  expect(pickedB[0]).toMatchObject({ kind: "answered", options: ["opt_b"] });

  // Unrelated ordinary file-free choice: no reviewFiles key on wire or result, approves normally.
  const plain = await submitAgentRequest(t.agentService, assignment, {
    ask: "Pick a dinner time",
    context: "Table available at 7pm or 8pm.",
    deadline: ahead(DAY),
    onSilence: null,
    options: [
      { id: "seven", label: "7pm" },
      { id: "eight", label: "8pm" },
    ],
    push: "none",
    question: "7pm or 8pm?",
    recommended: "seven",
    title: "Dinner time",
  });
  recordDelivered(plain.id, { verdict: "deliver" });
  expect(plain.attachedFiles).toBeUndefined();
  const plainStored = must(readAll().get(plain.id), "plain card");
  const plainWire = agentQuestionCheckOf(plainStored, { statuses: {} });
  expect("reviewFiles" in plainWire).toBe(false);
  expect(plainWire.options.every((o) => !("requiresProofReview" in o))).toBe(
    true
  );
  const plainVersion = agentQuestionVersionOf(plainStored);
  const answeredPlain = await answerSubmittedRequest(
    plain.id,
    ["eight"],
    undefined,
    {
      version: { named: plainVersion, shown: plainVersion },
      via: "connector",
    }
  );
  expect(answeredPlain[0]).toMatchObject({
    kind: "answered",
    options: ["eight"],
  });

  // Verify answerWithResult refuses a stale version cleanly too (mocked external action never invoked).
  const staleCheck = await submitAgentRequest(t.agentService, assignment, {
    ask: "Confirm file-free pick",
    context: "No files attached.",
    deadline: ahead(DAY),
    onSilence: null,
    options: [
      { id: "yes", label: "Yes" },
      { icon: "drop", id: "no", label: "No" },
    ],
    push: "none",
    question: "Confirm?",
    recommended: "yes",
    title: "Plain confirm",
  });
  recordDelivered(staleCheck.id, { verdict: "deliver" });
  await expect(
    answerWithResult(
      staleCheck.id,
      { cardVersion: "0000000000000000", options: ["yes"] },
      { isHisPhone: true, reader: { kind: "owner" }, report: () => undefined }
    )
  ).rejects.toThrow(STALE_OWNER_REQUEST);
});

test("proof-bound drafts stay off chat inline surface, revise atomically on changed proofs, and block send when proof changes before delivery", async () => {
  const { assignment, workerId } = setupOpenWorker("proof draft worker");
  const proofV1Path = writeAsset("proof-v1.png", makePng("draft-proof-v1"));
  const proofV2Path = writeAsset("proof-v2.png", makePng("draft-proof-v2"));
  const resolveFakeChat = (asked: { to: string; text?: string }) =>
    Promise.resolve({
      channel: "whatsapp",
      chat: "chat-proof-1",
      text: asked.text ?? "Looks good to print.",
      to: asked.to,
    });
  const held = {
    assignment: assignment.id,
    resolveReviewFiles: (
      files: Parameters<typeof resolveReviewFilesForTurn>[1]
    ) =>
      resolveReviewFilesForTurn(
        t.agentService.db,
        files,
        { agent: workerId, assignment: assignment.id },
        assignment
      ),
  };

  const v1 = await submitOwnerRequest(
    "agent_service",
    {
      agent: workerId,
      ask: "Approve proof and send confirmation",
      context: "Attached proof v1 alongside the confirmation message.",
      deadline: ahead(DAY),
      draft: {
        channel: "whatsapp",
        text: "Approved to print v1.",
        to: "Print Shop",
      },
      onSilence: null,
      options: [
        { id: "send", label: "Send", outgoing: true },
        { icon: "drop", id: "drop", label: "Drop" },
      ],
      push: "none",
      question: "Send print approval?",
      recommended: "send",
      reviewFiles: [
        { label: "Proof v1", name: "proof-v1.png", path: proofV1Path },
      ],
      title: "Print approval v1",
    },
    clock(),
    resolveFakeChat,
    held
  );
  recordDelivered(v1.id, { verdict: "deliver" });

  // Proof-bound draft must never appear on ChatPage's inline draft surface.
  expect(
    readVisibleCards(agentQuestionsNow(), clock(), new Set()).cards.size
  ).toBe(0);

  // Proof changes -> worker supersedes v1 atomically via `revises`, withdrawing v1.
  const v1Version = agentQuestionVersionOf(
    must(readAll().get(v1.id), "v1 proof draft")
  );
  const v2 = await submitOwnerRequest(
    "agent_service",
    {
      agent: workerId,
      ask: "Approve revised proof and send confirmation",
      changed: ["condition"],
      context: "Updated proof v2 replaces v1.",
      deadline: ahead(DAY),
      draft: {
        channel: "whatsapp",
        text: "Approved to print v2.",
        to: "Print Shop",
      },
      onSilence: null,
      options: [
        { id: "send", label: "Send", outgoing: true },
        { icon: "drop", id: "drop", label: "Drop" },
      ],
      push: "none",
      question: "Send revised print approval?",
      recommended: "send",
      reviewFiles: [
        {
          changed: true,
          label: "Proof v2",
          name: "proof-v2.png",
          path: proofV2Path,
        },
      ],
      revises: v1.id,
      title: "Print approval v2",
    },
    clock(),
    resolveFakeChat,
    held
  );
  const v1After = agentQuestionsNow().find((d) => d.id === v1.id);
  expect(v1After?.state).toBe("withdrawn");
  expect(v1After?.withdrawn?.replacedBy).toBe(v2.id);

  // Stale approval of v2 with v1's cardVersion is rejected.
  const v2Stored = must(readAll().get(v2.id), "v2 proof draft");
  const v2Version = agentQuestionVersionOf(v2Stored);
  expect(v2Version).not.toBe(v1Version);
  await expect(
    answerSubmittedRequest(v2.id, ["send"], undefined, {
      version: { named: v1Version, shown: v2Version },
      via: "connector",
    })
  ).rejects.toThrow(STALE_OWNER_REQUEST);

  // Even if proof bytes vanish after recording an answer, sendOnAnswer fails closed without delivering.
  const v2FileId = must(v2.attachedFiles?.[0], "v2 proof file").id;
  const directAnswer: z.infer<typeof Answered> = {
    at: clock().toISOString(),
    cardVersion: v2Version,
    id: v2.id,
    kind: "answered",
    options: ["send"],
    schemaVersion: OWNER_REQUESTS_VERSION,
    via: "connector",
  };
  appendJsonl(OWNER_REQUESTS, Answered, [directAnswer]);
  rmSync(askFilePathOf(v2FileId), { force: true });
  let delivered = false;
  const sendOutcome = await sendOnAnswer(
    {
      ...v2Stored,
      answer: directAnswer,
      draft: must(v2Stored.draft, "v2 draft"),
    },
    {
      deliver: () => {
        delivered = true;
        return Promise.resolve(["should-never-send"]);
      },
    }
  );
  expect(sendOutcome).toMatchObject({ kind: "send-failed" });
  expect(sendOutcome.kind === "send-failed" && sendOutcome.error).toContain(
    "required proof"
  );
  expect(delivered).toBe(false);
});

test("onSilence refuses proof-bound approval options while allowing decline, later, null, or unbound options", async () => {
  const { assignment } = setupOpenWorker("silence guard worker");
  const proofPath = writeAsset("silence-proof.png", makePng("silence-proof"));

  // Card-wide proof: approving option cannot be selected on silence.
  await expect(
    submitAgentRequest(t.agentService, assignment, {
      ask: "Approve proof",
      context: "Attached proof for inspection.",
      deadline: ahead(DAY),
      onSilence: "approve",
      options: [
        { id: "approve", label: "Approve" },
        { icon: "drop", id: "decline", label: "Decline" },
      ],
      push: "none",
      question: "Approve this proof?",
      recommended: "approve",
      reviewFiles: [{ name: "silence-proof.png", path: proofPath }],
      title: "Silence approval blocked",
    })
  ).rejects.toThrow("proof-bound approval");

  // Card-wide proof: drop/decline option is allowed on silence.
  const declinedOnSilence = await submitAgentRequest(
    t.agentService,
    assignment,
    {
      ask: "Approve proof",
      context: "Attached proof for inspection.",
      deadline: ahead(DAY),
      onSilence: "decline",
      options: [
        { id: "approve", label: "Approve" },
        { icon: "drop", id: "decline", label: "Decline" },
      ],
      push: "none",
      question: "Approve this proof?",
      recommended: "approve",
      reviewFiles: [{ name: "silence-proof.png", path: proofPath }],
      title: "Silence decline allowed",
    }
  );
  expect(readAll().get(declinedOnSilence.id)?.onSilence).toBe("decline");

  // Per-option proof: bound option refused on silence, unbound option allowed.
  await expect(
    submitAgentRequest(t.agentService, assignment, {
      ask: "Pick a variant",
      context: "Option A carries proof.",
      deadline: ahead(DAY),
      onSilence: "opt_a",
      options: [
        { id: "opt_a", label: "Option A" },
        { id: "opt_b", label: "Option B" },
      ],
      push: "none",
      question: "Which option?",
      recommended: "opt_a",
      reviewFiles: [
        { name: "silence-proof.png", optionId: "opt_a", path: proofPath },
      ],
      title: "Per-option silence blocked",
    })
  ).rejects.toThrow("proof-bound approval");

  const unboundSilence = await submitAgentRequest(t.agentService, assignment, {
    ask: "Pick a variant",
    context: "Only Option A carries proof.",
    deadline: ahead(DAY),
    onSilence: "opt_b",
    options: [
      { id: "opt_a", label: "Option A" },
      { id: "opt_b", label: "Option B" },
    ],
    push: "none",
    question: "Which option?",
    recommended: "opt_a",
    reviewFiles: [
      { name: "silence-proof.png", optionId: "opt_a", path: proofPath },
    ],
    title: "Per-option unbound silence allowed",
  });
  expect(readAll().get(unboundSilence.id)?.onSilence).toBe("opt_b");
});

test("revising a proof-bound draft without d.revision preserves original sinceOf unread-message guard", async () => {
  const { assignment, workerId } = setupOpenWorker("proof cursor worker");
  const proofV1Path = writeAsset("cursor-v1.png", makePng("cursor-v1"));
  const proofV2Path = writeAsset("cursor-v2.png", makePng("cursor-v2"));
  const t0 = clock();
  const t1 = new Date(t0.getTime() + 5 * MIN);
  const resolveFakeChat = (
    asked: { to: string; text?: string },
    at: Date = clock(),
    _sources?: unknown,
    onSeen?: (since: ReturnType<typeof cursorAt>) => void
  ) => {
    onSeen?.({ ...cursorAt(at), sameSecond: [`msg-at-${at.getTime()}`] });
    return Promise.resolve({
      channel: "whatsapp",
      chat: "chat-proof-cursor",
      text: asked.text ?? "Approved.",
      to: asked.to,
    });
  };
  const held = {
    assignment: assignment.id,
    resolveReviewFiles: (
      files: Parameters<typeof resolveReviewFilesForTurn>[1]
    ) =>
      resolveReviewFilesForTurn(
        t.agentService.db,
        files,
        { agent: workerId, assignment: assignment.id },
        assignment
      ),
  };

  const v1 = await submitOwnerRequest(
    "agent_service",
    {
      agent: workerId,
      ask: "Approve proof v1",
      context: "Proof v1 ready.",
      deadline: ahead(DAY),
      draft: { channel: "whatsapp", text: "Approved v1.", to: "Print Shop" },
      onSilence: null,
      options: [
        { id: "send", label: "Send", outgoing: true },
        { icon: "drop", id: "drop", label: "Drop" },
      ],
      push: "none",
      question: "Send v1?",
      recommended: "send",
      reviewFiles: [{ name: "cursor-v1.png", path: proofV1Path }],
      title: "Proof cursor v1",
    },
    t0,
    resolveFakeChat,
    held
  );
  recordDelivered(v1.id, { verdict: "deliver" });
  const v1Stored = must(readAll().get(v1.id), "v1 cursor card");
  const v1Since = sinceOf(v1Stored);

  // Worker revises proof 5 minutes later WITHOUT owner-requested d.revision.
  const revise = (changed: "condition" | "message", id: string, at: Date) =>
    submitOwnerRequest(
      "agent_service",
      {
        agent: workerId,
        ask: "Approve proof v2",
        changed: [changed],
        context: "Proof v2 updated.",
        deadline: ahead(DAY),
        draft: { channel: "whatsapp", text: "Approved v2.", to: "Print Shop" },
        onSilence: null,
        options: [
          { id: "send", label: "Send", outgoing: true },
          { icon: "drop", id: "drop", label: "Drop" },
        ],
        push: "none",
        question: "Send v2?",
        recommended: "send",
        reviewFiles: [
          { changed: true, name: "cursor-v2.png", path: proofV2Path },
        ],
        revises: id,
        title: "Proof cursor v2",
      },
      at,
      resolveFakeChat,
      held
    );
  const v2 = await revise("condition", v1.id, t1);
  const v2Stored = must(readAll().get(v2.id), "v2 cursor card");
  expect(v2Stored.at).toBe(t0.toISOString());
  expect(sinceOf(v2Stored)).toEqual(v1Since);
  recordDelivered(v2.id, { verdict: "deliver" });
  const t2 = new Date(t1.getTime() + MIN);
  const v3 = await revise("message", v2.id, t2);
  expect(sinceOf(must(readAll().get(v3.id), "message revision"))).toEqual({
    ...cursorAt(t2),
    sameSecond: [`msg-at-${t2.getTime()}`],
  });
});

test("proof-mark-ignores-names: an asker's id, label or plan decline never lifts the proof, on the wire, on his answer or on silence", async () => {
  const { assignment } = setupOpenWorker("disguised approval worker");
  const proofPath = writeAsset("disguised.png", makePng("disguised-v1"));
  const ask = {
    ask: "Approve proof",
    context: "Attached proof.",
    deadline: ahead(DAY),
    onSilence: null as string | null,
    options: [
      { id: "wait", label: "Approve" },
      { id: "decline", label: "Go ahead" },
      { icon: "later" as const, id: "tomorrow", label: "Tomorrow" },
    ],
    plan: [{ by: "agent" as const, text: "Ship the change" }],
    push: "none" as const,
    question: "Approve this proof?",
    recommended: "wait",
    reviewFiles: [{ name: "disguised.png", path: proofPath }],
    title: "Disguised approval",
  };
  for (const onSilence of ["wait", "decline"]) {
    await expect(
      submitAgentRequest(t.agentService, assignment, { ...ask, onSilence })
    ).rejects.toThrow("proof-bound approval option");
  }

  const card = await submitAgentRequest(t.agentService, assignment, ask);
  recordDelivered(card.id, { verdict: "deliver" });
  const stored = must(readAll().get(card.id), "disguised card");
  const wire = agentQuestionCheckOf(stored, { statuses: {} });
  expect(wire.options.map((o) => [o.id, o.requiresProofReview])).toEqual([
    ["wait", true],
    ["decline", true],
    ["tomorrow", false],
    ["drop", false],
  ]);

  const version = agentQuestionVersionOf(stored);
  const fileId = must(card.attachedFiles?.[0], "disguised proof file").id;
  rmSync(askFilePathOf(fileId), { force: true });
  const answer = (id: string) =>
    answerSubmittedRequest(card.id, [id], undefined, {
      version: { named: version, shown: version },
      via: "connector",
    });
  await expect(answer("wait")).rejects.toThrow("required proof");
  await expect(answer("decline")).rejects.toThrow("required proof");
  expect((await answer("tomorrow"))[0]).toMatchObject({ kind: "answered" });
});
