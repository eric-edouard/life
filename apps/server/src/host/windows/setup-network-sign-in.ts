import { renderSVG } from "uqr";
import { z } from "zod";

import { MIN } from "../../core/clock";
import type { MatrixCookieStep } from "../../sources/matrix/matrix-service";
import { NetworkSignIn } from "../bridges/network-sign-in";
import { signInWithChrome } from "../bridges/sign-in-browser";
import { LOCAL_PORT } from "../connector/connector-http";
import { localKey } from "../connector/local-key";

// Setup's Messaging page signs a network in through this one route: each step goes to the gateway's own local
// `POST /network/sign-in`, whose lines come back as they are. Two things change on the way: a QR code is drawn here, and a
// cookie step (Instagram, Messenger, LinkedIn) is answered here from a private browser window, so what it reads never
// reaches the page. The page leaving, or its Cancel, stops the gateway's work and closes the window.

/** One call's limit, past the server's own install limits: the Mac's (`Status.signInToNetwork`). */
const CALL_LIMIT_MS = 30 * MIN;

/** What the page draws beside the gateway's own stages: the private window is open, then its sign-in is being sent. */
type PageStage = "window" | "sending";

/** Where the gateway answers and what opens the private window: a test's in place of these. */
export interface NetworkSignInHost {
  browser: typeof signInWithChrome;
  gateway: string;
}
export const NETWORK_SIGN_IN_HOST: NetworkSignInHost = {
  browser: signInWithChrome,
  gateway: `http://127.0.0.1:${LOCAL_PORT}`,
};

const CookieStep = z.object({
  extractJs: z.string().optional(),
  fields: z.array(
    z.object({
      id: z.string(),
      required: z.boolean(),
      sources: z.array(
        z.object({
          cookieDomain: z.string().optional(),
          name: z.string(),
          requestUrlRegex: z.string().optional(),
          type: z.string(),
        })
      ),
    })
  ),
  url: z.string().optional(),
  userAgent: z.string().optional(),
  waitForUrlPattern: z.string().optional(),
});
const Step = z.looseObject({
  cookies: CookieStep.optional(),
  display: z
    .object({ data: z.string().optional(), type: z.string().optional() })
    .optional(),
  loginId: z.string(),
  stepId: z.string(),
  type: z.string(),
});
const Line = z.union([
  z.object({ stage: z.string() }),
  z.object({ error: z.string() }),
  z.object({ status: z.literal("step"), step: Step }),
  z.object({ status: z.enum(["done", "waiting"]) }),
]);
type SignInCall = z.infer<typeof NetworkSignIn>;
type Reply = Exclude<z.infer<typeof Line>, { stage: string }>;

/** What stops a sign-in, in words the page shows as they are. */
class SignInStopped extends Error {}
/** A browser whose publisher isn't its own (`verifyChrome`): only a new install of it helps. */
const UNPROVEN_BROWSER = /^(\w+) failed publisher verification$/u;
const NOT_ANSWERING = "Life isn’t answering on this PC right now.";
const UNREADABLE = "Life’s sign-in response couldn’t be read.";

/** The cookie step as the bridge says it, for the browser window. Pure. */
const cookieStepOf = ({
  extractJs,
  fields,
  url,
  userAgent,
  waitForUrlPattern,
}: z.infer<typeof CookieStep>) =>
  ({
    extract_js: extractJs,
    fields: fields.map(({ id, required, sources }) => ({
      id,
      required,
      sources: sources.map((s) => ({
        cookie_domain: s.cookieDomain,
        name: s.name,
        request_url_regex: s.requestUrlRegex,
        type: s.type,
      })),
    })),
    url,
    user_agent: userAgent,
    wait_for_url_pattern: waitForUrlPattern,
  }) as MatrixCookieStep;

const lineOf = (text: string) => {
  try {
    return Line.parse(JSON.parse(text));
  } catch {
    throw new SignInStopped(UNREADABLE);
  }
};

