# A short subject above the composer

Approved 21 Dec. Bump the live agent-service-brief.v17 to v18 for workers only, request a short specific subject in the first assistant text alongside normal work, e.g. <subject>Bike repair</subject>. Never add a model call, task, or standalone turn to name it. The main conversation and other roles stay unchanged.

Use T3's existing worker update listener. Read only a complete, bounded leading tag from streamed assistant words. Treat it solely as display text. Store as the turn's current activity in turn_plan with zero tasks until a real task list takes over. Never overwrite a real plan with a subject. Same best-effort write and per-turn isolation. No storage change, new tool, or model. The phone already shows a short doing and falls back to a compact excerpt if a model omits the label or before it arrives.

Check split and malformed text, no fake progress, later steps, next turn, actual worker brief and main-session exclusion, synthetic prompt cases and Kit. No task creation for short turns, removing the earlier tool latency concern.
