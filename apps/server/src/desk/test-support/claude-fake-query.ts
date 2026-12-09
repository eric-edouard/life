import type { ClaudeSdkDeps } from "../runtimes/claude/claude-sdk-runtime";

// The SDK's own types, through the runtime's: only the runtimes name the SDK (`scripts/imports.test.ts`).
type QueryOf = NonNullable<ClaudeSdkDeps["query"]>;
type Options = NonNullable<Parameters<QueryOf>[0]["options"]>;
type Query = ReturnType<QueryOf>;
type SDKMessage = Query extends AsyncGenerator<infer M> ? M : never;
type SDKUserMessage =
  Exclude<Parameters<QueryOf>[0]["prompt"], string> extends AsyncIterable<
    infer U
  >
    ? U
    : never;

// A made-up Claude Agent SDK `query` for the runtime's tests: streams a fixed turn per prompt, hangs on "[hang]".

/**
 * A turn a steer runs on in (`[steer-on]`): begun, the steer taken from `prompts` after its last tool call, a result, the
 * steer's own run (`init`), its result.
 */
async function emitSteerOn(
  emit: (m: SDKMessage) => void,
  _: SDKUserMessage,
  prompts: AsyncIterator<SDKUserMessage>,
  stats: { seen?: SDKUserMessage[] }
) {
  emit({
    event: {
      delta: { text: "on it", type: "text_delta" },
      type: "content_block_delta",
    },
    parent_tool_use_id: null,
    type: "stream_event",
  } as unknown as SDKMessage);
  stats.seen?.push((await prompts.next()).value);
  const result = (input_tokens: number, output_tokens: number, i: number) =>
    ({
      is_error: false,
      result: "",
      subtype: "success",
      type: "result",
      usage: { cache_read_input_tokens: i, input_tokens, output_tokens },
    }) as unknown as SDKMessage;
  emit(result(10, 1, 0));
  emit({ subtype: "init", type: "system" } as unknown as SDKMessage);
  emit(result(20, 3, 2));
}

/** A turn that fails on its provider (`[fail]`): a rate limit. */
function emitFail(emit: (m: SDKMessage) => void, asked: SDKUserMessage) {
  emit({
    duration_api_ms: 10,
    duration_ms: 10,
    errors: ["rate_limit"],
    is_error: true,
    modelUsage: {},
    num_turns: 1,
    permission_denials: [],
    session_id: asked.session_id,
    stop_reason: "error",
    subtype: "error_during_execution",
    total_cost_usd: 0,
    type: "result",
    usage: {
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      input_tokens: 0,
      output_tokens: 0,
    },
    uuid: "00000000-0000-0000-0000-000000000001",
  } as unknown as SDKMessage);
}

/** The turns played whole by one function, by the mark in the prompt that asks for them. */
const SCRIPTED = { "[fail]": emitFail, "[steer-on]": emitSteerOn };

