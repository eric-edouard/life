import { Database } from "bun:sqlite";
import { afterEach, describe, expect, mock, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import type {
  AssignmentRow,
  TurnRow,
} from "../../agent-service-reads/agent-service-read";
import { assignmentOf } from "../../agent-service-reads/agent-service-read";
import { DAY } from "../../core/clock";
import { AGENT_SERVICE_STORE, SIGN_IN_FILES } from "../../core/paths";
import { SECRETS } from "../../core/secret";
import { readOpenRequestForOwner } from "../../host/open-requests/open-requests";
import { undoAnswer } from "../../host/owner-requests/answer-undo";
import {
  keptProfiles,
  listRetainedSessions,
  checkKeptSite,
  readKeptSite,
  revokeRetainedSession,
} from "../../host/site-sign-in/kept-sign-ins";
import type { SiteRead } from "../../host/site-sign-in/sign-in-by-his-word";
import {
  closeSignInSession,
  readSignedInSite,
  signInByHisWord,
} from "../../host/site-sign-in/sign-in-by-his-word";
import { recordCorrection } from "../../memory/corrections/record-corrections";
import { answerRequestForOwner } from "../../memory/needs-owner/answer-owner-request";
import { openAssignment, register } from "../assignments/assignment-writes";
import { submitAgentRequest } from "../owner-requests/owner-request-asks";
import type { AgentService } from "../store/agent-service-writes";
import {
  ahead,
  matterView,
  setup,
  withMatters,
} from "../test-support/test-agent-service";
import { outsideWorkToolsOf } from "./outside-work-tools";
import {
  actOnSignedInSiteInTurn,
  readSignedInSiteInTurn,
} from "./signed-in-site-read";

// A worker's use of the site he signed into (the Vault plan, PR C), the browser made up (real Chrome is `bun run
// e2e:sign-in`'s): only inside a turn on the card's own assignment, open and at full power, on a card of that assignment
// answered with its sign-in; the gateway checks the card again, keeps to the card's exact https origin, takes one use at
// a time, and closes the browser on his Undo or a page found elsewhere.

const PASSWORD = "synthetic-site-marker-5c1e";
const SITE = "https://portal.example.com";
const STORED = "https://files.storage.example/march.pdf?signature=made-up";
const closed: string[] = [];
const opened: string[] = [];
const acted: unknown[] = [];
let isOffSite = false;
let gate: Promise<void> | undefined;

void mock.module("../../memory/asks/sign-in-ready", () => ({
  canSignInNow: (): boolean => true,
}));
void mock.module("../../host/site-sign-in/site-sign-in", () => ({
  signInOnSite: ({
    onClosed,
    url,
  }: {
    onClosed: () => void;
    url: string;
  }): Promise<unknown> => {
    let isClosed = false;
    return Promise.resolve({
      outcome: "signedIn",
      session: {
        close: (): Promise<void> => {
          isClosed = true;
          closed.push(url);
          onClosed();
          return Promise.resolve();
        },
        enterCode: (): Promise<unknown> =>
          Promise.resolve({ outcome: "unknown", why: "none" }),
        origin: new URL(url).origin,
        page: {
          isClosed: (): boolean => isClosed,
          origin: new URL(url).origin,
          send: (): Promise<unknown> => Promise.resolve({}),
          session: "made-up",
        },
      },
      why: "made up",
    });
  },
}));

/** The folders of the browsers opened on a kept sign-in, and how many of them closed. */
const keptOpened: (string | undefined)[] = [];
let keptClosed = 0;
void mock.module("../../host/site-sign-in/site-browser", () => ({
  closeSiteBrowsers: (): Promise<void> => Promise.resolve(),
  launchSiteBrowser: (
    _origin: string,
    { profileDir }: { profileDir?: string }
  ): Promise<unknown> => {
    keptOpened.push(profileDir);
    let isClosed = false;
    return Promise.resolve({
      answerNextPageBlank: (): Promise<void> => Promise.resolve(),
      close: (): Promise<void> => {
        keptClosed += isClosed ? 0 : 1;
        isClosed = true;
        return Promise.resolve();
      },
      isClosed: (): boolean => isClosed,
      send: (): Promise<unknown> => Promise.resolve({}),
      session: "made-up-kept",
    });
  },
}));

/** The addresses Life fetched a file from, outside the site. */
const fetchedElsewhere: string[] = [];
const realElsewhere = {
  ...(await import("../../host/site-sign-in/file-elsewhere")),
};
void mock.module("../../host/site-sign-in/file-elsewhere", () => ({
  ...realElsewhere,
  fetchElsewhere: (href: string): Promise<unknown> => {
    fetchedElsewhere.push(href);
    return Promise.resolve({
      bytes: new TextEncoder().encode("%PDF elsewhere"),
      type: "application/pdf",
    });
  },
}));

class MadeUpOffSite extends Error {}
void mock.module("../../host/site-sign-in/signed-in-page", () => ({
  actOnSite: (_p: unknown, act: unknown): Promise<unknown> => {
    acted.push(act);
    return isOffSite
      ? Promise.reject(new MadeUpOffSite("left"))
      : Promise.resolve({
          elements: [{ label: "Confirm", ref: "e1", tag: "button" }],
          links: [],
          text: "Confirmed",
          title: "Checkout",
          truncated: false,
          url: `${SITE}/checkout`,
        });
  },
  fetchOnSite: (): Promise<unknown> =>
    Promise.resolve({
      bytes: new TextEncoder().encode("%PDF made up"),
      type: "application/pdf; charset=binary",
    }),
  isOnOrigin: (url: string, origin: string): boolean =>
    URL.canParse(url) &&
    new URL(url).protocol === "https:" &&
    new URL(url).origin === origin,
  OffSite: MadeUpOffSite,
  openOnSite: async (
    _p: unknown,
    url: string,
    includeElements = false
  ): Promise<unknown> => {
    opened.push(url);
    await gate;
    if (url.endsWith("/broken")) {
      throw new Error("the page did not open (made up)");
    }
    return {
      ...(includeElements
        ? { elements: [{ label: "Pay", ref: "e1", tag: "button" }] }
        : {}),
      ...(url.endsWith("/stored")
        ? { elsewhere: [{ href: STORED, text: "March" }] }
        : {}),
      links: [],
      text: "Invoice",
      title: "Bills",
      truncated: false,
      url,
    };
  },
  readShown: (_p: unknown, includeElements = false): Promise<unknown> =>
    isOffSite
      ? Promise.reject(new MadeUpOffSite("left"))
      : Promise.resolve({
          ...(includeElements
            ? { elements: [{ label: "Book", ref: "e1", tag: "button" }] }
            : {}),
          links: [],
          text: "Signed in",
          title: "Home",
          truncated: false,
          url: `${SITE}/home`,
        }),
}));

const VIEWS = [
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "stored",
  "keeps",
  "again",
  "declines",
  "withdrawn",
  "stranger",
  "codes",
].map((k: string): unknown => matterView(`mat_site_${k}`, [`obs_site_${k}`]));

interface Asked {
  agentService: AgentService;
  id: string;
  worker: AssignmentRow;
}

/** A worker's sign-in card on matter `mat_site_<kit>`, opened by `openedBy`. */
const askedSignIn = async (
  kit: string,
  openedBy: "agent_service" | "owner" = "owner",
  interactive?: boolean
): Promise<Asked> => {
  const { agentService } = setup();
  const agent = register(agentService, {
    brief: "Test brief",
    runtime: "fake",
  });
  const worker = assignmentOf(
    agentService.db,
    openAssignment(agentService, agent, {
      matter: `mat_site_${kit}`,
      openedBy,
    })
  );
  if (!worker) {
    throw new Error("no assignment");
  }
  const { id } = await withMatters(VIEWS, () =>
    submitAgentRequest(agentService, worker, {
      ask: "Sign in for the bill",
      context: "The bill is behind a made-up sign-in.",
      deadline: ahead(DAY),
      needs: [
        {
          account: "rowan@example.com",
          ...(interactive !== undefined ? { interactive } : {}),
          kind: "signin",
          url: `${SITE}/login`,
        },
      ],
      options: [
        { id: "sign-in", label: "Sign in", signsIn: true },
        { id: "skip", label: "Use the mail" },
      ],
      question: "Sign in to get the bill?",
      push: "none",
      recommended: "sign-in",
      subject: `obs_site_${kit}`,
      title: "The bill",
    })
  );
  return { agentService, id, worker };
};

/** His sign-in on card `id`, through his form's own path. */
const signIn = (id: string, staySignedIn?: boolean): Promise<unknown> =>
  withMatters(VIEWS, async (): Promise<unknown> => {
    const { cardVersion } = await readOpenRequestForOwner(id);
    return await signInByHisWord({
      cardVersion,
      password: PASSWORD,
      ref: id,
      staySignedIn,
    });
  });

type Turn = Pick<TurnRow, "agent_id" | "assignment_id">;
/** A live turn of `s`'s agent on `s`. */
const turnOn = (s: AssignmentRow): Turn => ({
  agent_id: s.agent_id,
  assignment_id: s.id,
});
const Listed = z.object({
  elsewhere: z.tuple([
    z.strictObject({
      host: z.literal("files.storage.example"),
      save: z.string(),
      text: z.literal("March"),
    }),
  ]),
});
const Saved = z.object({
  path: z.string(),
  size: z.number(),
  type: z.string(),
});

/** A use the tool sent, which names a card. */
const cardUseOf = (u: SiteRead | { assignment: string }): SiteRead => {
  if (!("ref" in u)) {
    throw new Error("no card was named");
  }
  return u;
};

/** The worker's call, through the gateway's own checks (no socket). */
const use = (
  { agentService, id, worker }: Asked,
  turn: Turn | undefined,
  more: { open?: string; save?: string } = {},
  s: AssignmentRow = worker
): Promise<unknown> =>
  withMatters(VIEWS, () =>
    readSignedInSiteInTurn(
      agentService,
      s,
      turn,
      { requestId: id, ...more },
      async (u): Promise<Record<string, unknown>> => ({
        ...(await readSignedInSite(cardUseOf(u))),
      })
    )
  );

/** The words a refused call gave. */
const refusalOf = (p: Promise<unknown>): Promise<string> =>
  p.then(
    (): string => "done",
    (e: unknown): string => (e instanceof Error ? e.message : String(e))
  );

describe("the worker's use of his signed-in site", () => {
  test("a withdrawn sign-in ends the wait", async () => {
    const asked = await askedSignIn("withdrawn");
    await withMatters(VIEWS, () =>
      submitAgentRequest(asked.agentService, asked.worker, {
        why: "The bill arrived by mail",
        withdraw: asked.id,
      })
    );
    expect(await refusalOf(use(asked, turnOn(asked.worker)))).toContain(
      "Stop waiting"
    );
  });

  test("reads, opens and saves on the card's own site, inside its own turn only", async () => {
    const asked = await askedSignIn("one");
    const before = await refusalOf(use(asked, turnOn(asked.worker)));
    await signIn(asked.id);
    const noTurn = await refusalOf(use(asked, undefined));
    const otherTurn = await refusalOf(
      use(asked, {
        ...turnOn(asked.worker),
        assignment_id: "asg_other",
      })
    );
    const elsewhere = await refusalOf(
      use(asked, turnOn(asked.worker), { open: "https://evil.example.net/x" })
    );
    const plain = await refusalOf(
      use(asked, turnOn(asked.worker), { open: "http://portal.example.com/x" })
    );
    const read = await use(asked, turnOn(asked.worker));
    const page = await use(asked, turnOn(asked.worker), {
      open: `${SITE}/bills`,
    });
    const saved = Saved.parse(
      await use(asked, turnOn(asked.worker), { save: `${SITE}/bills/1.pdf` })
    );
    expect(before).toContain("not answered with its sign-in");
    expect(before).toContain("wait for the owner");
    expect(noTurn).toContain("only inside a Life turn");
    expect(otherTurn).toContain("only inside a Life turn");
    expect(elsewhere).toContain(`only pages of ${SITE}`);
    expect(plain).toContain(`only pages of ${SITE}`);
    expect(read).toMatchObject({ text: "Signed in", url: `${SITE}/home` });
    expect(page).toMatchObject({ url: `${SITE}/bills` });
    expect(saved.type).toBe("application/pdf");
    expect(saved.path.startsWith(`${SIGN_IN_FILES}/${asked.id}/`)).toBe(true);
    expect(saved.path.endsWith(".pdf")).toBe(true);
    expect(readFileSync(saved.path, "utf8")).toBe("%PDF made up");
    expect(statSync(saved.path).mode % 0o1000).toBe(0o600);
    expect(JSON.stringify([read, page, saved])).not.toContain(PASSWORD);
  });

  test("saves a file its page links elsewhere, by the name it was given and until the page moves on", async () => {
    const asked = await askedSignIn("twelve");
    await signIn(asked.id);
    const on = turnOn(asked.worker);
    const {
      elsewhere: [{ save }],
    } = Listed.parse(await use(asked, on, { open: `${SITE}/stored` }));
    const saved = Saved.parse(await use(asked, on, { save }));
    expect(readFileSync(saved.path, "utf8")).toBe("%PDF elsewhere");
    expect(fetchedElsewhere).toEqual([STORED]);
    // Its address, even when guessed right, is still refused.
    expect(await refusalOf(use(asked, on, { save: STORED }))).toContain(
      `only pages of ${SITE}`
    );
    await use(asked, on, { open: `${SITE}/bills` });
    expect(await refusalOf(use(asked, on, { save }))).toContain(
      "not on the last page"
    );
    expect(fetchedElsewhere).toHaveLength(1);
  });

  test("another assignment of the same worker, a closed one, or read-only work is refused", async () => {
    const asked = await askedSignIn("two");
    await signIn(asked.id);
    const sibling = assignmentOf(
      asked.agentService.db,
      openAssignment(asked.agentService, asked.worker.agent_id, {
        matter: "mat_site_three",
        openedBy: "owner",
      })
    );
    if (!sibling) {
      throw new Error("no sibling");
    }
    const fromSibling = await refusalOf(
      use(asked, turnOn(sibling), {}, sibling)
    );
    const fromClosed = await refusalOf(
      use(
        asked,
        turnOn(asked.worker),
        {},
        {
          ...asked.worker,
          closed_at: "2026-11-18T09:00:00.000Z",
        }
      )
    );
    const stranger = await askedSignIn("four", "agent_service");
    await signIn(stranger.id);
    const readOnly = await refusalOf(use(stranger, turnOn(stranger.worker)));
    expect(fromSibling).toContain("not one of this assignment's requests");
    expect(fromClosed).toContain("assignment is closed");
    expect(readOnly).toContain("read-only");
  });

  test("one use at a time; a page off the site closes the browser", async () => {
    const asked = await askedSignIn("five");
    await signIn(asked.id);
    let release = (): void => undefined;
    gate = new Promise<void>((resolve: () => void): void => {
      release = resolve;
    });
    const first = use(asked, turnOn(asked.worker), { open: `${SITE}/slow` });
    const second = await refusalOf(use(asked, turnOn(asked.worker)));
    release();
    gate = undefined;
    await first;
    isOffSite = true;
    const before = closed.length;
    const off = await refusalOf(use(asked, turnOn(asked.worker)));
    isOffSite = false;
    const after = await refusalOf(use(asked, turnOn(asked.worker)));
    expect(second).toContain("busy");
    expect(off).toContain("left the card's site");
    expect(closed).toHaveLength(before + 1);
    expect(after).toContain("no signed-in browser");
  });

  test("his Undo closes it and deletes what it saved (after the worker took his answer too: `answer-undo.test.ts`)", async () => {
    const asked = await askedSignIn("six");
    await signIn(asked.id);
    const saved = Saved.parse(
      await use(asked, turnOn(asked.worker), { save: `${SITE}/bills/2.pdf` })
    );
    const before = closed.length;
    await withMatters(VIEWS, () => undoAnswer(asked.id));
    const after = await refusalOf(use(asked, turnOn(asked.worker)));
    expect(closed).toHaveLength(before + 1);
    expect(existsSync(saved.path)).toBe(false);
    expect(after).toContain("not answered with its sign-in");
  });

  test("a card he deleted closes the browser and its files at the next read", async () => {
    const asked = await askedSignIn("seven");
    await signIn(asked.id);
    const saved = Saved.parse(
      await use(asked, turnOn(asked.worker), { save: `${SITE}/bills/3.pdf` })
    );
    await recordCorrection({
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: [asked.id],
      said: "drop that card",
      shown: [],
      withSources: false,
    });
    const before = closed.length;
    const words = await refusalOf(readSignedInSite({ ref: asked.id }));
    expect(words).toContain("this card is gone");
    expect(closed).toHaveLength(before + 1);
    expect(existsSync(saved.path)).toBe(false);
  });

  test("another agent's card is refused; a failed read frees the browser for the next", async () => {
    const asked = await askedSignIn("eight");
    const other = await askedSignIn("nine");
    await signIn(asked.id);
    await signIn(other.id);
    const foreign = await refusalOf(
      use({ ...asked, id: other.id }, turnOn(asked.worker))
    );
    const broken = await refusalOf(
      use(asked, turnOn(asked.worker), { open: `${SITE}/broken` })
    );
    const next = await use(asked, turnOn(asked.worker));
    const both = await refusalOf(
      readSignedInSite({
        open: `${SITE}/a`,
        ref: asked.id,
        save: "https://evil.example.net/b",
      })
    );
    expect(foreign).toContain("not one of this assignment's requests");
    expect(broken).toContain("did not open");
    expect(next).toMatchObject({ text: "Signed in" });
    expect(both).toContain("at most one");
  });

  test("interactive sign-in cards return elements and allow act_on_signed_in_site; read-only cards refuse act at both layers", async () => {
    const readOnly = await askedSignIn("ten", "owner");
    await signIn(readOnly.id);
    const readPage = await use(readOnly, turnOn(readOnly.worker));
    expect(readPage).not.toHaveProperty("elements");

    const refusedAtTool = await refusalOf(
      withMatters(VIEWS, () =>
        actOnSignedInSiteInTurn(
          readOnly.agentService,
          readOnly.worker,
          turnOn(readOnly.worker),
          { act: { kind: "click", ref: "e1" }, requestId: readOnly.id },
          async (u): Promise<Record<string, unknown>> => ({
            ...(await readSignedInSite(cardUseOf(u))),
          })
        )
      )
    );
    const refusedAtGateway = await refusalOf(
      readSignedInSite({ act: { kind: "click", ref: "e1" }, ref: readOnly.id })
    );
    expect(refusedAtTool).toContain("read-only");
    expect(refusedAtGateway).toContain("read-only");

    const interactive = await askedSignIn("eleven", "owner", true);
    await signIn(interactive.id);
    const interactiveRead = await use(interactive, turnOn(interactive.worker));
    expect(interactiveRead).toMatchObject({
      elements: [{ label: "Book", ref: "e1", tag: "button" }],
      text: "Signed in",
    });

    const actResult = await withMatters(VIEWS, () =>
      actOnSignedInSiteInTurn(
        interactive.agentService,
        interactive.worker,
        turnOn(interactive.worker),
        { act: { kind: "click", ref: "e1" }, requestId: interactive.id },
        async (u): Promise<Record<string, unknown>> => ({
          ...(await readSignedInSite(cardUseOf(u))),
        })
      )
    );
    expect(actResult).toMatchObject({
      elements: [{ label: "Confirm", ref: "e1", tag: "button" }],
      text: "Confirmed",
    });
    expect(acted.at(-1)).toStrictEqual({ kind: "click", ref: "e1" });

    // Off-site navigation during act closes the browser.
    const before = closed.length;
    isOffSite = true;
    try {
      const off = await refusalOf(
        readSignedInSite({
          act: { kind: "press", key: "Enter" },
          ref: interactive.id,
        })
      );
      expect(off).toContain("left the card's site");
      expect(closed).toHaveLength(before + 1);
    } finally {
      isOffSite = false;
    }
  });

  test("its read and act tools wait for his unread words, like his other acts", () => {
    const { agentService } = setup();
    const tools = outsideWorkToolsOf(agentService, "agt_test");
    const readTool = tools.find(
      (t: { name: string }): boolean => t.name === "read_signed_in_site"
    );
    const actTool = tools.find(
      (t: { name: string }): boolean => t.name === "act_on_signed_in_site"
    );
    expect(readTool?.allowedAgentRoles).toStrictEqual(["worker"]);
    expect(readTool?.access).toBe("read");
    expect(readTool?.turnRules?.isActOf?.({})).toBe(true);
    expect(actTool?.allowedAgentRoles).toStrictEqual(["worker"]);
    expect(actTool?.access).toBe("write");
    expect(actTool?.turnRules?.isActOf?.({})).toBe(true);
  });
});

describe("a sign-in he chose to keep", () => {
  /** What the gateway reads of the outside: this store's assignments, and a paired Mac app or none. */
  const gatewaySees = (agentService: AgentService, isPaired = true): void => {
    mkdirSync(dirname(AGENT_SERVICE_STORE), { recursive: true });
    mkdirSync(dirname(SECRETS.oauth), { recursive: true });
    rmSync(AGENT_SERVICE_STORE, { force: true });
    using store = new Database(agentService.db.filename);
    store.run("vacuum into ?", [AGENT_SERVICE_STORE]);
    writeFileSync(
      SECRETS.oauth,
      JSON.stringify({
        clients: isPaired
          ? { desk: { macApp: true, name: "Desk", redirects: [] } }
          : {},
        refresh: isPaired
          ? { made_up: { client: "desk", expires: Date.now() + DAY } }
          : {},
      })
    );
  };
  /** The worker's read with no card, through the gateway's own checks. */
  const readKept = (
    { agentService, worker }: Asked,
    more: {
      checkKept?: string;
      account?: string;
      open?: string;
      save?: string;
    },
    waitMs = 0
  ): Promise<unknown> =>
    withMatters(VIEWS, () =>
      readSignedInSiteInTurn(
        agentService,
        worker,
        turnOn(worker),
        more,
        async (u): Promise<Record<string, unknown>> => {
          if ("ref" in u) {
            throw new Error("a card was named");
          }
          if ("checkKept" in u) return checkKeptSite(u);
          return { ...(await readKeptSite(u, { waitMs })) };
        }
      )
    );
  afterEach(async () => {
    for (const { id } of await listRetainedSessions()) {
      await revokeRetainedSession(id);
    }
    rmSync(AGENT_SERVICE_STORE, { force: true });
    rmSync(SECRETS.oauth, { force: true });
  });

  test("its card's browser closes at once, and any full work reads the site again with no card until he signs out", async () => {
    const asked = await askedSignIn("keeps");
    gatewaySees(asked.agentService);
    const before = closed.length;
    await signIn(asked.id, true);
    expect(closed).toHaveLength(before + 1);
    const [profile] = await listRetainedSessions();
    expect(profile).toMatchObject({
      account: "rowan@example.com",
      origin: SITE,
      state: "active",
    });
    expect(await readKept(asked, { checkKept: SITE })).toEqual({ kept: true });
    expect(
      await readKept(asked, { checkKept: "https://another.example/" })
    ).toEqual({ kept: false });
    expect(
      await refusalOf(readKept(asked, { checkKept: SITE, open: SITE }))
    ).toContain("alone");
    expect(
      await refusalOf(readKept(asked, { checkKept: "http://example.org" }))
    ).toContain("HTTPS");
    expect(closed).toHaveLength(before + 1);
    // Its own card's read opens where the sign-in landed.
    expect(await use(asked, turnOn(asked.worker))).toMatchObject({
      url: `${SITE}/home`,
    });

    const other = await askedSignIn("again");
    gatewaySees(other.agentService);
    const read = await readKept(other, { open: `${SITE}/bills` });
    const saved = Saved.parse(
      await readKept(other, { save: `${SITE}/bills/1.pdf` })
    );
    expect(read).toMatchObject({ text: "Invoice", url: `${SITE}/bills` });
    expect(saved.path.startsWith(join(SIGN_IN_FILES, profile?.id ?? ""))).toBe(
      true
    );
    expect(new Set(keptOpened)).toEqual(
      new Set([keptProfiles.profileDir(profile?.id ?? "")])
    );
    expect(keptClosed).toBe(keptOpened.length);

    const elsewhere = await refusalOf(
      readKept(other, { open: "https://other.example.net/x" })
    );
    expect(elsewhere).not.toContain(SITE);
    expect(elsewhere).not.toContain("rowan@example.com");
    expect(
      await refusalOf(
        readKept(other, { account: "sam@example.com", open: `${SITE}/bills` })
      )
    ).toContain("ask him with a `signin` card");
    expect(await refusalOf(readKept(other, {}))).toContain("give `open`");

    const lease = await keptProfiles.acquireLease(profile?.id ?? "");
    expect(
      await refusalOf(readKept(other, { open: `${SITE}/bills` }))
    ).toContain("other work has this sign-in open now");
    await lease.release();

    await revokeRetainedSession(profile?.id ?? "");
    expect(existsSync(saved.path)).toBe(false);
    expect(
      await refusalOf(readKept(other, { open: `${SITE}/bills` }))
    ).toContain("no sign-in is kept");
  });

  test("a file its page links elsewhere is saved by name, until he signs out", async () => {
    const asked = await askedSignIn("stored");
    gatewaySees(asked.agentService);
    await signIn(asked.id, true);
    const {
      elsewhere: [{ save }],
    } = Listed.parse(
      await use(asked, turnOn(asked.worker), { open: `${SITE}/stored` })
    );
    const read = { assignment: asked.worker.id, save };
    const saved = Saved.parse(
      await withMatters(VIEWS, () => readKeptSite(read))
    );
    expect(readFileSync(saved.path, "utf8")).toBe("%PDF elsewhere");
    expect(
      Saved.parse(await use(asked, turnOn(asked.worker), { save })).size
    ).toBe(saved.size);
    const before = fetchedElsewhere.length;
    for (const { id } of await listRetainedSessions()) {
      await revokeRetainedSession(id);
    }
    expect(
      await refusalOf(withMatters(VIEWS, () => readKeptSite(read)))
    ).toContain("no sign-in is kept");
    expect(fetchedElsewhere).toHaveLength(before);
  });

  test("a sign-out during a read hands nothing over", async () => {
    const asked = await askedSignIn("keeps");
    gatewaySees(asked.agentService);
    await signIn(asked.id, true);
    const [profile] = await listRetainedSessions();
    let release = (): void => undefined;
    gate = new Promise<void>((resolve: () => void): void => {
      release = resolve;
    });
    const count = opened.length;
    const reading = refusalOf(readKept(asked, { open: `${SITE}/bills` }));
    while (opened.length === count) {
      await Bun.sleep(1);
    }
    await revokeRetainedSession(profile?.id ?? "");
    release();
    gate = undefined;
    expect(await reading).toContain("he signed out of it meanwhile");
  });

  test("work closed while it waited opens no browser; a sign-out during the last check hands nothing over", async () => {
    const asked = await askedSignIn("keeps");
    gatewaySees(asked.agentService);
    await signIn(asked.id, true);
    const [profile] = await listRetainedSessions();
    const id = profile?.id ?? "";
    /** Reads with `onCheck` run at each of the read's checks of the work: before the lease, with it, before the answer. */
    const readWith = (
      onCheck: (n: number) => Promise<"closed" | "open">
    ): Promise<string> => {
      let checks = 0;
      return refusalOf(
        readKeptSite(
          { assignment: "asg_made_up", save: `${SITE}/bill.pdf` },
          {
            hasOwnerApp: () => true,
            readWork: async () => {
              checks += 1;
              return (await onCheck(checks)) === "open"
                ? { matter: undefined, power: "full" }
                : undefined;
            },
          }
        )
      );
    };
    const count = keptOpened.length;
    expect(
      await readWith((n) => Promise.resolve(n === 2 ? "closed" : "open"))
    ).toContain("closed");
    expect(keptOpened.length).toBe(count);

    expect(
      await readWith(async (n) => {
        if (n === 3) {
          await revokeRetainedSession(id);
        }
        return "open";
      })
    ).toContain("he signed out of it meanwhile");
    expect(keptOpened.length).toBe(count + 1);
  });

  test("refused for work he declined that site for, a stranger's work, closed work, and with no app of his paired", async () => {
    const asked = await askedSignIn("keeps");
    gatewaySees(asked.agentService);
    await signIn(asked.id, true);
    const open = `${SITE}/bills`;
    const count = keptOpened.length;

    gatewaySees(asked.agentService, false);
    expect(await refusalOf(readKept(asked, { checkKept: open }))).toContain(
      "no phone or Mac app is paired"
    );
    expect(await refusalOf(readKept(asked, { open }))).toContain(
      "no phone or Mac app is paired"
    );

    const declined = await askedSignIn("declines");
    await withMatters(VIEWS, async () => {
      const card = await readOpenRequestForOwner(declined.id);
      await answerRequestForOwner(
        card,
        { cardVersion: card.cardVersion, options: ["skip"] },
        "connector"
      );
    });
    gatewaySees(declined.agentService);
    expect(await refusalOf(readKept(declined, { checkKept: open }))).toContain(
      "he declined signing in"
    );
    expect(await refusalOf(readKept(declined, { open }))).toContain(
      "he declined signing in"
    );

    const stranger = await askedSignIn("stranger", "agent_service");
    gatewaySees(stranger.agentService);
    expect(await refusalOf(readKept(stranger, { checkKept: open }))).toContain(
      "read-only"
    );
    expect(await refusalOf(readKept(stranger, { open }))).toContain(
      "read-only"
    );
    // The gateway asks too, whatever the caller checked.
    expect(
      await refusalOf(readKeptSite({ assignment: stranger.worker.id, open }))
    ).toContain("read-only");
    expect(
      await refusalOf(readKeptSite({ assignment: "asg_none", open }))
    ).toContain("closed");
    expect(keptOpened).toHaveLength(count);
  });

  test("his Undo of the card signs it out", async () => {
    const asked = await askedSignIn("keeps");
    gatewaySees(asked.agentService);
    await signIn(asked.id, true);
    expect(await listRetainedSessions()).toHaveLength(1);
    await withMatters(VIEWS, () => undoAnswer(asked.id));
    expect(await listRetainedSessions()).toEqual([]);
  });

  test("an interactive card keeps its browser open, and its sign-in once that closes", async () => {
    const asked = await askedSignIn("codes", "owner", true);
    gatewaySees(asked.agentService);
    const before = closed.length;
    await signIn(asked.id, true);
    expect(closed).toHaveLength(before);
    expect(await listRetainedSessions()).toHaveLength(1);
    expect(
      await refusalOf(readKept(asked, { open: `${SITE}/bills` }))
    ).toContain("other work has this sign-in open now");
    await closeSignInSession(asked.id);
    expect(await readKept(asked, { open: `${SITE}/bills` })).toMatchObject({
      text: "Invoice",
    });
  });
});