/** One call to the gateway: its stages to `onStage` as they pass, and its answer. */
async function askGateway(
  input: SignInCall,
  gateway: string,
  onStage: (stage: string) => void,
  signal: AbortSignal
): Promise<Reply> {
  const answer = await fetch(`${gateway}/network/sign-in`, {
    body: JSON.stringify(input),
    headers: {
      accept: "application/x-ndjson",
      authorization: `Bearer ${localKey()}`,
      "content-type": "application/json",
    },
    method: "POST",
    signal,
    // An install can say nothing for longer than Bun's own five minutes: `signal` bounds it.
    timeout: false,
  }).catch(() => {
    throw new SignInStopped(NOT_ANSWERING);
  });
  if (!answer.ok || answer.body === null) {
    const said = z
      .object({ error: z.string() })
      .safeParse(await answer.json().catch(() => null));
    throw new SignInStopped(said.success ? said.data.error : NOT_ANSWERING);
  }
  const decoder = new TextDecoder();
  let rest = "";
  let reply: Reply | undefined;
  const take = (text: string) => {
    if (text.trim() === "") {
      return;
    }
    const line = lineOf(text);
    if ("stage" in line) {
      onStage(line.stage);
    } else {
      reply = line;
    }
  };
  try {
    for await (const chunk of answer.body) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split(
        "\n"
      );
      rest = lines.pop() ?? "";
      for (const text of lines) {
        take(text);
      }
    }
  } catch (error) {
    throw error instanceof SignInStopped
      ? error
      : new SignInStopped(NOT_ANSWERING);
  }
  take(rest);
  if (reply === undefined) {
    throw new SignInStopped(NOT_ANSWERING);
  }
  return reply;
}

/** The private window's answers: what the step asked for, or why it gave none. */
async function answersFrom(
  host: NetworkSignInHost,
  cookies: z.infer<typeof CookieStep>,
  signal: AbortSignal
) {
  try {
    return Object.fromEntries(
      await host.browser(cookieStepOf(cookies), signal)
    );
  } catch (error) {
    const why = error instanceof Error ? error.message : "";
    const [, unproven] = UNPROVEN_BROWSER.exec(why) ?? [];
    if (unproven !== undefined) {
      throw new SignInStopped(
        `Life couldn’t confirm that ${unproven} on this PC is the real one, so it didn’t open it. Reinstall ${unproven}, then try again.`
      );
    }
    throw new SignInStopped(
      why === ""
        ? "The sign-in window didn’t finish. Try again."
        : `${why.charAt(0).toUpperCase()}${why.slice(1).replace(/\.$/u, "")}.`
    );
  }
}

/** The step as the page draws it: its QR code drawn, never the code's text beside it. */
const drawnOf = (reply: Reply) => {
  if (!("step" in reply && reply.step.display?.type === "qr")) {
    return reply;
  }
  const { data = "", type } = reply.step.display;
  return {
    ...reply,
    step: { ...reply.step, display: { image: renderSVG(data), type } },
  };
};

/** One of the page's steps, to its next one: a cookie step is answered here and never sent on. */
async function runSignIn(
  asked: SignInCall,
  host: NetworkSignInHost,
  send: (line: object) => void,
  signal: AbortSignal
): Promise<Reply> {
  const onStage = (stage: string) => send({ stage });
  const tell = (stage: PageStage) => send({ stage });
  let input = asked;
  for (;;) {
    const reply = await askGateway(input, host.gateway, onStage, signal);
    if (!("step" in reply) || reply.step.cookies === undefined) {
      return reply;
    }
    const { cookies, loginId, stepId } = reply.step;
    tell("window");
    const answers = await answersFrom(host, cookies, signal);
    signal.throwIfAborted();
    tell("sending");
    input = {
      answers,
      loginId,
      network: asked.network,
      stepId,
      type: "cookies",
    };
  }
}

/** `POST /network/sign-in` on setup's page: the step's lines, then its answer or `{"error":…}`. A cookie step's answers
 * come only from the window opened here, never from the page. */
export async function networkSignInLines(
  req: Request,
  host: NetworkSignInHost,
  onDone?: () => void
): Promise<Response> {
  const asked = NetworkSignIn.safeParse(await req.json().catch(() => null));
  if (!asked.success || asked.data.type === "cookies") {
    return Response.json({ error: "not a sign-in step" }, { status: 400 });
  }
  const left = new AbortController();
  const signal = AbortSignal.any([
    left.signal,
    req.signal,
    AbortSignal.timeout(CALL_LIMIT_MS),
  ]);
  const encoder = new TextEncoder();
  const lines = new ReadableStream<Uint8Array>({
    cancel: () => left.abort(),
    async start(controller) {
      const send = (line: object) => {
        if (!(left.signal.aborted || req.signal.aborted)) {
          controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
        }
      };
      try {
        const reply = await runSignIn(asked.data, host, send, signal);
        if ("status" in reply && reply.status === "done") {
          onDone?.();
        }
        send(drawnOf(reply));
      } catch (error) {
        send({
          error: error instanceof SignInStopped ? error.message : NOT_ANSWERING,
        });
      } finally {
        if (!left.signal.aborted) {
          controller.close();
        }
      }
    },
  });
  return new Response(lines, {
    headers: {
      "cache-control": "no-store",
      "content-type": "application/x-ndjson",
    },
  });
}
