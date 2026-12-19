import { describe, expect, mock, onTestFinished, test } from "bun:test";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { assignmentOf } from "../../agent-service-reads/agent-service-read";
import { DAY } from "../../core/clock";
import { LIFE_ASKER, OWNER_ASKER } from "../../core/life-names";
import { setSettings } from "../../core/settings";
import type { Caller } from "../../host/connector/tool-call";
import { submitRequestAtConnector } from "../../host/http/tools/submit-request-for-owner";
import { readOpenRequestForOwner } from "../../host/owner-requests/inbox";
import {
  answerRequestForOwner,
  LATER,
} from "../../memory/owner-requests/answer-owner-request";
import { answerSubmittedRequest } from "../../memory/owner-requests/answer-submitted-request";
import { withdrawAnswer } from "../../memory/owner-requests/owner-request-after-answer";
import {
  SIGN_IN_IS_A_WORKERS,
  submitOwnerRequest,
} from "../../memory/owner-requests/submit-owner-request";
import {
  endAssignment,
  openAssignment,
  register,
} from "../assignments/assignment-writes";
import { standingAgentOf, standUp } from "../assignments/role-agents";
import { submitAgentRequest } from "../owner-requests/owner-request-asks";
import {
  ahead,
  matterView,
  setup,
  withMatters,
} from "../test-support/test-agent-service";
import { agentToolCallerOf } from "./agent-tool-caller";

// A declined sign-in, enforced in code across workers (the Vault plan, "Handoff"): his decline on a matter refuses
// every later sign-in card to that site on it, from a replacement worker, with another account or the site's reset
// page; another site stays askable; only his Undo of that answer reopens it. His sign-in goes only through its own
// form, never `answer_request_for_owner`, and a sign-in card takes none of his words.

let canSignIn = true;
mock.module("../../memory/asks/sign-in-ready", () => ({
  canSignInNow: () => canSignIn,
}));

type Card = Record<string, unknown>;

const signInCard = (url: string, account = "work", kit = "test_kit"): Card => ({
  ask: "Sign in for the invoice",
  context: "The November invoice is behind a made-up sign-in.",
  deadline: ahead(DAY),
  needs: [{ account, kind: "signin", url }],
  options: [
    { id: "sign-in", label: "Sign in", signsIn: true },
    { id: "skip", label: "Use receipt" },
  ],
  question: "Sign in to get the invoice?",
  recommended: "sign-in",
  subject: `obs_${kit}`,
  title: "November invoice",
});

const workerOn = (
  agentService: ReturnType<typeof setup>["agentService"],
  kit = "test_kit"
): AssignmentRow => {
  const agent = register(agentService, {
    brief: "Test brief",
    runtime: "fake",
  });
  const s = assignmentOf(
    agentService.db,
    openAssignment(agentService, agent, {
      matter: `mat_${kit}`,
      openedBy: "owner",
    })
  );
  if (!s) {
    throw new Error("no assignment");
  }
  return s;
};

const VIEWS = [
  matterView("mat_test_kit", ["obs_test_kit"]),
  matterView("mat_decline_kit", ["obs_decline_kit"]),
  matterView("mat_undo_kit", ["obs_undo_kit"]),
  matterView("mat_owner_kit", ["obs_owner_kit"]),
  matterView("mat_worker_kit", ["obs_worker_kit"]),
  matterView("mat_main_kit", ["obs_main_kit"]),
  matterView("mat_planner_kit", ["obs_planner_kit"]),
];

type AgentService = ReturnType<typeof setup>["agentService"];

/** A caller as the connector builds one: his token (no `agent`), or a paired agent by its name. */
const callerAt = (agent?: string): Caller => ({
  ...(agent === undefined ? {} : { agent }),
  can: {
    actsOnHisTurnOnly: false,
    isHisRead: agent === undefined,
    requiresSaid: false,
    word: agent === undefined ? "his" : "agent",
    writesQuietLine: false,
  },
  reader:
    agent === undefined ? { kind: "owner" } : { id: agent, kind: "agent" },
  report: (): void => undefined,
  server: { mode: "connector" },
});