/** Fake SDK Query that consumes streaming user messages and emits synthetic SDKMessages. */
export function fakeQueryFactory(
  captured: Options[],
  stats: {
    interrupts: number;
    /** Its interrupt never answers, as a Claude that hangs. */
    isInterruptHung?: boolean;
    seen?: SDKUserMessage[];
  } = { interrupts: 0 }
) {
  return (params: {
    options?: Options;
    prompt: string | AsyncIterable<SDKUserMessage>;
  }): Query => {
    if (params.options) {
      captured.push(params.options);
    }
    let closed = false;
    let pendingCancel: (() => void) | undefined;
    const promptIter = (params.prompt as AsyncIterable<SDKUserMessage>)[
      Symbol.asyncIterator
    ]();
    const outQueue: SDKMessage[] = [];
    let outWait: ((r: IteratorResult<SDKMessage>) => void) | undefined;
    const emit = (m: SDKMessage) => {
      if (outWait) {
        const w = outWait;
        outWait = undefined;
        w({ done: false, value: m });
      } else {
        outQueue.push(m);
      }
    };
    const finish = () => {
      closed = true;
      pendingCancel?.();
      outWait?.({ done: true, value: undefined });
      outWait = undefined;
    };

    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: a made-up SDK stream, kept whole to read as one
    (async () => {
      while (!closed) {
        // biome-ignore lint/performance/noAwaitInLoops: sequential streaming prompts
        const next = await promptIter.next();
        if (next.done || closed) {
          break;
        }
        stats.seen?.push(next.value);
        const text = String(next.value.message.content);
        if (text.includes("[hang]")) {
          // Its model step starts, then a subagent's inside it: only the first is the turn's step (`Run.step`).
          for (const [id, parent] of [
            ["msg_top", null],
            ["msg_sub", "tu_sub"],
          ]) {
            emit({
              event: { message: { id }, type: "message_start" },
              parent_tool_use_id: parent,
              session_id: next.value.session_id,
              type: "stream_event",
              uuid: "00000000-0000-0000-0000-000000000004",
            } as unknown as SDKMessage);
          }
          emit({
            event: {
              delta: { text: "starting...", type: "text_delta" },
              type: "content_block_delta",
            },
            parent_tool_use_id: null,
            session_id: next.value.session_id,
            type: "stream_event",
            uuid: "00000000-0000-0000-0000-000000000005",
          } as unknown as SDKMessage);
          await new Promise<void>((resolve) => {
            pendingCancel = resolve;
          });
          pendingCancel = undefined;
          if (!closed) {
            emit({
              duration_api_ms: 10,
              duration_ms: 10,
              is_error: false,
              modelUsage: {},
              num_turns: 1,
              permission_denials: [],
              result: "",
              session_id: next.value.session_id,
              stop_reason: "interrupted",
              subtype: "success",
              total_cost_usd: 0,
              type: "result",
              usage: {
                cache_creation_input_tokens: 0,
                cache_read_input_tokens: 0,
                input_tokens: 0,
                output_tokens: 0,
              },
              uuid: "00000000-0000-0000-0000-000000000006",
            } as unknown as SDKMessage);
          }
          continue;
        }
        const scripted = Object.entries(SCRIPTED).find(([k]) =>
          text.includes(k)
        )?.[1];
        if (scripted) {
          await scripted(emit, next.value, promptIter, stats);
          continue;
        }
        if (text.includes("[exit]")) {
          // One answer, then Claude exits before its result.
          emit({
            message: {
              content: [{ text: "half", type: "text" }],
              id: "msg_exit",
              usage: { input_tokens: 40, output_tokens: 7 },
            },
            parent_tool_use_id: null,
            type: "assistant",
          } as unknown as SDKMessage);
          break;
        }
        if (text.includes("[wrong]")) {
          // Read called wrong five times, then the model runs on until interrupted; it ends "success".
          for (let i = 0; i < 5; i += 1) {
            emit({
              event: {
                content_block: {
                  id: `tu_w${i}`,
                  name: "Read",
                  type: "tool_use",
                },
                type: "content_block_start",
              },
              parent_tool_use_id: null,
              type: "stream_event",
            } as unknown as SDKMessage);
            emit({
              message: {
                content: [
                  {
                    content:
                      "<tool_use_error>InputValidationError: Read failed due to the following issue:\nThe required parameter `file_path` is missing</tool_use_error>",
                    is_error: true,
                    tool_use_id: `tu_w${i}`,
                    type: "tool_result",
                  },
                ],
              },
              parent_tool_use_id: null,
              type: "user",
            } as unknown as SDKMessage);
          }
          await new Promise<void>((resolve) => {
            pendingCancel = resolve;
          });
          emit({
            is_error: false,
            result: "",
            subtype: "success",
            type: "result",
          } as unknown as SDKMessage);
          continue;
        }
        if (text.includes("[tool]")) {
          emit({
            event: {
              content_block: {
                id: "tu_1",
                input: {},
                name: "mcp__life_connector__search",
                type: "tool_use",
              },
              type: "content_block_start",
            },
            parent_tool_use_id: null,
            session_id: next.value.session_id,
            type: "stream_event",
            uuid: "00000000-0000-0000-0000-000000000007",
          } as unknown as SDKMessage);
          emit({
            message: {
              content: [
                {
                  id: "tu_1",
                  input: { query: "coffee" },
                  name: "mcp__life_connector__search",
                  type: "tool_use",
                },
              ],
              usage: {
                cache_creation_input_tokens: 0,
                cache_read_input_tokens: 0,
                input_tokens: 10,
                output_tokens: 5,
              },
            },
            parent_tool_use_id: null,
            session_id: next.value.session_id,
            type: "assistant",
            uuid: "00000000-0000-0000-0000-000000000008",
          } as unknown as SDKMessage);
          emit({
            message: {
              content: [
                {
                  is_error: false,
                  tool_use_id: "tu_1",
                  type: "tool_result",
                },
              ],
            },
            parent_tool_use_id: null,
            session_id: next.value.session_id,
            type: "user",
            uuid: "00000000-0000-0000-0000-000000000009",
          } as unknown as SDKMessage);
          emit({
            duration_api_ms: 10,
            duration_ms: 10,
            is_error: false,
            modelUsage: {},
            num_turns: 1,
            permission_denials: [],
            result: "done",
            session_id: next.value.session_id,
            stop_reason: "end_turn",
            subtype: "success",
            total_cost_usd: 0,
            type: "result",
            usage: {
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
              input_tokens: 10,
              output_tokens: 5,
            },
            uuid: "00000000-0000-0000-0000-000000000010",
          } as unknown as SDKMessage);
          continue;
        }
        // `/compact` compacts, as Claude Code does, unless slash commands are off (`disable-slash-commands`).
        if (
          text === "/compact" &&
          !("disable-slash-commands" in (params.options?.extraArgs ?? {}))
        ) {
          emit({
            compact_metadata: { pre_tokens: 80_000, trigger: "manual" },
            session_id: next.value.session_id,
            subtype: "compact_boundary",
            type: "system",
            uuid: "00000000-0000-0000-0000-000000000005",
          } as unknown as SDKMessage);
        }
        emit({
          event: {
            delta: { text: `echo:${text}`, type: "text_delta" },
            type: "content_block_delta",
          },
          parent_tool_use_id: null,
          session_id: next.value.session_id,
          type: "stream_event",
          uuid: "00000000-0000-0000-0000-000000000002",
        } as unknown as SDKMessage);
        emit({
          message: {
            content: [{ text: `echo:${text}`, type: "text" }],
            usage: {
              cache_creation_input_tokens: 5,
              cache_read_input_tokens: 20,
              input_tokens: 100,
              output_tokens: 10,
            },
          },
          parent_tool_use_id: null,
          session_id: next.value.session_id,
          type: "assistant",
          uuid: "00000000-0000-0000-0000-000000000003",
        } as unknown as SDKMessage);
        emit({
          duration_api_ms: 10,
          duration_ms: 10,
          is_error: false,
          modelUsage: {},
          num_turns: 1,
          permission_denials: [],
          result: `echo:${text}`,
          session_id: next.value.session_id,
          stop_reason: "end_turn",
          subtype: "success",
          total_cost_usd: 0,
          type: "result",
          usage: {
            cache_creation_input_tokens: 5,
            cache_read_input_tokens: 20,
            input_tokens: 100,
            output_tokens: 10,
          },
          uuid: "00000000-0000-0000-0000-000000000004",
        } as unknown as SDKMessage);
      }
      finish();
    })();

    return {
      [Symbol.asyncIterator]() {
        return {
          next() {
            const m = outQueue.shift();
            if (m) {
              return Promise.resolve({ done: false, value: m });
            }
            if (closed) {
              return Promise.resolve({ done: true, value: undefined });
            }
            return new Promise((resolve) => {
              outWait = resolve;
            });
          },
        };
      },
      close() {
        finish();
      },
      initializationResult: () =>
        Promise.resolve({ mcp_servers_applied: true } as never),
      interrupt: () => {
        stats.interrupts += 1;
        if (stats.isInterruptHung) {
          return new Promise(() => undefined);
        }
        pendingCancel?.();
        return Promise.resolve(undefined);
      },
    } as unknown as Query;
  };
}
