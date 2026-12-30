import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openTurn, turnOf } from "../agent-service-reads/agent-service-read";
import { SCHEMA } from "../agent-service-reads/agent-service-schema";
import { readSettings, setSettings } from "../core/settings";
import {
  LOCAL_PORT,
  T3_CLAIM_AND_ARM_PATH,
  T3_RELEASE_CLAIM_PATH,
} from "../host/connector/connector-http";
import { appendMatterEvent } from "../memory/matters/matter-writer";
import { activeTurnCredentialOf } from "./runtimes/session-tool-credentials";
import type { ActiveT3Turn, NativeT3TurnHandle } from "./runtimes/t3/t3-turn";
import { attachNativeT3Turn } from "./runtimes/t3/t3-turn";
import type { T3Projection, T3StreamItem } from "./runtimes/t3/t3-wire";
import type { AgentService } from "./store/agent-service-writes";
import { createTurnAdmissionHandlers } from "./t3-turn-admission";
import type { TurnAdmissionDeps } from "./t3-turn-admission";
import { fakeRuntime } from "./test-support/fake-runtime";
import {
  fakeT3Runtime as fakeT3,
  t3TestAgent as testAgent,
} from "./test-support/t3-runtime-harness";

const SECRET = "test-admission-secret-1234";
const dirs: string[] = [];

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { force: true, recursive: true });
  }
});

function makeService(): { db: Database; service: AgentService } {
  const dir = mkdtempSync(join(tmpdir(), "life-t3-admit-"));
  dirs.push(dir);
  const db = new Database(join(dir, "agent-service.sqlite"));
  db.exec(SCHEMA);
  return { db, service: { db, runtimes: { codex: fakeRuntime().runtime } } };
}

function seedWorker(
  db: Database,
  opts: {
    agentId?: string;
    assignmentId?: string;
    openedBy?: "owner" | "agent_service";
    role?: string | null;
    session?: string | null;
    status?: "active" | "stopped" | "ended";
  } = {}
) {
  const agentId = opts.agentId ?? "agt_worker_1";
  const assignmentId = opts.assignmentId ?? "asg_1";
  const session = opts.session === undefined ? "thread_worker_1" : opts.session;
  const now = "2026-12-30T10:00:00.000Z";
  db.query(
    `insert into agent (id, role, status, brief, folder, runtime, session, created_at)
     values (?, ?, ?, 'Work', ?, 'codex', ?, ?)`
  ).run(
    agentId,
    opts.role ?? null,
    opts.status ?? "active",
    tmpdir(),
    session,
    now
  );
  db.query(
    `insert into assignment (id, agent_id, opened_by, opened_at, wait_events, wait_is_default, wait_until)
     values (?, ?, ?, ?, '[]', 1, '2026-12-31T10:00:00.000Z')`
  ).run(assignmentId, agentId, opts.openedBy ?? "owner", now);
  return { agentId, assignmentId, session };
}

function post(
  handler: (service: AgentService, req: Request) => Promise<Response>,
  service: AgentService,
  path: string,
  body: unknown,
  headers: Record<string, string> = { authorization: `Bearer ${SECRET}` },
  host = `127.0.0.1:${LOCAL_PORT}`
) {
  return handler(
    service,
    new Request(`http://${host}${path}`, {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json", ...headers },
      method: "POST",
    })
  );
}

function fakeNativeHandle(threadId: string) {
  const begun = Promise.withResolvers<void>();
  const ended = Promise.withResolvers<{ ok: boolean; why?: string }>();
  let adopted = false;
  let releasedReason: string | undefined;
  let snapshotsFed = 0;
  const handle: NativeT3TurnHandle & {
    modelSelection: { instanceId: string; model: string; options: [] };
  } = {
    begun: begun.promise,
    ended: ended.promise,
    feedSnapshot: () => {
      snapshotsFed += 1;
      adopted = true;
    },
    hasAdopted: () => adopted,
    link: `t3-thread:${threadId}`,
    modelSelection: { instanceId: "codex", model: "gpt-test", options: [] },
    ref: threadId,
    release: (reason) => {
      releasedReason = reason;
      begun.reject(new Error(reason));
      return Promise.resolve();
    },
  };
  return {
    adopt: () => {
      adopted = true;
    },
    begun,
    ended,
    handle,
    releasedReason: () => releasedReason,
    snapshotsFed: () => snapshotsFed,
  };
}