/** A first worker's sign-in card on the matter, not yet answered. */
const askedSignIn = async (
  kit: string
): Promise<{
  agentService: AgentService;
  first: AssignmentRow;
  id: string;
}> => {
  const { agentService } = setup();
  const first = workerOn(agentService, kit);
  const { id } = await withMatters(VIEWS, () =>
    submitAgentRequest(
      agentService,
      first,
      signInCard("https://accounts.example.com/login", "work", kit)
    )
  );
  return { agentService, first, id };
};

/** His decline of the first worker's card, that worker ended, and a replacement's sign-in ask on the same matter. */
const declinedSignIn = async (
  kit: string
): Promise<{
  ask: (url: string, account?: string) => Promise<string>;
  id: string;
}> => {
  const { agentService, first, id } = await askedSignIn(kit);
  await answerSubmittedRequest(id, ["skip"]);
  await endAssignment(agentService, first, "done");
  const replacement = workerOn(agentService, kit);
  const ask = (url: string, account?: string): Promise<string> =>
    withMatters(VIEWS, () =>
      submitAgentRequest(
        agentService,
        replacement,
        signInCard(url, account, kit)
      )
    ).then(
      () => "asked",
      (error: unknown) => String(error)
    );
  return { ask, id };
};

describe("his answer to a sign-in card", () => {
  test("his sign-in goes only through its own form, and the card takes no words, Later's included", async () => {
    const { id } = await askedSignIn("test_kit");
    await expect(answerSubmittedRequest(id, ["sign-in"])).rejects.toThrow(
      "its sign-in goes through his card's own sign-in form only."
    );
    await expect(
      answerSubmittedRequest(id, [], "made-up words")
    ).rejects.toThrow("a sign-in card takes no words");
    // Later keeps a note as a deferral's words: refused on a sign-in card before it is written.
    const open = await withMatters(VIEWS, () => readOpenRequestForOwner(id));
    await expect(
      answerRequestForOwner(
        open,
        { note: "made-up words", options: [LATER] },
        "connector"
      )
    ).rejects.toThrow("a sign-in card takes no words");
    await expect(
      answerRequestForOwner(
        open,
        { note: "   ", options: [LATER] },
        "connector"
      )
    ).rejects.toThrow("a sign-in card takes no words");
  });
});

describe("a decline across workers", () => {
  test("his decline refuses the site on its matter for a replacement worker or a paired agent, any account or page", async () => {
    const { ask, id } = await declinedSignIn("decline_kit");
    expect(await ask("https://id.example.com/reset", "personal")).toContain(
      `he declined signing in to example.com for this task (${id})`
    );
    expect(await ask("https://example.com:8443/code")).toContain(
      "only his Undo of that answer reopens it"
    );
    // A paired agent's card over the connector, not the agent service, is refused alike.
    const paired = await withMatters(VIEWS, () =>
      submitOwnerRequest(
        "planner",
        signInCard("https://login.example.com/", "personal", "decline_kit")
      )
    ).then(
      () => "asked",
      (error: unknown) => String(error)
    );
    expect(paired).toContain("he declined signing in to example.com");
    // The main session's (his own, `owner`) card on that matter hears his decline too, before the worker-only rule.
    const his = await withMatters(VIEWS, () =>
      submitOwnerRequest(
        OWNER_ASKER,
        signInCard("https://login.example.com/", "personal", "decline_kit")
      )
    ).then(
      () => "asked",
      (error: unknown) => String(error)
    );
    expect(his).toContain("he declined signing in to example.com");
  });
});

