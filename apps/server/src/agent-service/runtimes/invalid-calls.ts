// The invalid-call stop, on every runtime (after Nod's `toolProgress`): a turn stops once one tool was called wrong
// `FAILED_CALLS_STOP` times with no success of it between. Each runtime feeds it its own results (pi's
// `tool_execution_end`, Claude's `tool_result` blocks, Codex's tool items) and stops its turn its own way.

/** A turn stops once one tool was called wrong this many times with no success between. */
const FAILED_CALLS_STOP = 5;

/**
 * A runtime's refusal of a call it could not make: an unknown tool, arguments that don't parse or fit its schema (pi's,
 * Nod's `invalidToolCall`; Claude's `InputValidationError` and "No such tool available"; an MCP server's "Input
 * validation error", as Codex and Claude hand it on). Only these count: a command that exits non-zero, a refusal of
 * the send guard or the spending stop is an answer the agent can act on, never a loop.
 */
const INVALID_CALL =
  /^(?:<tool_use_error>)?(?:MCP error -?\d+: )?(?:Input validation error: )?(?:InputValidationError: |(?:Error: )?No such tool available|Validation failed for tool |Invalid (?:arguments for tool |[\w ]+ (?:input[.:]|arguments(?: at|[.:])))|Tool \S+ not found)/;

/**
 * One turn's count of invalid calls by tool: each call's end heard, a success clears its tool's count, an invalid call
 * adds one. Why the turn stops once a tool reaches `FAILED_CALLS_STOP`; none before.
 */
export function invalidCallsOf() {
  const failed = new Map<string, number>();
  return (tool: string, isError: boolean, text: string) => {
    if (!isError) {
      failed.delete(tool);
      return;
    }
    if (!INVALID_CALL.test(text)) {
      return;
    }
    const n = (failed.get(tool) ?? 0) + 1;
    failed.set(tool, n);
    return n >= FAILED_CALLS_STOP
      ? `${tool} was called wrong ${n} times`
      : undefined;
  };
}
