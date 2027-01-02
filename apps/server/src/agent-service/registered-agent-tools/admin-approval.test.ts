import {
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  onTestFinished,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import * as fs from "node:fs";
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AuthInfo } from "@modelcontextprotocol/server";
import type { Context, Next } from "hono";
import { Hono } from "hono";
import { z } from "zod";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { assignmentOf } from "../../agent-service-reads/agent-service-read";
import { DAY, MIN } from "../../core/clock";
import {
  AGENT_SERVICE_STORE,
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
} from "../../core/paths";
import { WINDOWS } from "../../core/platform";
import * as macLink from "../../host/connector/mac-link";
import { adminRoutes } from "../../host/http/admin-routes";
import type { Admitted } from "../../host/http/auth";
import { readOpenRequestForOwner } from "../../host/open-requests/open-requests";
import { undoAnswer } from "../../host/owner-requests/answer-undo";
import { answerRequestForOwner } from "../../memory/needs-owner/answer-owner-request";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { fakeSudo } from "../../test-data/fake-sudo";
import type { SudoScript } from "../../test-data/fake-sudo";
import { openAssignment, register } from "../assignments/assignment-writes";
import { pollAnswers } from "../owner-requests/answer-poll";
import { submitAgentRequest } from "../owner-requests/owner-request-asks";
import { openAgentServiceStore, writing } from "../store/agent-service-writes";
import {
  ahead,
  matterView,
  setup,
  withMatters,
} from "../test-support/test-agent-service";

// An admin command end to end, sudo made up: a worker asks one exact command, only his phone over the Mac link approves
// it, a wrong password leaves the card open, the command runs once, the card says how it ended and its asker wakes once
// with that; anything that changed since the ask runs nothing. The password is in no file Life wrote.

const PASSWORD = "synthetic-admin-marker-91d2";
const FORBIDDEN = 403;
const CONFLICT = 409;
const OK = 200;
const COMMAND = ["/usr/bin/true", "--install"];

let hostProblem: string | false = false;
void mock.module("../../host/acts/admin-readiness", () => ({
  adminRunProblem: (): Promise<string | false> => Promise.resolve(hostProblem),
}));

const link = spyOn(macLink, "isOverMacLink");

/** Everything this process printed during a test, however it printed it. */
const printed: string[] = [];
const kept = (...args: unknown[]): boolean => {
  printed.push(args.map((a) => Bun.inspect(a)).join(" "));
  return true;
};
beforeEach(() => {
  printed.length = 0;
  const spies = [
    ...(["debug", "error", "info", "log", "warn"] as const).map((name) =>
      spyOn(console, name).mockImplementation((...args: unknown[]) => {
        kept(...args);
      })
    ),
    spyOn(process.stderr, "write").mockImplementation(kept),
    spyOn(process.stdout, "write").mockImplementation(kept),
  ];
  onTestFinished(() => {
    for (const spy of spies) {
      spy.mockRestore();
    }
  });
});

afterEach(() => {
  setSystemTime();
  hostProblem = false;
  rmSync(OWNER_REQUESTS, { force: true });
});

const VIEWS = [
  matterView("mat_admin_kit", ["obs_admin_kit"]),
  matterView("mat_admin_sam", ["obs_admin_sam"]),
];

/** An agent service whose store is where the run's last look reads it. */
const service = () => {
  const { agentService } = setup();
  for (const suffix of ["", "-wal", "-shm"]) {
    rmSync(`${AGENT_SERVICE_STORE}${suffix}`, { force: true });
  }
  agentService.db = openAgentServiceStore(AGENT_SERVICE_STORE);
  onTestFinished(() => {
    agentService.db.close();
  });
  return agentService;
};

/** A worker on a matter of his. */
const worker = (agentService = service(), kit: "kit" | "sam" = "kit") => {
  const agent = register(agentService, {
    brief: "Test brief",
    runtime: "fake",
  });
  const row: AssignmentRow | null = assignmentOf(
    agentService.db,
    openAssignment(agentService, agent, {
      matter: `mat_admin_${kit}`,
      openedBy: "owner",
    })
  );
  if (!row) {
    throw new Error("no assignment");
  }
  return { agentService, row };
};