describe("whose sign-in card", () => {
  /** What `submit_request_for_owner` answers `card` through `submit`: "asked", or the refusal's words. */
  const outcomeOf = (submit: () => Promise<unknown>): Promise<string> =>
    withMatters(VIEWS, submit).then(
      () => "asked",
      (error: unknown) => String(error)
    );

  test("a worker asks it on its own assignment, on a matter or off one, through the agent tool server", async () => {
    const { agentService } = setup();
    const onMatter = agentToolCallerOf(
      agentService,
      null,
      workerOn(agentService, "worker_kit"),
      undefined,
      callerAt()
    );
    expect(
      await outcomeOf(() =>
        onMatter.submitRequestForOwner(
          signInCard("https://accounts.example.com/login", "work", "worker_kit")
        )
      )
    ).toBe("asked");
    const agent = register(agentService, {
      brief: "Test brief",
      runtime: "fake",
    });
    const offMatter = assignmentOf(
      agentService.db,
      openAssignment(agentService, agent, { openedBy: "owner" })
    );
    if (!offMatter) {
      throw new Error("no assignment");
    }
    const { subject: _none, ...loose } = signInCard(
      "https://loose.example.net/login"
    );
    expect(
      await outcomeOf(() => submitAgentRequest(agentService, offMatter, loose))
    ).toBe("asked");
  });

  test("the main session, his token, a paired agent and Life itself are refused, on an open matter or none", async () => {
    const { agentService } = setup();
    setSettings({
      agentService: {
        defaultSelection: { instanceId: "fake", model: "default" },
      },
    });
    onTestFinished(() => setSettings({ agentService: null }));
    standUp(agentService, "main", "answer his words");
    const main = agentToolCallerOf(
      agentService,
      standingAgentOf(agentService.db, "main") ?? null,
      workerOn(agentService, "main_kit"),
      undefined,
      callerAt()
    );
    const onMatter = signInCard(
      "https://other.example.org/login",
      "work",
      "owner_kit"
    );
    const { subject: _none, ...loose } = onMatter;
    const refusals = [
      // The main session asks as `owner` through its agent tool server.
      await outcomeOf(() => main.submitRequestForOwner(onMatter)),
      await outcomeOf(() => main.submitRequestForOwner(loose)),
      // His token and a paired agent at the connector.
      await outcomeOf(() =>
        submitRequestAtConnector(callerAt(), onMatter, undefined)
      ),
      await outcomeOf(() =>
        submitRequestAtConnector(callerAt("planner"), loose, undefined)
      ),
      // Life's own cards (`LIFE_ASKER`).
      await outcomeOf(() => submitOwnerRequest(LIFE_ASKER, onMatter)),
    ];
    for (const refused of refusals) {
      expect(refused).toContain(SIGN_IN_IS_A_WORKERS);
    }
    // His phone's typed card carries no `needs` (`typedRequestOf`), so it never reaches this rule.
  });
});

describe("his Undo of a decline", () => {
  test("his Undo reopens his card itself, now the replacement's to keep: no decline stands", async () => {
    const { ask, id } = await declinedSignIn("undo_kit");
    await withdrawAnswer(id);
    const reopened = await ask("https://id.example.com/login", "personal");
    expect(reopened).not.toContain("declined");
  });
});

describe("a sign-in card's rules", () => {
  test("a sign-in card goes with exactly one `signsIn` option, takes no note, and is never asked while Life can't sign in", async () => {
    const { agentService } = setup();
    const s = workerOn(agentService);
    const refusal = (over: Card): Promise<string> =>
      withMatters(VIEWS, () =>
        submitAgentRequest(agentService, s, {
          ...signInCard("https://accounts.example.com/login"),
          ...over,
        })
      ).then(
        () => "asked",
        (error: unknown) => String(error)
      );
    expect(
      await refusal({
        options: [
          { id: "sign-in", label: "Sign in" },
          { id: "skip", label: "Skip" },
        ],
      })
    ).toContain("one `signin` need goes with exactly one `signsIn` option");
    expect(
      await refusal({
        options: [
          { id: "sign-in", label: "Sign in", signsIn: true },
          { id: "tell", label: "Tell me", takes: "note" },
        ],
      })
    ).toContain("a `signin` card takes no `note`");
    expect(
      await refusal({
        needs: [{ kind: "signin", url: "https://me:pw@accounts.example.com/" }],
      })
    ).toContain("a sign-in `url` carries no user or password");
    canSignIn = false;
    expect(await refusal({})).toContain(
      "Life can't sign in to websites on this Mac yet"
    );
    canSignIn = true;
  });
});
