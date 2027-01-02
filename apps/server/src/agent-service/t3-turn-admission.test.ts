import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { openTurn, turnOf } from "../agent-service-reads/agent-service-read";
import { SCHEMA } from "../agent-service-reads/agent-service-schema";
import { readSettings, setSettings } from "../core/settings";
import {
  LOCAL_PORT,
  T3_CLAIM_AND_ARM_PATH,
  T3_RELEASE_CLAIM_PATH,
} from "../host/connector/connector-http";
import { appendMatterEvent } from "../memory/matters/matter-writer";
import { stopOpenRun } from "./assignments/assignment-writes";
import { activeTurnCredentialOf } from "./runtimes/session-tool-credentials";
import type { ActiveT3Turn, NativeT3TurnHandle } from "./runtimes/t3/t3-turn";
import { attachNativeT3Turn } from "./runtimes/t3/t3-turn";
import type { T3Projection } from "./runtimes/t3/t3-wire";
import type { AgentService } from "./store/agent-service-writes";
import { createTurnAdmissionHandlers } from "./t3-turn-admission";
import type { TurnAdmissionDeps } from "./t3-turn-admission";
import { fakeRuntime } from "./test-support/fake-runtime";
import {
  fakeT3Runtime as fakeT3,
  t3TestAgent as testAgent,
} from "./test-support/t3-runtime-harness";

const SECRET = "test-admission-secret-1234";
const TurnIdBody = z.object({ turnId: z.number() });
const turnIdOf = async (res: Response) =>
  TurnIdBody.parse(await res.json()).turnId;

const dirs: string[] = [];
const dbs: Database[] = [];

afterEach(() => {
  while (dbs.length > 0) {
    dbs.pop()?.close();
  }
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir !== undefined) rmSync(dir, { force: true, recursive: true });
  }
});

