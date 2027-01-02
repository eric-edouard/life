import { Hono } from "hono";
import { z } from "zod";

import {
  openTurn,
  readAgentServiceStore,
  resolveActiveWorkerBySession,
} from "../../agent-service-reads/agent-service-read";
import { readOpenAssignmentWork } from "../../agent-service-reads/assignment-power";
import { off } from "../../core/outputs";
import { isAbortError } from "../../core/proc";
import { notDone, Refused } from "../../core/refused";
import { CheckoutRequest } from "../acts/checkout-call";
import type { signInToNetwork } from "../bridges/network-sign-in";
import { NetworkSignIn } from "../bridges/network-sign-in";
import { HEADERS } from "../connector/connector-http";
import { ensureMacLinkStarted, RELAY } from "../connector/mac-link";
import { dialPeerPair, PeerFrame, sendPeerFrame } from "../connector/peer-link";
import { PEER_ENDPOINT_ID } from "../connector/peer-store";
import { askSecondMac, SecondMacAsk } from "../connector/second-mac";
import { inspectPurchase } from "../platform/browser-sessions";
import { BrowserUse } from "../platform/browser-use";
import type { readKeptSite } from "../site-sign-in/kept-sign-ins";
import { checkKeptSite } from "../site-sign-in/kept-sign-ins";
import type { runPublicBrowserUse } from "../site-sign-in/owner-browser-turns";
import type { readSignedInSite } from "../site-sign-in/sign-in-by-his-word";
import { signInAutomatically } from "../site-sign-in/sign-in-by-his-word";
import {
  AutoSignInCall,
  checkAutoSignInTurn,
  SiteUse,
} from "../site-sign-in/signed-in-site-call";
import { signInLines } from "./status-reads-paired";

// Local loopback RPC routes mounted behind `localAdmission` and the update write-boundary guard in `status-reads.ts`:
// signed-in site calls, isolated browser & checkout RPCs (with agent-service DB-auth checks), second-Mac, network
// sign-in, and peer-link local actions.

const PeerPairLocalBody = z
  .object({
    code: z.string().min(1).max(200),
    myName: z.string().min(1).max(120),
    remoteId: z.string().regex(PEER_ENDPOINT_ID),
  })
  .strict();

const PeerSendLocalBody = z
  .object({
    frame: PeerFrame,
    remoteId: z.string().regex(PEER_ENDPOINT_ID),
  })
  .strict();

/** Resolves an active full-power worker assignment for `thread` from the agent-service SQLite store. */
async function resolveFullPowerAssignment(
  thread: string | undefined
): Promise<string | undefined> {
  if (thread === undefined || thread === "") {
    return undefined;
  }
  const worker = readAgentServiceStore((db) => {
    const active = resolveActiveWorkerBySession(db, thread);
    const turn = active && openTurn(db, active.agent.id);
    return turn &&
      turn.session === thread &&
      turn.assignment_id === active.assignment.id
      ? turn.assignment_id
      : undefined;
  }, undefined);
  const id = worker.state === "ok" ? worker.value : undefined;
  return id !== undefined &&
    (await readOpenAssignmentWork(id))?.power === "full"
    ? id
    : undefined;
}

