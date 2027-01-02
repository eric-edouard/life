// An API engine's call: its routes, one host at a time, through OpenRouter, streamed.

import { join } from "node:path";

import { z } from "zod";

import { MIN } from "../../core/clock";
import { CHARS_PER_TOKEN } from "../../core/engine";
import { linesFrom } from "../../core/line-stream";
import { log } from "../../core/log";
import { readOpenRouterKey } from "../../core/secret";
import type { OpenRouterSpeed } from "../../core/settings";
import { OpenRouterSpeed as OpenRouterSpeedSchema } from "../../core/settings";
import { recordModelAttempt } from "../ai-privacy";
import type { Answer, ModelCall, Tokens } from "../contract/model-call";
import {
  add,
  extractJson,
  failureOf,
  imageBlock,
  leftMs,
  NONE,
} from "../contract/model-call";
import {
  providerOfHosts,
  openRouterLimits,
  rethrowModelPause,
  readOpenRouterRoute,
  pausedModelLine,
  servedNameOf,
} from "./openrouter-catalog";

/** Placeholder host prefix in a deferred route (`@auto:<speed>`), expanded asynchronously in `askRoutes`. */
export const DYNAMIC_OPENROUTER_HOST = "auto";

/** One chunk of a router's streamed reply: the text so far comes in deltas; the host, finish and tokens on any chunk. */
const ChatChunk = z.object({
  choices: z
    .array(
      z.object({
        delta: z.object({ content: z.string().nullish() }).nullish(),
        finish_reason: z.string().nullish(),
      })
    )
    .nullish(),
  // The host that served it, checked against his hosts.
  provider: z.string().nullish(),
  usage: z
    .object({
      completion_tokens: z.number(),
      // What the call cost in dollars (OpenRouter sends it on every reply).
      cost: z.number().nullish(),
      prompt_tokens: z.number(),
      prompt_tokens_details: z.object({ cached_tokens: z.number() }).nullish(),
    })
    .nullish(),
});
interface ChatReply {
  finish?: string;
  provider?: string;
  text: string;
  usage?: z.infer<typeof ChatChunk>["usage"];
}
const NOT_ALNUM = /[^a-z0-9]/g;
const slug = (s: string) => s.toLowerCase().replaceAll(NOT_ALNUM, "");

/** The API routers, each its OpenAI-shaped endpoint, the key it takes and the page where that key is made (`opens`). */
export const ROUTERS = {
  openrouter: {
    key: "OPENROUTER_API_KEY",
    opens: "https://openrouter.ai/settings/keys",
    url: "https://openrouter.ai/api/v1/chat/completions",
  },
};
export type Router = keyof typeof ROUTERS;
/** A router's key by its name, as it is now: OpenRouter's newest sign-in counts at once, without a restart. */
export const readRouterKey = (
  name: string,
  env: Record<string, string | undefined> = process.env
): string | undefined => {
  if (name === ROUTERS.openrouter.key) {
    return readOpenRouterKey(undefined, env);
  }
  const key = env[name]?.trim();
  return key === "" ? undefined : key;
};
const isRouter = (r: string): r is Router => Object.hasOwn(ROUTERS, r);
export { MAX_TOKENS, providerOfHosts as routingOf } from "./openrouter-catalog";
/** A host that sends no chunk for this long has died mid-reply (a router's keepalives are not chunks). */
const STALL_MS = 5 * MIN;

/** One host to ask: its router, the model on it, the host. */
type Route = ReturnType<typeof routesOf>[number];

const ROUTED = /^([a-z]+):(.+)$/;

/**
 * An API engine's model as the routes to ask, in order: a router's hosts, `router:author/model@host[,host][=effort]`,
 * then any further routes on the same router after a space. A router left out is the engine's own; an effort left out is the run's
 * (`LIFE_LLM`'s). Throws on a router Life doesn't know.
 */
export function routesOf(spec: string, engine: string) {
  return spec
    .split(" ")
    .filter(Boolean)
    .flatMap((route) => {
      const [head = "", rest = ""] = route.split("@");
      const [list = "", effort] = rest.split("=");
      // A router is a bare word before `:`; a model id may hold a `:` of its own (`author/model:free`).
      const [, router = engine, model = head] = ROUTED.exec(head) ?? [];
      if (!(router && isRouter(router) && model)) {
        throw new Error(`no router like ${router} in ${route}`);
      }
      return list
        .split(",")
        .filter(Boolean)
        .map((host) => ({ effort, host, model, router })); // one host to ask (`deepinfra/fp8`: a host, then its variant)
    });
}