/** The worker's card asking `command`. */
const ask = async (
  { agentService, row }: ReturnType<typeof worker>,
  command: readonly string[] = COMMAND
): Promise<string> => {
  const { id } = await withMatters(VIEWS, () =>
    submitAgentRequest(agentService, row, {
      ask: "Install the update",
      context: "A made-up update waits.",
      deadline: ahead(DAY),
      needs: [
        {
          affects: "Installs one update",
          command: [...command],
          kind: "admin",
        },
      ],
      options: [
        { id: "run", label: "Run once", runsAdmin: true },
        { id: "no", label: "No" },
      ],
      push: "none",
      question: "Install the update?",
      recommended: "run",
      subject: `obs_${row.matter_id?.slice("mat_".length)}`,
      title: "System update",
    })
  );
  return id;
};

/** `POST /admin/run` behind a made-up admission, sudo doing `script`. */
const phone = (script: Partial<SudoScript> = {}, isPhone = true) => {
  const sudo = fakeSudo({ password: PASSWORD, ...script });
  const app = new Hono<Admitted>()
    .use(async (c: Context<Admitted>, next: Next): Promise<void> => {
      const auth: AuthInfo = {
        clientId: "app",
        extra: { phone: isPhone },
        scopes: [],
        token: "made-up",
      };
      c.set("auth", auth);
      return await next();
    })
    .route("/", adminRoutes({ sudo: { sudo: sudo.path } }));
  const run = async (ref: string, password = PASSWORD, version?: string) => {
    const cardVersion =
      version ??
      (await withMatters(VIEWS, async () => {
        const card = await readOpenRequestForOwner(ref);
        return card.cardVersion;
      }));
    const response = await withMatters(VIEWS, () =>
      Promise.resolve(
        app.request("/admin/run", {
          body: JSON.stringify({ cardVersion, password, ref }),
          method: "POST",
        })
      )
    );
    return { body: await response.text(), status: response.status };
  };
  return { run, sudo };
};

/** The card as read now, once it holds how its command ended. */
const ended = async (id: string) => {
  for (let tries = 0; tries < 500; tries += 1) {
    const ran = readAll().get(id)?.ran;
    if (ran) {
      return ran;
    }
    await Bun.sleep(10);
  }
  throw new Error("the command never ended");
};

/** Every file under `dir`, read. */
const textsUnder = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    const stat = statSync(path, { throwIfNoEntry: false });
    if (stat?.isDirectory() === true) {
      return textsUnder(path);
    }
    return stat?.isFile() === true ? [readFileSync(path, "latin1")] : [];
  });

const expectNoPassword = () => {
  for (const dir of [OWNER_DATA_DIR, LIFE_STATE_DIR]) {
    expect(textsUnder(dir).filter((t) => t.includes(PASSWORD))).toEqual([]);
  }
  expect(printed.filter((t) => t.includes(PASSWORD))).toEqual([]);
};

const openedBy = (
  agentService: ReturnType<typeof service>,
  by: "agent_service" | "owner"
) =>
  writing(agentService.db, () => {
    agentService.db.run("update assignment set opened_by = ?", [by]);
  });

const Wake = z.looseObject({
  ran: z
    .looseObject({ exitCode: z.number().optional(), result: z.string() })
    .optional(),
});

const wakesOf = async (
  agentService: ReturnType<typeof service>
): Promise<z.infer<typeof Wake>[]> => {
  // A poll's window ends before now: a second on, what just settled is in it.
  setSystemTime(new Date(Date.now() + 1000));
  await withMatters(VIEWS, () => Promise.resolve(pollAnswers(agentService)));
  return agentService.db
    .query<{ payload: string }, []>(
      "select payload from event where name = 'requestForOwner.answered'"
    )
    .all()
    .map((e) => Wake.parse(JSON.parse(e.payload)));
};

