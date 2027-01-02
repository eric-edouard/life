import { renderSVG } from "uqr";
import { z } from "zod";

import { MIN } from "../../core/clock";
import type { CookieStepWire } from "../bridges/network-sign-in-steps";
import {
  matrixCookieStepOf,
  NetworkSignIn,
  NetworkSignInStreamLine,
} from "../bridges/network-sign-in-steps";
import { signInWithChrome } from "../bridges/sign-in-browser";
import { LOCAL_PORT, ndjsonStreamResponse } from "../connector/connector-http";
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

type SignInCall = z.infer<typeof NetworkSignIn>;
type Reply = Exclude<NetworkSignInStreamLine, { stage: string }>;

/** What stops a sign-in, in words the page shows as they are. */
class SignInStopped extends Error {}
const NOT_ANSWERING = "Life isn’t answering on this PC right now.";
const UNREADABLE = "Life’s sign-in response couldn’t be read.";

const lineOf = (text: string) => {
  try {
    return NetworkSignInStreamLine.parse(JSON.parse(text));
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
  cookies: CookieStepWire,
  signal: AbortSignal
) {
  try {
    return Object.fromEntries(
      await host.browser(matrixCookieStepOf(cookies), signal)
    );
  } catch (error) {
    const why = error instanceof Error ? error.message : "";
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
  return ndjsonStreamResponse(
    async (send, signal) => {
      const reply = await runSignIn(asked.data, host, send, signal);
      if ("status" in reply && reply.status === "done") {
        onDone?.();
      }
      send(drawnOf(reply));
    },
    {
      headers: { "cache-control": "no-store" },
      onError: (error) =>
        error instanceof SignInStopped ? error.message : NOT_ANSWERING,
      signal: req.signal,
      timeoutMs: CALL_LIMIT_MS,
    }
  );
}