function makeDeps(
  overrides: Partial<NonNullable<TurnAdmissionDeps["runtimes"]>> & {
    adoptionTimeoutMs?: number;
  } = {}
): TurnAdmissionDeps {
  return {
    adoptionTimeoutMs: overrides.adoptionTimeoutMs ?? 500,
    runtimes: {
      activeTurn: overrides.activeTurn ?? (() => undefined),
      admissionSecret: overrides.admissionSecret ?? (() => SECRET),
      attachNativeTurn:
        overrides.attachNativeTurn ??
        (({ threadId }) => Promise.resolve(fakeNativeHandle(threadId).handle)),
      projectionOf:
        overrides.projectionOf ??
        (() =>
          Promise.resolve({
            messages: [],
            providerThreads: [],
            providerTurns: [],
            runs: [],
            turnItems: [],
          } satisfies T3Projection)),
    },
  };
}

describe("native T3 turn admission", () => {
  test("missing or wrong bearer secret returns 401; browser origin and non-loopback host return 403; unknown thread returns 404", async () => {
    const { service } = makeService();
    const handlers = createTurnAdmissionHandlers(makeDeps());
    const payload = {
      commandId: "cmd_1",
      dispatchMode: { type: "start_immediately" },
      messageId: "msg_1",
      threadId: "thread_unknown",
    };

    expect(
      (
        await post(
          handlers.claimAndArm,
          service,
          T3_CLAIM_AND_ARM_PATH,
          payload,
          {}
        )
      ).status
    ).toBe(401);
    expect(
      (
        await post(
          handlers.claimAndArm,
          service,
          T3_CLAIM_AND_ARM_PATH,
          payload,
          {
            authorization: "Bearer wrong-secret",
          }
        )
      ).status
    ).toBe(401);
    expect(
      (
        await post(
          handlers.claimAndArm,
          service,
          T3_CLAIM_AND_ARM_PATH,
          payload,
          {
            authorization: `Bearer ${SECRET}`,
            origin: "https://evil.example.test",
          }
        )
      ).status
    ).toBe(403);
    expect(
      (
        await post(
          handlers.claimAndArm,
          service,
          T3_CLAIM_AND_ARM_PATH,
          payload,
          { authorization: `Bearer ${SECRET}` },
          "rebound.example.test:46202"
        )
      ).status
    ).toBe(403);
    expect(
      (
        await post(
          handlers.claimAndArm,
          service,
          T3_CLAIM_AND_ARM_PATH,
          payload
        )
      ).status
    ).toBe(404);
  });

  test("strictly refuses life-reads-*, plugin-chat, life-isolated-*, life-main-*, stopped/ended agents, and reserved roles", async () => {
    const { db, service } = makeService();
    seedWorker(db, {
      agentId: "agt_stopped",
      assignmentId: "asg_stopped",
      session: "thread_stopped",
      status: "stopped",
    });
    seedWorker(db, {
      agentId: "agt_plugin",
      assignmentId: "asg_plugin",
      role: "plugin_chat",
      session: "thread_plugin",
    });
    const handlers = createTurnAdmissionHandlers(makeDeps());

    for (const threadId of [
      "life-reads-1",
      "life-reads-plugin-1",
      "life-no-tools-1",
      "life-isolated-worker-1",
      "life-main-1",
    ]) {
      const res = await post(
        handlers.claimAndArm,
        service,
        T3_CLAIM_AND_ARM_PATH,
        {
          commandId: `cmd_${threadId}`,
          dispatchMode: { type: "start_immediately" },
          messageId: "msg_1",
          threadId,
        }
      );
      expect(res.status).toBe(403);
    }

    expect(
      (
        await post(handlers.claimAndArm, service, T3_CLAIM_AND_ARM_PATH, {
          commandId: "cmd_stopped",
          dispatchMode: { type: "start_immediately" },
          messageId: "msg_1",
          threadId: "thread_stopped",
        })
      ).status
    ).toBe(404);

    expect(
      (
        await post(handlers.claimAndArm, service, T3_CLAIM_AND_ARM_PATH, {
          commandId: "cmd_plugin",
          dispatchMode: { type: "start_immediately" },
          messageId: "msg_1",
          threadId: "thread_plugin",
        })
      ).status
    ).toBe(404);
  });

  test("concurrent and repeated commandId dedup never double-claims", async () => {
    const { db, service } = makeService();
    seedWorker(db);
    let attachCalls = 0;
    const gate = Promise.withResolvers<void>();
    const fake = fakeNativeHandle("thread_worker_1");
    const handlers = createTurnAdmissionHandlers(
      makeDeps({
        attachNativeTurn: async () => {
          attachCalls += 1;
          await gate.promise;
          return fake.handle;
        },
      })
    );
    const body = {
      commandId: "cmd_dup",
      dispatchMode: { type: "start_immediately" },
      messageId: "msg_dup",
      threadId: "thread_worker_1",
    };

    const p1 = post(handlers.claimAndArm, service, T3_CLAIM_AND_ARM_PATH, body);
    const p2 = post(handlers.claimAndArm, service, T3_CLAIM_AND_ARM_PATH, body);
    gate.resolve();
    const [r1, r2] = await Promise.all([p1, p2]);
    const r3 = await post(
      handlers.claimAndArm,
      service,
      T3_CLAIM_AND_ARM_PATH,
      body
    );

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(200);
    expect(attachCalls).toBe(1);
    const j1 = (await r1.json()) as { turnId: number };
    const j2 = (await r2.json()) as { turnId: number };
    const j3 = (await r3.json()) as { turnId: number };
    expect(j1.turnId).toBe(j2.turnId);
    expect(j1.turnId).toBe(j3.turnId);
  });

  test("busy turn tracks steer_active and queued follow-ups, drops on release-claim, and refuses conflicting assignment", async () => {
    const { db, service } = makeService();
    seedWorker(db);
    db.query(
      `insert into turn (agent_id, assignment_id, cause, started_at)
       values ('agt_worker_1', 'asg_1', 'answer', '2026-12-30T10:00:00.000Z')`
    ).run();

    const steered: string[] = [];
    const dropped: string[] = [];
    const active: ActiveT3Turn = {
      agentId: "agt_worker_1",
      cut: () => undefined,
      dropSteered: (id) => dropped.push(id),
      isWaiting: () => false,
      noteSteered: (id) => steered.push(id),
      runId: () => "run_active_1",
      starting: () => () => undefined,
      stopping: () => undefined,
    };

    const handlers = createTurnAdmissionHandlers(
      makeDeps({ activeTurn: () => active })
    );

    const steerRes = await post(
      handlers.claimAndArm,
      service,
      T3_CLAIM_AND_ARM_PATH,
      {
        commandId: "cmd_steer",
        dispatchMode: { targetRunId: "run_active_1", type: "steer_active" },
        messageId: "msg_steer",
        threadId: "thread_worker_1",
      }
    );
    expect(steerRes.status).toBe(200);
    expect((await steerRes.json()) as { mode: string }).toMatchObject({
      mode: "steered",
    });
    expect(steered).toEqual(["msg_steer"]);

    const relRes = await post(
      handlers.releaseClaim,
      service,
      T3_RELEASE_CLAIM_PATH,
      {
        commandId: "cmd_steer",
        reason: "dispatch rejected",
        threadId: "thread_worker_1",
      }
    );
    expect(relRes.status).toBe(200);
    expect(dropped).toEqual(["msg_steer"]);

    const queueRes = await post(
      handlers.claimAndArm,
      service,
      T3_CLAIM_AND_ARM_PATH,
      {
        commandId: "cmd_queue",
        dispatchMode: { type: "queue_follow_up" },
        messageId: "msg_queue",
        threadId: "thread_worker_1",
      }
    );
    expect(queueRes.status).toBe(200);
    expect((await queueRes.json()) as { mode: string }).toMatchObject({
      mode: "queued",
    });
    expect(steered).toContain("msg_queue");

    const mismatchRes = await post(
      handlers.claimAndArm,
      service,
      T3_CLAIM_AND_ARM_PATH,
      {
        commandId: "cmd_mismatch",
        dispatchMode: { targetRunId: "run_other", type: "steer_active" },
        messageId: "msg_mismatch",
        threadId: "thread_worker_1",
      }
    );
    expect(mismatchRes.status).toBe(409);

    const conflictActive: ActiveT3Turn = { ...active, agentId: "agt_other" };
    const conflictHandlers = createTurnAdmissionHandlers(
      makeDeps({ activeTurn: () => conflictActive })
    );
    const conflictRes = await post(
      conflictHandlers.claimAndArm,
      service,
      T3_CLAIM_AND_ARM_PATH,
      {
        commandId: "cmd_conflict",
        dispatchMode: { targetRunId: "run_active_1", type: "steer_active" },
        messageId: "msg_conflict",
        threadId: "thread_worker_1",
      }
    );
    expect(conflictRes.status).toBe(409);
  });

  test("idle worker claims turn, issues trn_ credential, settles and revokes credential on run.ended", async () => {
    const { db, service } = makeService();
    seedWorker(db);
    const fake = fakeNativeHandle("thread_worker_1");
    let sawMessageId = "";
    const handlers = createTurnAdmissionHandlers(
      makeDeps({
        attachNativeTurn: ({ messageId }) => {
          sawMessageId = messageId;
          return Promise.resolve(fake.handle);
        },
      })
    );

    const res = await post(
      handlers.claimAndArm,
      service,
      T3_CLAIM_AND_ARM_PATH,
      {
        commandId: "cmd_idle",
        dispatchMode: { type: "start_immediately" },
        messageId: "msg_native_1",
        threadId: "thread_worker_1",
      }
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { mode: string; turnId: number };
    expect(body.mode).toBe("claimed");
    expect(sawMessageId).toBe("msg_native_1");
    expect(activeTurnCredentialOf(db, body.turnId)?.power).toBe("full");

    fake.adopt();
    fake.begun.resolve();
    fake.ended.resolve({ ok: true });
    await Bun.sleep(25);

    expect(turnOf(db, body.turnId)?.ended_at).not.toBeNull();
    expect(activeTurnCredentialOf(db, body.turnId)).toBeUndefined();
  });

  test("attachNativeT3Turn arms doors with empty armedRuns before returning, syncs armedRuns on run adoption, and disarms on run.ended", async () => {
    const f = fakeT3();
    const armCalls: Array<{ armedRuns?: string[]; updateRunsOnly?: boolean }> =
      [];
    const disarmCalls: string[] = [];
    f.client.armMcpDoors = (input) => {
      armCalls.push({
        armedRuns: input.armedRuns,
        updateRunsOnly: input.updateRunsOnly,
      });
      return Promise.resolve();
    };
    f.client.disarmMcpDoors = (threadId) => {
      disarmCalls.push(threadId);
      return Promise.resolve({
        hadStrayWhileDisarmed: false,
        inFlightAtDisarm: 0,
      });
    };

    const handle = await attachNativeT3Turn(
      {
        active: new Map(),
        deps: f.deps,
        dirtyThreads: new Set(),
        instructionsText: "Worker instructions",
        lastKnownRuns: new Map(),
        observed: () => () => undefined,
        projectId: "proj_1",
        projectTitle: "Life",
        r: {
          client: f.client,
          isSyncingSettings: false,
          projects: new Set(["proj_1"]),
          server: {
            bootstrapSecret: "s",
            exited: new Promise(() => undefined),
            stop: () => Promise.resolve(),
            url: "http://127.0.0.1:1",
          },
          syncedSettings: {
            autoUpdateProviders: false,
            backgroundCompaction: true,
            keepAwake: true,
            promptSuggestions: true,
          },
        },
        retitle: () => undefined,
        steerInto: () => Promise.resolve(false),
        stopLeftTasks: () => Promise.resolve(true),
        stopRun: () => Promise.resolve(),
        suggestionAborts: new Map(),
        title: "Worker",
        titles: new Map(),
        unconfirmed: new Map(),
        unload: () => Promise.resolve(true),
        unloading: new Map(),
      },
      {
        agent: testAgent({
          agentToolConnection: {
            key: "trn_native_test_key",
            url: "http://127.0.0.1:46202/mcp/agt_1",
          },
          isMainSession: false,
          power: "full",
        }),
        messageId: "msg_native_arm",
        modelSelection: {
          instanceId: "codex",
          model: "gpt-test",
          options: [],
        },
        onUpdate: () => undefined,
        threadId: "thread_worker_arm",
      }
    );

    // Before T3 starts the run, root MCP doors are armed with empty armedRuns (early child calls fail closed).
    expect(armCalls[0]).toEqual({ armedRuns: [], updateRunsOnly: undefined });
    expect(handle.hasAdopted()).toBe(false);

    // When T3 starts the run matching messageId, armedRuns syncs with updateRunsOnly: true.
    f.run("thread_worker_arm", "msg_native_arm", "running");
    expect(handle.hasAdopted()).toBe(true);
    expect(armCalls.at(-1)).toMatchObject({ updateRunsOnly: true });
    expect(armCalls.at(-1)?.armedRuns?.length).toBe(1);

    // Completing the run settles and disarms MCP doors.
    f.run("thread_worker_arm", "msg_native_arm", "completed");
    const end = await handle.ended;
    expect(end.ok).toBe(true);
    await Bun.sleep(10);
    expect(disarmCalls).toEqual(["thread_worker_arm"]);
  });

  test("release-claim rolls back an unbegun claim and releases the lease", async () => {
    const { db, service } = makeService();
    seedWorker(db);
    const fake = fakeNativeHandle("thread_worker_1");
    const handlers = createTurnAdmissionHandlers(
      makeDeps({ attachNativeTurn: () => Promise.resolve(fake.handle) })
    );

    const res = await post(
      handlers.claimAndArm,
      service,
      T3_CLAIM_AND_ARM_PATH,
      {
        commandId: "cmd_rel",
        dispatchMode: { type: "start_immediately" },
        messageId: "msg_rel",
        threadId: "thread_worker_1",
      }
    );
    expect(res.status).toBe(200);
    const { turnId } = (await res.json()) as { turnId: number };
    expect(openTurn(db, "agt_worker_1")?.id).toBe(turnId);

    const rel = await post(
      handlers.releaseClaim,
      service,
      T3_RELEASE_CLAIM_PATH,
      {
        commandId: "cmd_rel",
        reason: "dispatch threw",
        threadId: "thread_worker_1",
      }
    );
    expect(rel.status).toBe(200);
    expect((await rel.json()) as { released: boolean }).toMatchObject({
      released: true,
    });
    expect(fake.releasedReason()).toBe("dispatch threw");
    expect(openTurn(db, "agt_worker_1")).toBeNull();
    expect(activeTurnCredentialOf(db, turnId)).toBeUndefined();
  });

  test("adoption timeout rolls back unbegun claim when snapshot has no matching run", async () => {
    const { db, service } = makeService();
    seedWorker(db);
    const fake = fakeNativeHandle("thread_worker_1");
    const handlers = createTurnAdmissionHandlers(
      makeDeps({
        adoptionTimeoutMs: 30,
        attachNativeTurn: () => Promise.resolve(fake.handle),
        projectionOf: () =>
          Promise.resolve({
            messages: [],
            providerThreads: [],
            providerTurns: [],
            runs: [],
            turnItems: [],
          }),
      })
    );

    const res = await post(
      handlers.claimAndArm,
      service,
      T3_CLAIM_AND_ARM_PATH,
      {
        commandId: "cmd_timeout",
        dispatchMode: { type: "start_immediately" },
        messageId: "msg_lost",
        threadId: "thread_worker_1",
      }
    );
    expect(res.status).toBe(200);
    const { turnId } = (await res.json()) as { turnId: number };
    await Bun.sleep(90);

    expect(fake.releasedReason()).toBe("native launch adoption timeout");
    expect(openTurn(db, "agt_worker_1")).toBeNull();
    expect(activeTurnCredentialOf(db, turnId)).toBeUndefined();
  });

  test("adoption timeout feeds snapshot and keeps claim alive when snapshot contains the matching run", async () => {
    const { db, service } = makeService();
    seedWorker(db);
    const fake = fakeNativeHandle("thread_worker_1");
    const handlers = createTurnAdmissionHandlers(
      makeDeps({
        adoptionTimeoutMs: 30,
        attachNativeTurn: () => Promise.resolve(fake.handle),
        projectionOf: () =>
          Promise.resolve({
            messages: [],
            providerThreads: [],
            providerTurns: [],
            runs: [
              {
                activeAttemptId: "att_1",
                id: "run_late_1",
                ordinal: 1,
                startedAt: "2026-12-30T10:00:00.000Z",
                status: "running",
                threadId: "thread_worker_1",
                userMessageId: "msg_late",
              },
            ],
            turnItems: [],
          }),
      })
    );

    const res = await post(
      handlers.claimAndArm,
      service,
      T3_CLAIM_AND_ARM_PATH,
      {
        commandId: "cmd_late",
        dispatchMode: { type: "start_immediately" },
        messageId: "msg_late",
        threadId: "thread_worker_1",
      }
    );
    expect(res.status).toBe(200);
    const { turnId } = (await res.json()) as { turnId: number };
    await Bun.sleep(90);

    expect(fake.snapshotsFed()).toBe(1);
    expect(fake.releasedReason()).toBeUndefined();
    expect(openTurn(db, "agt_worker_1")?.id).toBe(turnId);
  });

  test("refuses disallowed native modelSelection under matter scope (scopeRefusalOf)", async () => {
    const { db, service } = makeService();
    const matterId = "matter_00000000cafe";
    const at = "2026-12-30T10:00:00.000Z";
    appendMatterEvent({
      at,
      by: "owner",
      goal: "Scoped native turn test",
      kind: "opened",
      matterId,
      origin: "ask",
      people: [],
      primary: { at, ref: "msg:whatsapp|scoped-1" },
      projects: ["made-up-scoped-project"],
    });
    seedWorker(db, {
      agentId: "agt_scoped",
      assignmentId: "asg_scoped",
      session: "thread_scoped",
    });
    db.query("update assignment set matter_id = ? where id = ?").run(
      matterId,
      "asg_scoped"
    );
    const prev = readSettings().agentService;
    setSettings({
      agentService: {
        ...prev,
        scopes: {
          "project:made-up-scoped-project": {
            allowed: ["claudeAgent"],
          },
        },
      },
    });
    try {
      const handlers = createTurnAdmissionHandlers(makeDeps());
      const res = await post(
        handlers.claimAndArm,
        service,
        T3_CLAIM_AND_ARM_PATH,
        {
          commandId: "cmd_scope_refuse",
          dispatchMode: { type: "start_immediately" },
          messageId: "msg_scope",
          modelSelection: {
            instanceId: "codex",
            model: "gpt-test",
            options: [],
          },
          threadId: "thread_scoped",
        }
      );
      expect(res.status).toBe(403);
      expect(openTurn(db, "agt_scoped")).toBeNull();
    } finally {
      setSettings({ agentService: prev ?? null });
    }
  });

  test("patch 0022 gates registration with requireHost, bypasses desktop-bootstrap, fails closed, and releases on dispatch failure", () => {
    const patch = readFileSync(
      join(
        import.meta.dir,
        "../../../../scripts/packaging/embedded-t3-patches/0022-host-turn-admission.patch"
      ),
      "utf8"
    );
    expect(patch).toContain("WS_METHODS.hostRegisterTurnAdmission");
    expect(patch).toContain("requireHost.pipe(");
    expect(patch).toContain('currentSession.subject !== "desktop-bootstrap"');
    expect(patch).toContain("hostTurnAdmission.admitMessageDispatch(command)");
    expect(patch).toContain("hostTurnAdmission.releaseClaim(");
    expect(patch).toContain("if (!response.ok)");
  });
});