function makeService(): { db: Database; service: AgentService } {
  const dir = mkdtempSync(join(tmpdir(), "life-t3-admit-"));
  dirs.push(dir);
  const db = new Database(join(dir, "agent-service.sqlite"));
  dbs.push(db);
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
    adoptionTimeoutMs: overrides.adoptionTimeoutMs ?? 60_000,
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
    const j1 = await turnIdOf(r1);
    const j2 = await turnIdOf(r2);
    const j3 = await turnIdOf(r3);
    expect(j1).toBe(j2);
    expect(j1).toBe(j3);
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
      dropSteered: (id) => {
        dropped.push(id);
      },
      isWaiting: () => false,
      noteSteered: (id) => {
        steered.push(id);
      },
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
    expect(await steerRes.json()).toMatchObject({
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
    expect(await queueRes.json()).toMatchObject({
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
    const body = z
      .object({ mode: z.string(), turnId: z.number() })
      .parse(await res.json());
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

  test("refuses owner-opened read-only roles and reminders in native admission", async () => {
    const { db, service } = makeService();
    const cases: {
      agentId: string;
      assignmentId: string;
      reminderId?: string;
      role: string | null;
      session: string;
    }[] = [
      {
        agentId: "agt_peers_ro",
        assignmentId: "asg_peers_ro",
        role: "peers",
        session: "thread_peers_ro",
      },
      {
        agentId: "agt_host_ro",
        assignmentId: "asg_host_ro",
        role: "host_update",
        session: "thread_host_ro",
      },
      {
        agentId: "agt_plugin_ro",
        assignmentId: "asg_plugin_ro",
        role: "plugin_chat",
        session: "thread_plugin_ro",
      },
      {
        agentId: "agt_rem_ro",
        assignmentId: "asg_rem_ro",
        reminderId: "rem_native_ro",
        role: null,
        session: "thread_rem_ro",
      },
    ];
    for (const c of cases) {
      seedWorker(db, {
        agentId: c.agentId,
        assignmentId: c.assignmentId,
        openedBy: "owner",
        role: c.role,
        session: c.session,
      });
      if (c.reminderId !== undefined) {
        db.query("update assignment set reminder_id = ? where id = ?").run(
          c.reminderId,
          c.assignmentId
        );
      }
    }
    const handlers = createTurnAdmissionHandlers(makeDeps());
    for (const c of cases) {
      const res = await post(
        handlers.claimAndArm,
        service,
        T3_CLAIM_AND_ARM_PATH,
        {
          commandId: `cmd_${c.agentId}`,
          dispatchMode: { type: "start_immediately" },
          messageId: `msg_${c.agentId}`,
          threadId: c.session,
        }
      );
      // peers/host_update/plugin_chat are filtered out by resolveWorkerByThread (404); reminder hits the power guard (403).
      expect(res.status).toBe(c.reminderId !== undefined ? 403 : 404);
      expect(openTurn(db, c.agentId)).toBeNull();
    }
  });

  test("attachNativeT3Turn arms doors with empty armedRuns before returning, syncs armedRuns on run adoption, and disarms on run.ended", async () => {
    const f = fakeT3();
    const armCalls: { armedRuns?: string[]; updateRunsOnly?: boolean }[] = [];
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
            exited: new Promise(() => {
              // Stays alive for test duration.
            }),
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
    const turnId = await turnIdOf(res);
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
    expect(await rel.json()).toMatchObject({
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
    const turnId = await turnIdOf(res);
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
    const turnId = await turnIdOf(res);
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
    expect(patch).toContain(".admitMessageDispatch({");
    expect(patch).toContain("hostTurnAdmission.releaseClaim(");
    expect(patch).toContain("if (!response.ok)");
    expect(patch).toContain(
      'Effect.fail("Host turn admission is not registered.")'
    );
    expect(patch).not.toContain("return Effect.succeed(false);");
    expect(patch).toContain(
      "threadManagement.getThreadShell(command.threadId)"
    );
    expect(patch).toContain("deliveryIntent: command.deliveryIntent");
    // Approved effectiveModelSelection must be pinned onto the dispatched command when omitted.
    expect(patch).toContain(
      "{ ...command, modelSelection: effectiveModelSelection }"
    );
    expect(patch).toContain(
      "ThreadManagementService.withCreationProvenance(dispatchedCommand,"
    );
  });

  test("mismatched payload on same commandId returns 409, and retry after release-claim or timeout re-claims instead of reusing stale approval", async () => {
    const { db, service } = makeService();
    seedWorker(db);
    let attachCalls = 0;
    const handles: ReturnType<typeof fakeNativeHandle>[] = [];
    const handlers = createTurnAdmissionHandlers(
      makeDeps({
        adoptionTimeoutMs: 30,
        attachNativeTurn: () => {
          attachCalls += 1;
          const h = fakeNativeHandle("thread_worker_1");
          handles.push(h);
          return Promise.resolve(h.handle);
        },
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
    const body = {
      commandId: "cmd_reuse",
      dispatchMode: { type: "start_immediately" },
      messageId: "msg_reuse_1",
      threadId: "thread_worker_1",
    };

    const first = await post(
      handlers.claimAndArm,
      service,
      T3_CLAIM_AND_ARM_PATH,
      body
    );
    expect(first.status).toBe(200);
    const firstTurnId = await turnIdOf(first);

    // Different payload on same commandId must be refused with 409.
    const mismatch = await post(
      handlers.claimAndArm,
      service,
      T3_CLAIM_AND_ARM_PATH,
      { ...body, messageId: "msg_reuse_other" }
    );
    expect(mismatch.status).toBe(409);

    // Release the first claim, then retry the exact same commandId: must re-claim a new turn.
    const released = await post(
      handlers.releaseClaim,
      service,
      T3_RELEASE_CLAIM_PATH,
      {
        commandId: "cmd_reuse",
        reason: "dispatch rejected",
        threadId: "thread_worker_1",
      }
    );
    expect(released.status).toBe(200);

    const retryAfterRelease = await post(
      handlers.claimAndArm,
      service,
      T3_CLAIM_AND_ARM_PATH,
      body
    );
    expect(retryAfterRelease.status).toBe(200);
    const secondTurnId = await turnIdOf(retryAfterRelease);
    expect(secondTurnId).toBeGreaterThan(0);
    expect(handles[0]?.releasedReason()).toBe("dispatch rejected");
    expect(attachCalls).toBe(2);

    // Wait for adoption timeout to roll back the second claim, then retry again: must re-claim.
    await Bun.sleep(90);
    expect(handles[1]?.releasedReason()).toBe("native launch adoption timeout");
    const retryAfterTimeout = await post(
      handlers.claimAndArm,
      service,
      T3_CLAIM_AND_ARM_PATH,
      body
    );
    expect(retryAfterTimeout.status).toBe(200);
    const thirdTurnId = await turnIdOf(retryAfterTimeout);
    expect(thirdTurnId).toBeGreaterThan(0);
    expect(attachCalls).toBe(3);

    // Cleanly settle the third claim before temp dir teardown.
    handles[2]?.adopt();
    handles[2]?.begun.resolve();
    handles[2]?.ended.resolve({ ok: true });
    await Bun.sleep(10);
    expect(firstTurnId).toBeGreaterThan(0);
  });

  test("omitted modelSelection on a scoped Matter fails closed with 403", async () => {
    const { db, service } = makeService();
    const matterId = "matter_00000000beef";
    const at = "2026-12-30T10:00:00.000Z";
    appendMatterEvent({
      at,
      by: "owner",
      goal: "Scoped omitted modelSelection test",
      kind: "opened",
      matterId,
      origin: "ask",
      people: [],
      primary: { at, ref: "msg:whatsapp|scoped-omitted-1" },
      projects: ["made-up-scoped-omitted"],
    });
    seedWorker(db, {
      agentId: "agt_scoped_omitted",
      assignmentId: "asg_scoped_omitted",
      session: "thread_scoped_omitted",
    });
    db.query("update assignment set matter_id = ? where id = ?").run(
      matterId,
      "asg_scoped_omitted"
    );
    const prev = readSettings().agentService;
    setSettings({
      agentService: {
        ...prev,
        scopes: {
          "project:made-up-scoped-omitted": {
            allowed: ["codex"],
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
          commandId: "cmd_scope_omitted",
          dispatchMode: { type: "start_immediately" },
          messageId: "msg_scope_omitted",
          threadId: "thread_scoped_omitted",
        }
      );
      expect(res.status).toBe(403);
      expect(openTurn(db, "agt_scoped_omitted")).toBeNull();
    } finally {
      setSettings({ agentService: prev ?? null });
    }
  });

  test("adopting a native turn binds turn.session so stopOpenRun stops the T3 thread", async () => {
    const stoppedSessions: string[] = [];
    const rt = fakeRuntime();
    const origStop = rt.runtime.stop.bind(rt.runtime);
    rt.runtime.stop = async (ref) => {
      stoppedSessions.push(ref);
      await origStop(ref);
    };
    const { db } = makeService();
    const service: AgentService = { db, runtimes: { codex: rt.runtime } };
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
        commandId: "cmd_stop_native",
        dispatchMode: { type: "start_immediately" },
        messageId: "msg_stop_native",
        threadId: "thread_worker_1",
      }
    );
    expect(res.status).toBe(200);
    const turnId = await turnIdOf(res);
    expect(turnOf(db, turnId)?.session).toBe("thread_worker_1");

    await stopOpenRun(service, "agt_worker_1");
    expect(stoppedSessions).toEqual(["thread_worker_1"]);
  });

  test("accepts production busy-thread payloads: queue_after_active and start_immediately with deliveryIntent", async () => {
    const { db, service } = makeService();
    seedWorker(db);
    db.query(
      `insert into turn (agent_id, assignment_id, cause, started_at)
       values ('agt_worker_1', 'asg_1', 'answer', '2026-12-30T10:00:00.000Z')`
    ).run();

    const steered: string[] = [];
    const active: ActiveT3Turn = {
      agentId: "agt_worker_1",
      cut: () => undefined,
      dropSteered: () => undefined,
      isWaiting: () => false,
      noteSteered: (id) => {
        steered.push(id);
      },
      runId: () => "run_busy_1",
      starting: () => () => undefined,
      stopping: () => undefined,
    };
    const handlers = createTurnAdmissionHandlers(
      makeDeps({ activeTurn: () => active })
    );

    const queuedAfter = await post(
      handlers.claimAndArm,
      service,
      T3_CLAIM_AND_ARM_PATH,
      {
        commandId: "cmd_qaa",
        dispatchMode: { type: "queue_after_active" },
        messageId: "msg_qaa",
        threadId: "thread_worker_1",
      }
    );
    expect(queuedAfter.status).toBe(200);
    expect(await queuedAfter.json()).toMatchObject({ mode: "queued" });

    const autoIntent = await post(
      handlers.claimAndArm,
      service,
      T3_CLAIM_AND_ARM_PATH,
      {
        commandId: "cmd_auto",
        deliveryIntent: "auto",
        dispatchMode: { type: "start_immediately" },
        messageId: "msg_auto",
        threadId: "thread_worker_1",
      }
    );
    expect(autoIntent.status).toBe(200);
    expect(await autoIntent.json()).toMatchObject({ mode: "queued" });

    const steerIntent = await post(
      handlers.claimAndArm,
      service,
      T3_CLAIM_AND_ARM_PATH,
      {
        commandId: "cmd_steer_intent",
        deliveryIntent: "steer",
        dispatchMode: { type: "start_immediately" },
        messageId: "msg_steer_intent",
        threadId: "thread_worker_1",
      }
    );
    expect(steerIntent.status).toBe(200);
    expect(await steerIntent.json()).toMatchObject({ mode: "steered" });
    expect(steered).toEqual(["msg_qaa", "msg_auto", "msg_steer_intent"]);
  });

  test("repeated successful steers leave zero retained entries in claims after turn completion", async () => {
    const { db, service } = makeService();
    seedWorker(db);
    const fake = fakeNativeHandle("thread_worker_1");
    let currentActive: ActiveT3Turn | undefined;
    const handlers = createTurnAdmissionHandlers(
      makeDeps({
        activeTurn: () => currentActive,
        attachNativeTurn: () => {
          currentActive = {
            agentId: "agt_worker_1",
            cut: () => undefined,
            dropSteered: () => undefined,
            isWaiting: () => false,
            noteSteered: () => undefined,
            runId: () => "run_live_1",
            starting: () => () => undefined,
            stopping: () => undefined,
          };
          return Promise.resolve(fake.handle);
        },
      })
    );

    const idle = await post(
      handlers.claimAndArm,
      service,
      T3_CLAIM_AND_ARM_PATH,
      {
        commandId: "cmd_idle_steered",
        dispatchMode: { type: "start_immediately" },
        messageId: "msg_idle_steered",
        threadId: "thread_worker_1",
      }
    );
    expect(idle.status).toBe(200);

    for (const i of [1, 2, 3]) {
      const steer = await post(
        handlers.claimAndArm,
        service,
        T3_CLAIM_AND_ARM_PATH,
        {
          commandId: `cmd_steer_${i}`,
          deliveryIntent: "steer",
          dispatchMode: { type: "start_immediately" },
          messageId: `msg_steer_${i}`,
          threadId: "thread_worker_1",
        }
      );
      expect(steer.status).toBe(200);
    }
    expect(handlers.claimCount()).toBe(4);

    currentActive = undefined;
    fake.adopt();
    fake.begun.resolve();
    fake.ended.resolve({ ok: true });
    await Bun.sleep(25);

    expect(handlers.claimCount()).toBe(0);
  });

  test("follower stays alive when active run finishes between busy admission and follow-up dispatch, adopts follow-up, and settles cleanly", async () => {
    const { db, service } = makeService();
    const threadId = "thread_worker_race";
    seedWorker(db, { session: threadId });
    db.query(
      `insert into turn (agent_id, assignment_id, cause, started_at)
       values ('agt_worker_1', 'asg_1', 'answer', '2026-12-30T10:00:00.000Z')`
    ).run();

    const f = fakeT3();
    const active = new Map<string, ActiveT3Turn>();
    const armCalls: { armedRuns?: string[]; updateRunsOnly?: boolean }[] = [];
    const disarmCalls: string[] = [];
    f.client.armMcpDoors = (input) => {
      armCalls.push({
        armedRuns: input.armedRuns,
        updateRunsOnly: input.updateRunsOnly,
      });
      return Promise.resolve();
    };
    f.client.disarmMcpDoors = (id) => {
      disarmCalls.push(id);
      return Promise.resolve({
        hadStrayWhileDisarmed: false,
        inFlightAtDisarm: 0,
      });
    };

    const handle = await attachNativeT3Turn(
      {
        active,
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
            exited: new Promise(() => {
              // Stays alive for test duration.
            }),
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
            key: "trn_race_key",
            url: "http://127.0.0.1:46202/mcp/agt_worker_1",
          },
          id: "agt_worker_1",
          isMainSession: false,
          power: "full",
        }),
        messageId: "msg_initial",
        modelSelection: {
          instanceId: "codex",
          model: "gpt-test",
          options: [],
        },
        onUpdate: () => undefined,
        threadId,
      }
    );

    f.run(threadId, "msg_initial", "running", 1);
    expect(handle.hasAdopted()).toBe(true);
    expect(active.has(threadId)).toBe(true);

    const handlers = createTurnAdmissionHandlers(
      makeDeps({
        activeTurn: (id) => active.get(id),
        adoptionTimeoutMs: 2_000,
      })
    );

    const followRes = await post(
      handlers.claimAndArm,
      service,
      T3_CLAIM_AND_ARM_PATH,
      {
        commandId: "cmd_race_follow",
        deliveryIntent: "steer",
        dispatchMode: { targetRunId: "run_1", type: "steer_active" },
        messageId: "msg_followup",
        threadId,
      }
    );
    expect(followRes.status).toBe(200);

    // Active run completes BEFORE T3 dispatches the follow-up run.
    let settled = false;
    void handle.ended.then(() => {
      settled = true;
    });
    f.run(threadId, "msg_initial", "completed", 1);
    await Bun.sleep(20);
    expect(settled).toBe(false);
    expect(active.has(threadId)).toBe(true);
    expect(disarmCalls).toEqual([]);

    // Follow-up run now appears and is adopted into the same turn with MCP doors synced.
    f.run(threadId, "msg_followup", "running", 2);
    await Bun.sleep(10);
    expect(settled).toBe(false);
    expect(armCalls.at(-1)).toMatchObject({
      updateRunsOnly: true,
    });
    expect(armCalls.at(-1)?.armedRuns).toContain("run_2");

    // Completing the follow-up settles and disarms cleanly.
    f.run(threadId, "msg_followup", "completed", 2);
    const end = await handle.ended;
    expect(end.ok).toBe(true);
    await Bun.sleep(10);
    expect(active.has(threadId)).toBe(false);
    expect(disarmCalls).toEqual([threadId]);
  });

  test("pending busy admission settles immediately on release-claim and after bounded timeout", async () => {
    const runCase = async (mode: "release" | "timeout") => {
      const { db, service } = makeService();
      const threadId = `thread_worker_${mode}`;
      seedWorker(db, { session: threadId });
      db.query(
        `insert into turn (agent_id, assignment_id, cause, started_at)
         values ('agt_worker_1', 'asg_1', 'answer', '2026-12-30T10:00:00.000Z')`
      ).run();

      const f = fakeT3();
      const active = new Map<string, ActiveT3Turn>();
      const disarmCalls: string[] = [];
      f.client.disarmMcpDoors = (id) => {
        disarmCalls.push(id);
        return Promise.resolve({
          hadStrayWhileDisarmed: false,
          inFlightAtDisarm: 0,
        });
      };

      const handle = await attachNativeT3Turn(
        {
          active,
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
              exited: new Promise(() => {
                // Stays alive for test duration.
              }),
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
              key: `trn_${mode}_key`,
              url: "http://127.0.0.1:46202/mcp/agt_worker_1",
            },
            id: "agt_worker_1",
            isMainSession: false,
            power: "full",
          }),
          messageId: `msg_init_${mode}`,
          modelSelection: {
            instanceId: "codex",
            model: "gpt-test",
            options: [],
          },
          onUpdate: () => undefined,
          threadId,
        }
      );

      f.run(threadId, `msg_init_${mode}`, "running", 1);
      const handlers = createTurnAdmissionHandlers(
        makeDeps({
          activeTurn: (id) => active.get(id),
          adoptionTimeoutMs: mode === "release" ? 2_000 : 40,
        })
      );

      const followRes = await post(
        handlers.claimAndArm,
        service,
        T3_CLAIM_AND_ARM_PATH,
        {
          commandId: `cmd_${mode}`,
          deliveryIntent: "steer",
          dispatchMode: { targetRunId: "run_1", type: "steer_active" },
          messageId: `msg_follow_${mode}`,
          threadId,
        }
      );
      expect(followRes.status).toBe(200);

      let settled = false;
      void handle.ended.then(() => {
        settled = true;
      });
      f.run(threadId, `msg_init_${mode}`, "completed", 1);
      await Bun.sleep(10);
      expect(settled).toBe(false);
      expect(disarmCalls).toEqual([]);

      const relResult =
        mode === "release"
          ? await post(handlers.releaseClaim, service, T3_RELEASE_CLAIM_PATH, {
              commandId: `cmd_${mode}`,
              reason: "dispatch rejected",
              threadId,
            })
          : undefined;
      expect(relResult === undefined || relResult.status === 200).toBe(true);

      const end = await handle.ended;
      expect(end.ok).toBe(true);
      await Bun.sleep(10);
      expect(active.has(threadId)).toBe(false);
      expect(disarmCalls).toEqual([threadId]);
    };

    await runCase("release");
    await runCase("timeout");
  });

  test("reconnect snapshot showing already-completed follow-up run adopts it once with usage and settles cleanly", async () => {
    const { db, service } = makeService();
    const threadId = "t3-thread-terminal-snap";
    seedWorker(db, { session: threadId });
    db.query(
      `insert into turn (agent_id, assignment_id, cause, started_at)
       values ('agt_worker_1', 'asg_1', 'answer', '2026-12-30T10:00:00.000Z')`
    ).run();

    const f = fakeT3();
    const active = new Map<string, ActiveT3Turn>();
    const disarmCalls: string[] = [];
    f.client.disarmMcpDoors = (id) => {
      disarmCalls.push(id);
      return Promise.resolve({
        hadStrayWhileDisarmed: false,
        inFlightAtDisarm: 0,
      });
    };

    const handle = await attachNativeT3Turn(
      {
        active,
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
            exited: new Promise(() => {
              // Stays alive for test duration.
            }),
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
            key: "trn_terminal_snap_key",
            url: "http://127.0.0.1:46202/mcp/agt_worker_1",
          },
          id: "agt_worker_1",
          isMainSession: false,
          power: "full",
        }),
        messageId: "msg_init_snap",
        modelSelection: {
          instanceId: "codex",
          model: "gpt-test",
          options: [],
        },
        onUpdate: () => undefined,
        threadId,
      }
    );

    f.run(threadId, "msg_init_snap", "running", 1);
    const handlers = createTurnAdmissionHandlers(
      makeDeps({
        activeTurn: (id) => active.get(id),
        adoptionTimeoutMs: 5_000,
      })
    );

    const followRes = await post(
      handlers.claimAndArm,
      service,
      T3_CLAIM_AND_ARM_PATH,
      {
        commandId: "cmd_follow_terminal_snap",
        deliveryIntent: "steer",
        dispatchMode: { targetRunId: "run_1", type: "steer_active" },
        messageId: "msg_follow_terminal_snap",
        threadId,
      }
    );
    expect(followRes.status).toBe(200);

    // Original run finishes before the follow-up appears.
    let settled = false;
    void handle.ended.then(() => {
      settled = true;
    });
    f.run(threadId, "msg_init_snap", "completed", 1);
    await Bun.sleep(10);
    expect(settled).toBe(false);
    expect(disarmCalls).toEqual([]);

    // Reconnect snapshot delivers run_2 already completed with its providerTurn usage.
    handle.feedSnapshot({
      messages: [],
      providerThreads: [],
      providerTurns: [
        {
          id: "pt_2",
          providerThreadId: "pth_1",
          runAttemptId: "att_2",
          status: "completed",
          turnTokenUsage: {
            inputTokens: 120,
            outputTokens: 45,
          },
        },
      ],
      runs: [
        {
          activeAttemptId: "att_1",
          id: "run_1",
          ordinal: 1,
          startedAt: "2026-12-30T10:00:00.000Z",
          status: "completed",
          threadId,
          userMessageId: "msg_init_snap",
        },
        {
          activeAttemptId: "att_2",
          id: "run_2",
          ordinal: 2,
          startedAt: "2026-12-30T10:00:05.000Z",
          status: "completed",
          threadId,
          userMessageId: "msg_follow_terminal_snap",
        },
      ],
      subagents: [],
      turnItems: [],
    });

    const end = await handle.ended;
    expect(end.ok).toBe(true);
    expect(end.usage?.tokensIn).toBe(120);
    expect(end.usage?.tokensOut).toBe(45);
    await Bun.sleep(10);
    expect(active.has(threadId)).toBe(false);
    expect(disarmCalls).toEqual([threadId]);
  });
});