/**
 * One call through the engine's routes with his keys, at each route's effort, one host at a time, streamed, within
 * the call's time (`leftMs`), finding its hosts included. A host that may fail alone (a stall, a cut stream, a reply not JSON like a refusal, a 429, a 5xx, no
 * answer) gives way to the next: a router's own fallback acts only before output begins. Any other failure (no key, no credit, another host) skips that router's hosts. Every host's tokens, cost and
 * refusal are kept, its reply in the call's folder when it has one.
 */
async function checkedRoute(route: Route, hasImages: boolean) {
  const dynamic = route.host.startsWith(`${DYNAMIC_OPENROUTER_HOST}:`);
  const parsed = OpenRouterSpeedSchema.safeParse(
    route.host.slice(DYNAMIC_OPENROUTER_HOST.length + 1)
  );
  const speed: OpenRouterSpeed =
    dynamic && parsed.success ? parsed.data : "balanced";
  const resolved = await readOpenRouterRoute(route.model, speed, {
    pin: dynamic ? undefined : route.host,
  });
  if (resolved.pause) {
    recordModelAttempt("openrouter", hasImages, "blocked");
    throw failureOf(
      "model_paused",
      resolved.pause === "retention"
        ? pausedModelLine(resolved.name)
        : "Life couldn't check this model. It will try again."
    );
  }
  return resolved;
}

export async function askRoutes(call: ModelCall): Promise<Answer> {
  const rawHosts = routesOf(call.llm.model, call.llm.engine);
  if (rawHosts.some(({ router }) => router !== call.llm.engine)) {
    throw new Error("Choose one provider.");
  }
  if (!rawHosts.length) {
    throw new Error(
      `an API engine's model is [router:]author/model@host[,host][=effort], not ${call.llm.model}`
    );
  }
  const pictures = await Promise.all(
    call.images.map(async (path) => {
      const { source } = await imageBlock(path);
      return {
        image_url: { url: `data:${source.media_type};base64,${source.data}` },
        type: "image_url",
      };
    })
  );
  const text = JSON.stringify(call.input);
  const inputTokens = Math.ceil(
    (call.system.length + text.length) / CHARS_PER_TOKEN
  );
  const body = {
    messages: [
      { content: call.system, role: "system" },
      {
        content: [{ text, type: "text" }, ...pictures],
        role: "user",
      },
    ],
    ...(call.schema === undefined
      ? {}
      : {
          response_format: {
            json_schema: { name: "output", schema: call.schema },
            type: "json_schema" as const,
          },
        }),
    stream: true,
    stream_options: { include_usage: true },
  };
  const hasImages = pictures.length > 0;
  const routes = await Promise.all(
    rawHosts.map(async (route) => ({
      route,
      decision: await checkedRoute(route, hasImages),
    }))
  );
  const hosts = routes.flatMap(({ route, decision }) =>
    decision.hosts.map((host) => ({
      ...route,
      host,
      isCurrent: decision.isCurrent,
      provider: providerOfHosts([host], decision.provider.zdr === true),
    }))
  );
  if (
    !hosts.length &&
    routes.some(({ decision }) => decision.isWaitingForHost === true)
  ) {
    recordModelAttempt("openrouter", hasImages, "blocked");
    throw failureOf(
      "model_paused",
      "Life is waiting for a zero-retention host. It will try again."
    );
  }
  if (!hosts.length)
    throw failureOf("no_host", "No available host for this model.");
  const deadline = AbortSignal.timeout(leftMs(call));
  const refusals: string[] = [];
  let tokens: Tokens | undefined;
  // What each router tried took, in the order tried: its hosts' dollars and tokens, and whether every try sent its cost
  // (a try that threw may have billed: not priced). Its reported dollars still count: a floor.
  const spentByRouter: Partial<Record<Router, RouterSpent>> = {};
  let answer: Answer = { text: "" };
  let failed: Route | undefined;
  for (const route of hosts) {
    const { host, router } = route;
    const effort = route.effort ?? call.llm.effort;
    logRetry(failed);
    let isForAnother: boolean;
    // A previous attempt can outlive the snapshot. Recheck each retry before sending.
    const grant = failed ? await checkedRoute(route, hasImages) : route;
    const { provider } = grant;
    if (!provider.only.length) continue;
    // Read before sending: the catalog can expire during a long reply.
    const servedAs = servedNameOf(route.model, host);
    try {
      const reply = await askHost(
        route,
        {
          ...body,
          max_tokens: openRouterLimits(route.model, inputTokens, host).output,
          reasoning_effort: effort,
          provider,
        },
        deadline,
        hasImages,
        grant.isCurrent
      );
      if (call.dir !== undefined) {
        await Bun.write(
          join(call.dir, `${router}-${slug(host)}.json`),
          JSON.stringify(reply)
        );
      }
      answer = answerOf(route, reply, servedAs);
      // A stream that ends unfinished, with an error, without a word, or not JSON: another host may do better.
      isForAnother =
        [undefined, "error"].includes(reply.finish) ||
        (answer.failure === "stopped" && reply.finish === "stop") ||
        answer.failure === "not_json";
    } catch (e) {
      rethrowModelPause(e);
      const err = e instanceof Error ? e : new Error(String(e));
      answer = {
        failure: err.name,
        refusal: err.message,
        text: "",
      };
      isForAnother =
        typeof e === "object" &&
        e !== null &&
        "isForAnother" in e &&
        e.isForAnother === true;
    }
    const { costUsd, ...fields } = answer.fields ?? {};
    const rawTokens = fields.tokens;
    const spent: Tokens | undefined =
      typeof rawTokens === "object" &&
      rawTokens !== null &&
      "cached" in rawTokens &&
      "input" in rawTokens &&
      "output" in rawTokens &&
      typeof rawTokens.cached === "number" &&
      typeof rawTokens.input === "number" &&
      typeof rawTokens.output === "number"
        ? {
            cached: rawTokens.cached,
            input: rawTokens.input,
            output: rawTokens.output,
          }
        : undefined;
    tokens = spent ? add(tokens ?? NONE, spent) : tokens;
    spentByRouter[router] = withTry(
      spentByRouter[router],
      typeof costUsd === "number" ? costUsd : undefined,
      spent
    );
    answer = {
      ...answer,
      // `router`: the last tried, which answered or failed last: the call's own (a key's order is not kept).
      fields: { ...fields, effort, router, spentByRouter, tokens },
    };
    if (typeof answer.refusal !== "string" || answer.refusal === "") {
      return answer;
    }
    refusals.push(`${host}: ${answer.refusal}`);
    if (isForAnother && deadline.aborted) {
      // Out of time: no other host is asked.
      answer.failure = "timed_out";
      break;
    }
    if (!isForAnother) {
      break;
    }
    failed = route;
  }
  if (!refusals.length)
    throw failureOf("no_host", "No available host for this model.");
  return { ...answer, refusal: refusals.join("; ") };
}

