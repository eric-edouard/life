import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { questionAskKeyOf } from "../../agent-service-reads/open-questions";
import { MIN } from "../../core/clock";
import { OUTPUTS } from "../../core/outputs";
import { ARTIFACTS_DIR } from "../../core/paths";
import { SECRET_DIRS } from "../../core/secret";
import { setSettings } from "../../core/settings";
import { publicPageHeadersOf } from "../../host/artifacts/artifact-render";
import { saveArtifactDraft } from "../../host/artifacts/artifact-store";
import { publicPortRoutes } from "../../host/http/server";
import { LEDGER } from "../../memory/store/memory-paths";
import { register, tellAssignment } from "../assignments/assignment-writes";
import { askLife } from "../main-session/main-session";
import { receiveSpokenAndForwardedOwnerAsks } from "../main-session/spoken-and-told-ask-intake";
import { saveSpokenAndForwardedOwnerAsksCursor } from "../store/agent-service-writes";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  advance,
  agentToolRpcOf,
  ahead,
  callAgentToolOf,
  flush,
  setup,
} from "../test-support/test-agent-service";
import { wakeDue } from "../wakes/wake-due";

// `publish_web_page` and `take_down_web_page`, called as each agent calls them, on made-up asks: who can put a page
// online, and what the public port then answers. The page's own address answers through the real public routes.

const ADDRESS = "made-up.hostedbyme.app";
const ASK = "Build me a small paddle game and send me the link";
const OTHER_ASK = "Write a poem about rain for the kitchen wall";

type Reach = (url: string, init?: RequestInit) => Promise<Response>;
/** The page's address answers through the public port, as it does from outside, unless a test says otherwise. */
const fromOutside: Reach = async (url, init) =>
  await publicPortRoutes().request(url, init);
let reach = fromOutside;
let reaching: { mockRestore: () => void };

const setAddress = (address: string | undefined) => {
  mkdirSync(SECRET_DIRS.webAddress, { recursive: true });
  writeFileSync(
    join(SECRET_DIRS.webAddress, "state.json"),
    JSON.stringify({ address })
  );
};

beforeEach(() => {
  rmSync(ARTIFACTS_DIR, { force: true, recursive: true });
  setAddress(ADDRESS);
  reach = fromOutside;
  reaching = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      (url: string | URL | Request, init?: RequestInit) =>
        reach(url instanceof Request ? url.url : url.toString(), init),
      { preconnect: () => undefined }
    )
  );
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
});

afterEach(() => {
  reaching.mockRestore();
  rmSync(ARTIFACTS_DIR, { force: true, recursive: true });
  rmSync(SECRET_DIRS.webAddress, { force: true, recursive: true });
  setSettings({ agentService: null });
});

const opened = () => {
  const t = setup();
  t.agentService.runtimes.claude = t.fake.runtime;
  saveSpokenAndForwardedOwnerAsksCursor(t.agentService.db, {
    line: existsSync(LEDGER)
      ? readFileSync(LEDGER, "utf8").split("\n").length - 1
      : 0,
    waiting: [],
  });
  advance(MIN);
  return {
    t,
    worker: register(t.agentService, { brief: "Demo", runtime: "claude" }),
  };
};

const draft = (source: string, artifactId?: string) => {
  const { manifest } = saveArtifactDraft({
    ...(artifactId !== undefined && { artifactId }),
    format: "html",
    source,
    title: "Paddle game",
  });
  return manifest;
};

const call = async (
  t: TestAgentService,
  agent: string,
  name: string,
  args: object
): Promise<string> =>
  (await callAgentToolOf(t, agent, name, args)).replaceAll('\\"', '"');

const urlIn = (answer: string): string =>
  /"url":"([^"]+)"/u.exec(answer)?.[1] ?? "no url";

const mainOf = (t: TestAgentService): string =>
  t.agentService.db
    .query<{ id: string }, []>("select id from agent where role = 'main'")
    .get()?.id ?? "";

/** His ask, what the main session does on its turn, and its reply. */
const asked = async <T>(
  t: TestAgentService,
  words: string,
  act: (main: string) => Promise<T>,
  key = words
): Promise<T> => {
  const end = askLife(t.agentService, { key, words }, () => undefined);
  await flush();
  const done = await act(mainOf(t));
  const ref = t.fake.said.at(-1)?.ref ?? "";
  t.fake.hear(ref, { kind: "words", text: "Done." });
  t.fake.exit(ref);
  await end;
  return done;
};

/** Hands `said` to `agent` as the main session does, starts its turn and gives the ask's id. */
const handed = async (
  t: TestAgentService,
  agent: string,
  said: string,
  key = said
): Promise<string> => {
  const answer = await asked(
    t,
    said,
    (main) => call(t, main, "forward_owner_ask_to_agent", { agent, said }),
    key
  );
  await receiveSpokenAndForwardedOwnerAsks(t.agentService);
  await wakeDue(t.agentService);
  await flush();
  return /"ask":"([^"]+)"/u.exec(answer)?.[1] ?? "no ask";
};

