import { z } from "zod";

import { agentOf } from "../../agent-service-reads/agent-service-read";
import { isIsolatedThreadOfKind } from "../../agent-service-reads/t3-thread-class";
import { notDone } from "../../core/refused";
import { same } from "../../core/secret";
import { AGENT_TOOL_PORT } from "../../host/connector/connector-http";
import { recordIsolatedModelAttempt } from "../../models/ai-privacy";
import {
  isolatedModelRefOf,
  readIsolatedModel,
  readIsolatedModelGateway,
} from "../../models/runtime-auth";
import { activeTurnOf } from "../agent-turns/active-turns";
import { isolatedAccessOf } from "../runtimes/isolated-access";
import type { AgentService } from "../store/agent-service-writes";
import { authenticateAgentRequest } from "./agent-tool-server";
import { isolatedToolsOf } from "./isolated-tools";
import { agentToolRoleOf } from "./registered-agent-tool";

const tool = z.strictObject({
  type: z.literal("function"),
  function: z.looseObject({ name: z.string() }),
});
const chat = z.strictObject({
  model: z.string(),
  messages: z.array(z.looseObject({ role: z.string() })).min(1),
  stream: z.literal(true),
  stream_options: z.strictObject({ include_usage: z.literal(true) }).optional(),
  store: z.literal(false).optional(),
  max_tokens: z.number().optional(),
  max_completion_tokens: z.number().optional(),
  temperature: z.number().optional(),
  tools: z.array(tool).optional(),
  tool_choice: z.union([tool, z.enum(["auto", "none", "required"])]).optional(),
  reasoning: z.record(z.string(), z.unknown()).optional(),
  reasoning_effort: z.string().optional(),
});
const request = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("admit"), model: z.string() }),
  z.strictObject({ operation: z.literal("list") }),
  z.strictObject({
    operation: z.literal("call"),
    name: z.string().max(128),
    arguments: z.record(z.string(), z.unknown()),
  }),
  z.strictObject({ operation: z.literal("chat"), body: chat }),
]);
const denied = () => new Response(null, { status: 403 });

export async function isolatedProviderRequest(
  service: AgentService,
  path: string,
  search: string,
  req: Request,
  limit: (bytes: number) => Promise<Request | Response>
) {
  const { db } = service;
  const access = isolatedAccessOf(db, path);
  if (
    !access ||
    search !== "" ||
    req.method !== "POST" ||
    req.headers.get("host") !== `127.0.0.1:${AGENT_TOOL_PORT}` ||
    req.headers.has("origin") ||
    req.headers.has("x-t3-child-thread") ||
    !same(req.headers.get("authorization") ?? "", `Bearer ${access.bearer}`)
  )
    return denied();
  const { grant, controller, model } = access;
  const signal = AbortSignal.any([controller.signal, req.signal]);
  const retire = () => controller.abort();
  const refuse = () => {
    retire();
    return denied();
  };
  const live = () => {
    const active = activeTurnOf(db, grant.turnId);
    if (
      controller.signal.aborted ||
      !access.isCurrent() ||
      !active ||
      active.isToolAccessClosed === true
    )
      return false;
    const auth = authenticateAgentRequest(service, grant.agentId, grant.key);
    if (!auth.ok || auth.grant !== grant) return false;
    const role = agentToolRoleOf(agentOf(db, grant.agentId), grant.power);
    const kind = grant.power === "reads" ? "reads" : role;
    return (
      (kind === "main" || kind === "worker" || kind === "reads") &&
      (role === "main" || role === "worker" || role === "reader") &&
      path.startsWith("/isolated/") &&
      isIsolatedThreadOfKind(path.slice("/isolated/".length), kind)
    );
  };
  if (access.busy) return refuse();
  access.busy = true;
  req.signal.addEventListener("abort", retire, { once: true });
  const release = () => {
    req.signal.removeEventListener("abort", retire);
    access.busy = false;
  };
  try {
    if (!live()) return refuse();
    const pin = access.route;
    const checked = await limit(pin ? 8 * 1024 * 1024 + 4096 : 4096);
    if (checked instanceof Response) {
      retire();
      return checked;
    }
    const input = request.parse(await checked.json());
    if (input.operation === "list" || input.operation === "call") {
      if (!pin || !live() || signal.aborted) return refuse();
      if (input.operation === "list") {
        if (access.tools) return refuse();
        access.tools = isolatedToolsOf(service, grant, live);
      }
      if (!access.tools) return refuse();
      const result = await access.tools(input);
      if (!live() || req.signal.aborted) return refuse();
      release();
      return Response.json(result);
    }
    if (
      !live() ||
      signal.aborted ||
      (input.operation === "admit"
        ? pin !== undefined || input.model !== isolatedModelRefOf(model)
        : !pin || input.body.model !== model)
    )
      return refuse();
    const route = await readIsolatedModel(model, pin?.host);
    const gateway = readIsolatedModelGateway();
    if (!gateway || !route || !route.isCurrent() || !live()) {
      recordIsolatedModelAttempt(false, "blocked");
      return refuse();
    }
    const { key: secret, url } = gateway;
    const { host } = route;
    if (input.operation === "admit") {
      access.route = { host, zdr: route.provider.zdr === true };
      release();
      return Response.json({
        model,
        api: "openai-completions",
        metadata: route.metadata,
      });
    }
    if (!pin || host !== pin.host || (pin.zdr && route.provider.zdr !== true))
      return refuse();
    const body = JSON.stringify({ ...input.body, provider: route.provider });
    const images = input.body.messages.some(
      (m) =>
        Array.isArray(m.content) &&
        m.content.some(
          (part: unknown) =>
            typeof part === "object" &&
            part !== null &&
            "type" in part &&
            part.type === "image_url"
        )
    );
    if (!live() || !route.isCurrent()) return refuse();
    // Privacy: selected OpenRouter host sees this turn's messages and tools under the owner's route consent. Stop revokes access.
    recordIsolatedModelAttempt(images, "attempted");
    const upstream = await fetch(url, {
      body,
      redirect: "manual",
      headers: {
        authorization: `Bearer ${secret}`,
        "content-type": "application/json",
      },
      method: "POST",
      signal,
    });
    if (
      !live() ||
      upstream.status !== 200 ||
      !upstream.body ||
      upstream.headers.get("content-type")?.split(";")[0]?.trim() !==
        "text/event-stream"
    ) {
      retire();
      await upstream.body?.cancel();
      return denied();
    }
    const reader = upstream.body.getReader();
    return new Response(
      new ReadableStream<Uint8Array>({
        async pull(stream) {
          try {
            const chunk = await reader.read();
            if (!live()) throw notDone("Inactive agent grant");
            if (chunk.done) {
              release();
              stream.close();
            } else stream.enqueue(chunk.value);
          } catch {
            retire();
            stream.error(new Error("Agent response interrupted"));
          }
        },
        async cancel() {
          retire();
          await reader.cancel();
        },
      }),
      { headers: { "content-type": "text/event-stream" } }
    );
  } catch {
    return refuse();
  }
}