/** What one router took over a call's tries (`spentByRouter` on its `model.run` line). */
export interface RouterSpent {
  costUsd: number;
  isPriced: boolean;
  tokens: Tokens;
}

/** A router's take with one more try: its dollars and tokens added; not priced once a try sent no cost. */
const withTry = (
  was: RouterSpent | undefined,
  cost: number | undefined,
  spent: Tokens | undefined
): RouterSpent => ({
  costUsd: (was?.costUsd ?? 0) + (cost ?? 0),
  isPriced: (was?.isPriced ?? true) && cost !== undefined,
  tokens: add(was?.tokens ?? NONE, spent ?? NONE),
});

/** A `model.retry` line as the next host is asked after `failed`; never the refusal's text: it can be the model's words. */
function logRetry(failed: Route | undefined) {
  if (failed) {
    log("model.retry", { failed: failed.host, router: failed.router });
  }
}

/** The data of a server-sent event stream, one event at a time, to its end marker (comments, like keepalives, skipped). */
async function* sseData(body: ReadableStream<Uint8Array>) {
  const lines = linesFrom(body, { tail: false });
  for await (const line of lines) {
    const data = line.startsWith("data:") ? line.slice(5).trim() : "";
    if (data === "[DONE]") {
      return;
    }
    if (data) {
      yield data;
    }
  }
}

/** An error another host may not have: a stall, a cut connection, a 429 or a 5xx. */
const forAnother = (failure: string, message: string) =>
  Object.assign(failureOf(failure, message), { isForAnother: true });

/**
 * One host's streamed reply, put together. Throws `forAnother` on a stall, a network error, a 429 or a 5xx, anything
 * else (no key, another status, a bad chunk, the deadline) as final. It sends the route's
 * provider rules (`data_collection: "deny"`, and `zdr` when the model has a host listed for zero retention).
 */