const visit = async (url: string) => {
  const res = await publicPortRoutes().request(url);
  return { headers: res.headers, status: res.status, text: await res.text() };
};

test("the main session publishes on his words of this turn; an update keeps the link; a take-down ends it for good", async () => {
  const { t } = opened();
  const first = draft("<script>1</script><p>one</p>");
  const url = await asked(t, ASK, async (main) => {
    for (const said of [undefined, "something he never said"]) {
      expect(
        await call(t, main, "publish_web_page", {
          artifactId: first.artifactId,
          said,
        })
      ).toContain("Quote in `said`");
    }
    const answer = await call(t, main, "publish_web_page", {
      artifactId: first.artifactId,
      said: ASK,
    });
    expect(answer).toContain('"isReachable":true');
    return urlIn(answer);
  });
  expect(url).toMatch(/^https:\/\/made-up\.hostedbyme\.app\/p\/[0-9a-f]{32}$/u);
  const page = await visit(url);
  expect(page.status).toBe(200);
  expect(page.text).toContain("<script>1</script><p>one</p>");
  expect(page.text).toContain("Hosted by me with Life</footer>");
  expect(Object.fromEntries(page.headers)).toMatchObject(
    publicPageHeadersOf(first)
  );

  const second = draft("<p>two</p>", first.artifactId);
  // A new draft alone changes nothing public.
  expect((await visit(url)).text).toContain("<p>one</p>");
  const update = "Update the game page please";
  await asked(t, update, async (main) => {
    // An earlier ask of his is no request for this one.
    expect(
      await call(t, main, "publish_web_page", {
        artifactId: first.artifactId,
        said: ASK,
      })
    ).toContain("Quote in `said`");
    const again = await call(t, main, "publish_web_page", {
      artifactId: first.artifactId,
      said: update,
    });
    expect(urlIn(again)).toBe(url);
    expect(again).toContain(second.revisionId);
    expect(await call(t, main, "read_web_pages", {})).toContain(url);
  });
  expect((await visit(url)).text).toContain("<p>two</p>");

  const down = "Take the game offline now";
  await asked(t, down, async (main) => {
    const args = { artifactId: first.artifactId, said: down };
    expect(await call(t, main, "take_down_web_page", args)).toContain(
      '"isPublic":false'
    );
    expect(await call(t, main, "take_down_web_page", args)).toContain(
      "is not public"
    );
    expect(urlIn(await call(t, main, "publish_web_page", args))).not.toBe(url);
  });
  expect((await visit(url)).status).toBe(404);
});

test("a worker publishes on an ask the main session handed it, and on nothing else", async () => {
  const { t, worker } = opened();
  const { artifactId } = draft("<p>game</p>");
  const ask = await handed(t, worker, ASK);
  const other = register(t.agentService, { brief: "Other", runtime: "claude" });
  const otherAsk = await handed(t, other, OTHER_ASK);
  const publish = (args: object) =>
    call(t, worker, "publish_web_page", { artifactId, ...args });

  expect(await publish({})).toContain("Name in `ask`");
  expect(await publish({ said: ASK })).toContain("Name in `ask`");
  expect(await publish({ ask: "ask_made_up" })).toContain("Not done");
  expect(await publish({ ask: otherAsk })).toContain("Not done");

  // A Start tapped on work already held is told with Life's own goal as its words, from no entry of his thread.
  const assignment = t.agentService.db
    .query<{ id: string }, [string]>(
      "select assignment_id as id from turn where agent_id = ? and ended_at is null"
    )
    .get(worker)?.id;
  advance(MIN);
  const tapped = tellAssignment(
    t.agentService,
    assignment ?? "",
    "A game to play",
    { ref: "start-held:made-up" }
  );
  await receiveSpokenAndForwardedOwnerAsks(t.agentService);
  // Newer words wait for the worker's next turn before it can publish.
  expect(await publish({ ask })).toContain(
    "he said more since this turn began"
  );
  await call(t, worker, "set_assignment_wake_conditions", {
    events: [],
    reason: "read newer words",
    until: ahead(30 * MIN),
  });
  const session =
    t.agentService.db
      .query<{ session: string }, [string]>(
        "select session from agent where id = ?"
      )
      .get(worker)?.session ?? "";
  t.fake.exit(session);
  await flush();
  await wakeDue(t.agentService);
  await flush();
  expect(
    await call(t, worker, "read_forwarded_owner_ask", { ask: tapped })
  ).toContain("A game to play");
  expect(await publish({ ask: tapped })).toContain("Name in `ask`");
  expect(existsSync(join(ARTIFACTS_DIR, "published.json"))).toBe(false);

  const answer = await publish({ ask });
  expect(answer).toContain('"isReachable":true');
  expect((await visit(urlIn(answer))).text).toContain("<p>game</p>");

  // A turn a stranger's words started has no such tool.
  const args = { artifactId, ask };
  for (const name of ["publish_web_page", "take_down_web_page"]) {
    const refused = await agentToolRpcOf(
      t.agentService,
      "mcp",
      worker,
      { method: "tools/call", params: { arguments: args, name } },
      "reads"
    );
    expect(refused).toMatch(/"isError":true|"error"/u);
  }
  expect(await call(t, worker, "take_down_web_page", args)).toContain(
    '"isPublic":false'
  );
});