export function createLocalRpcRoutes(deps: {
  browse: typeof runPublicBrowserUse;
  readKept: typeof readKeptSite;
  readSite: typeof readSignedInSite;
  signIn: typeof signInToNetwork;
}) {
  const { browse, readKept, readSite, signIn } = deps;
  return new Hono()
    .post("/sign-in/auto", async (c) => {
      const call = AutoSignInCall.safeParse(
        await c.req.json().catch(() => null)
      );
      if (!call.success) {
        return Response.json(
          {
            attempted: false,
            outcome: "skipped",
            why: "invalid automatic sign-in request.",
          },
          { headers: HEADERS, status: 400 }
        );
      }
      return Response.json(
        await signInAutomatically({
          beforeTyping: () =>
            checkAutoSignInTurn({
              assignmentId: call.data.assignmentId,
              turnId: call.data.turnId,
            }),
          cardVersion: call.data.cardVersion,
          ref: call.data.ref,
        }),
        { headers: HEADERS }
      );
    })
    .post("/sign-in/use", async (c) => {
      const use = SiteUse.safeParse(await c.req.json().catch(() => null));
      if (!use.success) {
        return Response.json(
          { error: notDone("invalid use of a signed-in site.").message },
          { headers: HEADERS, status: 400 }
        );
      }
      try {
        return Response.json(
          {
            page: await ("ref" in use.data
              ? readSite(use.data)
              : "checkKept" in use.data
                ? checkKeptSite(use.data)
                : readKept(use.data)),
          },
          { headers: HEADERS }
        );
      } catch (e) {
        const message =
          e instanceof Refused
            ? e.message
            : notDone(
                `the signed-in site: ${e instanceof Error ? e.message : "failed"}`
              ).message;
        return Response.json(
          { error: message },
          { headers: HEADERS, status: 400 }
        );
      }
    })
    .post("/browser/checkout", async (c) => {
      const parsed = CheckoutRequest.safeParse(
        await c.req.json().catch(() => null)
      );
      if (!parsed.success) return c.body(null, 400);
      const { need, assignment, deadline } = parsed.data;
      try {
        if ((await readOpenAssignmentWork(assignment))?.power !== "full")
          return c.body(null, 403);
        return Response.json(
          await inspectPurchase(need, assignment, deadline),
          { headers: HEADERS }
        );
      } catch {
        return c.body(null, 409);
      }
    })
    .post("/browser/use", async (c) => {
      const use = BrowserUse.safeParse(await c.req.json().catch(() => null));
      if (!use.success) {
        return Response.json(
          { error: notDone("not a use of Life’s browser.").message },
          { headers: HEADERS, status: 400 }
        );
      }
      try {
        const assignment = await resolveFullPowerAssignment(
          c.req.header("x-life-thread")
        );
        return Response.json(
          await browse(use.data, undefined, undefined, assignment),
          { headers: HEADERS }
        );
      } catch (e) {
        return Response.json(
          { error: e instanceof Error ? e.message : "The browser failed." },
          { headers: HEADERS, status: 400 }
        );
      }
    })
    .post("/second-mac", async (c) => {
      const ask = SecondMacAsk.safeParse(await c.req.json().catch(() => null));
      if (!ask.success) {
        return Response.json(
          { error: "give a `command`, or `wait` with a running one's id." },
          { headers: HEADERS, status: 400 }
        );
      }
      try {
        return Response.json(
          {
            result: await askSecondMac(ask.data, { signal: c.req.raw.signal }),
          },
          { headers: HEADERS }
        );
      } catch (e) {
        return Response.json(
          { error: e instanceof Error ? e.message : "failed" },
          { headers: HEADERS, status: 400 }
        );
      }
    })
    .post("/network/sign-in", async (c) => {
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return Response.json(
          { error: notDone("invalid sign-in request.").message },
          { headers: HEADERS, status: 400 }
        );
      }
      const parsed = NetworkSignIn.safeParse(body);
      if (!parsed.success) {
        return Response.json(
          { error: notDone("invalid sign-in request.").message },
          { headers: HEADERS, status: 400 }
        );
      }
      const wantsStream = (c.req.header("accept") ?? "").includes(
        "application/x-ndjson"
      );
      if (wantsStream) {
        return signInLines(parsed.data, signIn, c.req.raw.signal);
      }
      try {
        return Response.json(
          await signIn(parsed.data, undefined, undefined, {
            signal: c.req.raw.signal,
          }),
          {
            headers: HEADERS,
          }
        );
      } catch (e) {
        if (isAbortError(e)) {
          return new Response(null, { headers: HEADERS, status: 499 });
        }
        const message =
          e instanceof Refused
            ? e.message
            : notDone("Life couldn't sign in right now.").message;
        return Response.json(
          { error: message },
          { headers: HEADERS, status: 400 }
        );
      }
    })
    .post("/peer/pair", async (c) => {
      if (off("connector") !== undefined) {
        return Response.json(
          { connectorOff: true, error: "connector is off", ok: false },
          { headers: HEADERS, status: 503 }
        );
      }
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return Response.json(
          { error: "invalid peer pair request", ok: false },
          { headers: HEADERS, status: 400 }
        );
      }
      const parsed = PeerPairLocalBody.safeParse(body);
      if (!parsed.success) {
        return Response.json(
          { error: "invalid peer pair request", ok: false },
          { headers: HEADERS, status: 400 }
        );
      }
      const result = await dialPeerPair(
        {
          code: parsed.data.code,
          myName: parsed.data.myName,
          relay: RELAY,
          remoteId: parsed.data.remoteId,
        },
        ensureMacLinkStarted
      );
      return Response.json(result, {
        headers: HEADERS,
        status: result.ok ? 200 : 502,
      });
    })
    .post("/peer/send", async (c) => {
      if (off("connector") !== undefined) {
        return Response.json(
          { connectorOff: true, error: "connector is off", ok: false },
          { headers: HEADERS, status: 503 }
        );
      }
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return Response.json(
          { error: "invalid peer send request", ok: false },
          { headers: HEADERS, status: 400 }
        );
      }
      const parsed = PeerSendLocalBody.safeParse(body);
      if (!parsed.success) {
        return Response.json(
          { error: "invalid peer send request", ok: false },
          { headers: HEADERS, status: 400 }
        );
      }
      const result = await sendPeerFrame(
        {
          frame: parsed.data.frame,
          relay: RELAY,
          remoteId: parsed.data.remoteId,
        },
        ensureMacLinkStarted
      );
      return Response.json(result, {
        headers: HEADERS,
        status: result.ok ? 200 : 502,
      });
    });
}