async function askHost(
  { host, model, router }: Route,
  body: object,
  deadline: AbortSignal,
  hasImages: boolean,
  isCurrent: () => boolean
) {
  const { key, url } = ROUTERS[router];
  const secret = readRouterKey(key);
  if (typeof secret !== "string" || secret === "") {
    throw failureOf("no_key", `${router} needs ${key}`);
  }
  const stalled = new AbortController();
  const timer = setTimeout(() => stalled.abort(), STALL_MS);
  const failure = (e: unknown) => {
    if (deadline.aborted) {
      return failureOf(
        "timed_out",
        `${router}: the call's time ran out on ${host}`
      );
    }
    if (stalled.signal.aborted) {
      return forAnother(
        "stalled",
        `${router}: ${host} sent nothing for ${STALL_MS / MIN} min`
      );
    }
    return e instanceof SyntaxError || e instanceof z.ZodError
      ? failureOf(e.name, `${router}: invalid response`)
      : forAnother("network", `${router}: connection failed`);
  };
  try {
    const payload = JSON.stringify({ ...body, model });
    if (!isCurrent()) {
      recordModelAttempt("openrouter", hasImages, "blocked");
      throw failureOf("model_paused", "Life needs to check this model again.");
    }
    recordModelAttempt(router, hasImages, "attempted");
    const res = await fetch(url, {
      body: payload,
      redirect: "manual",
      headers: {
        authorization: `Bearer ${secret}`,
        "content-type": "application/json",
      },
      method: "POST",
      signal: AbortSignal.any([stalled.signal, deadline]),
      // Bun's 5-minute idle timer is the stall's to decide, chunk by chunk.
      timeout: false,
    }).catch((e: unknown) => {
      throw failure(e);
    });
    if (!(res.ok && res.body)) {
      // The HTTP status decides retry eligibility even if the body is already broken.
      if (res.body) await Promise.allSettled([res.body.cancel()]);
      const message = `${router} ${res.status}`;
      throw res.status >= 500 || res.status === 429
        ? forAnother(`http_${res.status}`, message)
        : failureOf(`http_${res.status}`, message);
    }
    const reply: ChatReply = { text: "" };
    try {
      for await (const data of sseData(res.body)) {
        timer.refresh();
        const chunk = ChatChunk.parse(JSON.parse(data));
        const [choice] = chunk.choices ?? [];
        reply.text += choice?.delta?.content ?? "";
        reply.finish = choice?.finish_reason ?? reply.finish;
        reply.provider = chunk.provider ?? reply.provider;
        reply.usage = chunk.usage ?? reply.usage;
      }
    } catch (e) {
      throw failure(e);
    }
    return reply;
  } finally {
    clearTimeout(timer);
  }
}

/** Why a finished reply is not the JSON every call asks for, or undefined when it is. */
function notJson(router: Router, text: string): string | undefined {
  try {
    extractJson(text);
  } catch {
    return `${router}: not JSON`;
  }
  return undefined;
}

/** A host's reply as a runner's answer: refused when a host not among the routes served it, it stopped without text, or its text is not JSON. */
function answerOf(
  { host, router }: Route,
  reply: ChatReply,
  servedAs = ""
): Answer {
  const u = reply.usage;
  const served = reply.provider ?? "";
  const finish =
    reply.finish === undefined
      ? "cut before it finished"
      : ["stop", "length", "content_filter", "error", "tool_calls"].includes(
            reply.finish
          )
        ? reply.finish
        : "unknown";
  const stopped =
    reply.finish === "stop" && reply.text
      ? undefined
      : `${router}: stopped (${finish})`;
  const names = [host.split("/")[0] ?? "", servedAs];
  const isServedAsAsked =
    served !== "" && names.some((name) => slug(name) === slug(served));
  // The first that applies, by its kind (`Answer.failure`).
  const [failure, refusal] =
    (
      [
        [
          "wrong_host",
          isServedAsAsked
            ? undefined
            : `${router}: served by ${served ? "an unexpected host" : "an unnamed host"}`,
        ],
        ["stopped", stopped],
        ["not_json", notJson(router, reply.text)],
      ] as const
    ).find(([, why]) => typeof why === "string" && why !== "") ?? [];
  return {
    ...(typeof refusal === "string" && refusal !== ""
      ? { failure, refusal }
      : {}),
    fields: {
      costUsd: u?.cost ?? undefined,
      host: isServedAsAsked ? host : "unknown",
      tokens: u && {
        cached: u.prompt_tokens_details?.cached_tokens ?? 0,
        input: u.prompt_tokens,
        output: u.completion_tokens,
      },
    },
    text: reply.text,
  };
}

/** Prefixed model reference expected by the isolated provider admission check. */
export const isolatedModelRefOf = (model: string): string =>
  `openrouter/${model}`;

/** Endpoint and API key for an isolated model turn, if configured. */
export const readIsolatedModelGateway = ():
  | { key: string; url: string }
  | undefined => {
  const { key, url } = ROUTERS.openrouter;
  const secret = readRouterKey(key);
  if (secret === undefined || secret.length === 0) return undefined;
  return { key: secret, url };
};