/** Regression case `tapped-answer-handed-on-publishes`: a tap on Life's question, handed to a worker, put a page online. */
test("a tapped answer handed to a worker neither publishes nor takes down a page", async () => {
  const { t, worker } = opened();
  const { artifactId } = draft("<p>game</p>");
  const ask = await handed(
    t,
    worker,
    "Yes, put it online",
    questionAskKeyOf(1)
  );
  expect(await call(t, worker, "read_forwarded_owner_ask", { ask })).toContain(
    "Yes, put it online"
  );
  for (const name of ["publish_web_page", "take_down_web_page"]) {
    expect(await call(t, worker, name, { artifactId, ask })).toContain(
      "Name in `ask`"
    );
  }
  expect(existsSync(join(ARTIFACTS_DIR, "published.json"))).toBe(false);
});

test("a link that does not answer with this very page is never called live, and no address publishes nothing", async () => {
  const { t } = opened();
  const { artifactId } = draft("<p>game</p>");
  await asked(t, ASK, async (main) => {
    const publish = () =>
      call(t, main, "publish_web_page", { artifactId, said: ASK });
    setAddress(undefined);
    expect(await publish()).toContain("no public web address");
    setAddress(ADDRESS);
    const on = spyOn(OUTPUTS.connector, "on").mockReturnValue(false);
    expect(await publish()).toContain("no public web address");
    on.mockRestore();
    expect(existsSync(join(ARTIFACTS_DIR, "published.json"))).toBe(false);

    reach = () => Promise.reject(new Error("offline"));
    expect(await publish()).toContain('"isReachable":false');
    // Some other page answers at the address (a captive portal, an old copy).
    reach = () => Promise.resolve(new Response("hello"));
    expect(await publish()).toContain('"isReachable":false');
    expect(
      await call(t, main, "publish_web_page", {
        artifactId,
        revisionId: "rev_0000000000000000",
        said: ASK,
      })
    ).toContain("No such page draft or revision");
  });
});

test("a published report's page is served with scripts off", async () => {
  const { t } = opened();
  const { manifest } = saveArtifactDraft({
    format: "markdown",
    source: "# Rain",
    title: "Rain",
  });
  const page = await asked(t, ASK, async (main) => {
    const { artifactId } = manifest;
    const args = { artifactId, said: ASK };
    return await visit(urlIn(await call(t, main, "publish_web_page", args)));
  });
  expect(page.status).toBe(200);
  expect(Object.fromEntries(page.headers)).toMatchObject(
    publicPageHeadersOf(manifest)
  );
  expect(page.headers.get("content-security-policy")).toContain(
    "script-src 'none'"
  );
});

test("an unknown, malformed or tampered page answers the port's own 404", async () => {
  const { t } = opened();
  const { artifactId, revisionId } = draft("<p>game</p>");
  const url = await asked(t, ASK, async (main) =>
    urlIn(await call(t, main, "publish_web_page", { artifactId, said: ASK }))
  );
  const plain = await visit(`https://${ADDRESS}/no-such-path`);
  expect(plain.status).toBe(404);
  writeFileSync(
    join(
      ARTIFACTS_DIR,
      "drafts",
      artifactId,
      "revisions",
      revisionId,
      "document.html"
    ),
    "<p>tampered</p>"
  );
  for (const path of [
    new URL(url).pathname,
    `/p/${"0".repeat(32)}`,
    "/p/__proto__",
    "/p/..%2fpublished.json",
  ]) {
    const page = await visit(`https://${ADDRESS}${path}`);
    expect([path, page.status, page.text]).toEqual([path, 404, plain.text]);
    expect([...page.headers]).toEqual([...plain.headers]);
  }

  // An unreadable list shows nothing, and no write goes over it.
  const list = join(ARTIFACTS_DIR, "published.json");
  writeFileSync(list, "{corrupt");
  const page = await visit(url);
  expect([page.status, page.text]).toEqual([404, plain.text]);
  await asked(t, OTHER_ASK, async (main) => {
    for (const name of ["publish_web_page", "take_down_web_page"]) {
      const answer = await call(t, main, name, { artifactId, said: OTHER_ASK });
      expect(answer).not.toMatch(/"url"|"isPublic"/u);
    }
  });
  expect(readFileSync(list, "utf8")).toBe("{corrupt");
});