describe.skipIf(WINDOWS)("his approval of an admin command", () => {
  test("only his phone over the Mac link; a wrong password changes nothing; the right one runs it once and wakes its asker once", async () => {
    const w = worker();
    const id = await ask(w);
    link.mockReturnValue(true);
    const app = phone({ output: "installed\n" });
    expect((await phone({}, false).run(id)).status).toBe(FORBIDDEN);
    link.mockReturnValue(false);
    expect((await app.run(id)).status).toBe(FORBIDDEN);
    link.mockReturnValue(true);
    expect(app.sudo.calls()).toHaveLength(0);

    const wrong = await app.run(id, "not-it");
    expect([wrong.status, JSON.parse(wrong.body)]).toEqual([
      OK,
      { outcome: "refused" },
    ]);
    expect(readAll().get(id)?.answer).toBeUndefined();
    expect(await wakesOf(w.agentService)).toEqual([]);

    const right = await app.run(id);
    expect(JSON.parse(right.body)).toEqual({ outcome: "accepted" });
    expect(await ended(id)).toMatchObject({
      exitCode: 0,
      lastLine: "installed",
      result: "done",
    });
    expect(readAll().get(id)?.answer?.options).toEqual(["run"]);
    expect(app.sudo.calls().map((c) => c.args.includes("-v"))).toEqual([
      true,
      true,
      false,
    ]);
    expect((await app.run(id, PASSWORD, "any")).status).toBe(CONFLICT);
    expect(await wakesOf(w.agentService)).toMatchObject([
      { ran: { exitCode: 0, result: "done" } },
    ]);
    expect(await wakesOf(w.agentService)).toHaveLength(1);
    await expect(withMatters(VIEWS, () => undoAnswer(id))).rejects.toThrow();
    expectNoPassword();
  });

  test("one at a time; a run past ten minutes reads no result yet, then its real end, waking once", async () => {
    const w = worker();
    const other = worker(w.agentService, "sam");
    const id = await ask(w);
    const second = await ask(other, ["/usr/bin/true"]);
    link.mockReturnValue(true);
    const release = join(mkdtempSync(join(tmpdir(), "life-admin-")), "release");
    const app = phone({ exitCode: 3, waitFor: release });
    // The response comes back while the command still runs.
    expect(JSON.parse((await app.run(id)).body)).toEqual({
      outcome: "accepted",
    });
    const meanwhile = await app.run(second);
    expect(meanwhile.status).toBe(CONFLICT);
    expect(meanwhile.body).toContain("another administrator command");
    expect(await wakesOf(w.agentService)).toEqual([]);

    setSystemTime(new Date(Date.now() + 11 * MIN));
    expect(agentQuestionsNow().find((d) => d.id === id)?.ran?.result).toBe(
      "unknown"
    );
    expect(await wakesOf(w.agentService)).toMatchObject([
      { ran: { result: "unknown" } },
    ]);
    writeFileSync(release, "");
    expect(await ended(id)).toMatchObject({ exitCode: 3, result: "failed" });
    expect(await wakesOf(w.agentService)).toHaveLength(1);
    // The lock is free again.
    expect(JSON.parse((await app.run(second)).body)).toEqual({
      outcome: "accepted",
    });
    expect((await ended(second)).result).toBe("failed");
    expectNoPassword();
  });

  test("two devices approving one card at once run it once", async () => {
    const w = worker();
    const id = await ask(w);
    link.mockReturnValue(true);
    const app = phone();
    const both = await Promise.all([app.run(id), app.run(id)]);
    expect(both.map((r) => r.status).toSorted((a, b) => a - b)).toEqual([
      OK,
      CONFLICT,
    ]);
    await ended(id);
    expect(app.sudo.calls().filter((c) => !c.args.includes("-v"))).toHaveLength(
      1
    );
  });

  test("a changed file, a closed task, a passed deadline, lowered power, a computer that can't, or an old card run nothing", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "life-admin-")));
    const file = join(dir, "setup.pkg");
    writeFileSync(file, "made up");
    chmodSync(file, 0o644);
    const w = worker();
    const id = await ask(w, [...COMMAND, file]);
    link.mockReturnValue(true);
    const app = phone();
    const refused = async (why: string, version?: string) => {
      const got = await app.run(id, PASSWORD, version);
      expect(got.status).toBe(CONFLICT);
      expect(got.body).toContain(why);
    };
    expect(readAll().get(id)?.needs?.[0]).toMatchObject({
      uses: [{ path: file }],
    });
    await refused("card changed", "older");
    writeFileSync(file, "changed");
    await refused("a file it uses changed");
    writeFileSync(file, "made up");
    hostProblem = "no phone is paired";
    await refused("no phone is paired");
    hostProblem = false;
    openedBy(w.agentService, "agent_service");
    await refused("may no longer act");
    openedBy(w.agentService, "owner");
    const closeAt = (at: string | null) =>
      writing(w.agentService.db, () => {
        w.agentService.db.run("update assignment set closed_at = ?", [at]);
      });
    closeAt(new Date().toISOString());
    await refused("may no longer act");
    closeAt(null);
    setSystemTime(new Date(Date.now() + 2 * DAY));
    await refused("deadline passed");
    expect(app.sudo.calls()).toHaveLength(0);
    expect(readAll().get(id)?.answer).toBeUndefined();
  });

  test("the program itself made changeable, or replaced, between ask and run runs nothing", async () => {
    const w = worker();
    const id = await ask(w);
    link.mockReturnValue(true);
    const app = phone();
    // The same module, seen through the one shape Life calls: every argument still reaches the real function.
    const files: {
      realpathSync: (...args: [path: string]) => string;
      statSync: (...args: [path: string]) => fs.Stats;
    } = fs;
    const { realpathSync: real, statSync: stat } = files;
    const refused = async (why: string) => {
      const got = await app.run(id);
      expect(got.status).toBe(CONFLICT);
      expect(got.body).toContain(why);
    };
    // A file only root can change can't be swapped by a test: what Life reads of the program is what changes here.
    const owned = spyOn(files, "statSync").mockImplementation((...args) => {
      const read = stat(...args);
      return args[0] === COMMAND[0]
        ? Object.assign(read, { uid: process.getuid?.() ?? 501 })
        : read;
    });
    await refused("other programs could change /usr/bin/true");
    owned.mockRestore();
    const linked = spyOn(files, "realpathSync").mockImplementation((...args) =>
      args[0] === COMMAND[0] ? "/usr/local/bin/true" : real(...args)
    );
    await refused("not the program's own real path");
    linked.mockRestore();
    expect(app.sudo.calls()).toHaveLength(0);
    expect(readAll().get(id)?.answer).toBeUndefined();
    expectNoPassword();
  });

  test("Life stopped between his answer and the outcome: no result yet, never done, nothing runs again", async () => {
    const w = worker();
    const id = await ask(w);
    link.mockReturnValue(true);
    let runs = 0;
    // The approved run that never comes back is the process that died: no `ran` line is ever written.
    await withMatters(VIEWS, async () => {
      const card = await readOpenRequestForOwner(id);
      await answerRequestForOwner(
        card,
        { cardVersion: card.cardVersion, options: ["run"] },
        "connector",
        {
          isAdminApproved: true,
          run: () => {
            runs += 1;
            return Promise.withResolvers<never>().promise;
          },
        }
      );
    });
    expect(readAll().get(id)?.ran).toBeUndefined();
    expect(await wakesOf(w.agentService)).toEqual([]);

    setSystemTime(new Date(Date.now() + 11 * MIN));
    expect(agentQuestionsNow().find((d) => d.id === id)?.ran?.result).toBe(
      "unknown"
    );
    expect(await wakesOf(w.agentService)).toMatchObject([
      { ran: { result: "unknown" } },
    ]);
    // His phone's retry, after the restart.
    const app = phone();
    expect((await app.run(id, PASSWORD, "any")).status).toBe(CONFLICT);
    expect(app.sudo.calls()).toHaveLength(0);
    expect(runs).toBe(1);
    expect(readFileSync(OWNER_REQUESTS, "utf-8")).not.toContain('"kind":"ran"');
    expectNoPassword();
  });

  test("a card takes no words, and his no refuses the same command for that task until his Undo", async () => {
    const w = worker();
    const id = await ask(w);
    const answer = (options: string[], note?: string) =>
      withMatters(VIEWS, async () => {
        const card = await readOpenRequestForOwner(id);
        return await answerRequestForOwner(
          card,
          {
            cardVersion: card.cardVersion,
            options,
            ...(note === undefined ? {} : { note }),
          },
          "connector"
        );
      });
    await expect(answer(["no"], PASSWORD)).rejects.toThrow("takes no words");
    await expect(answer(["later"], PASSWORD)).rejects.toThrow("takes no words");
    await expect(answer(["run"])).rejects.toThrow("newest Life app");
    await answer(["no"]);
    await expect(ask(w)).rejects.toThrow("Undo");
    await ask(w, ["/usr/bin/true", "--other"]);
    await withMatters(VIEWS, () => undoAnswer(id));
    expectNoPassword();
  });

  test("a task at reads power, or a computer that can't run it, asks nothing", async () => {
    const w = worker();
    hostProblem = "Life runs no administrator command on this computer";
    await expect(ask(w)).rejects.toThrow("on this computer");
    hostProblem = false;
    openedBy(w.agentService, "agent_service");
    w.row.opened_by = "agent_service";
    await expect(ask(w)).rejects.toThrow("read-only");
  });
});
