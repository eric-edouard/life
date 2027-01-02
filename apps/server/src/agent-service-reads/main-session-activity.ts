import { readAgentServiceStore } from "./agent-service-read";
import { agentInRole } from "./assignment-reads";

/** Whether the standing `main` agent currently has an unfinished turn, and its current session id. */
export function readMainSessionActivity(): {
  isRunning: boolean;
  sessionId: string | null;
} {
  const mainRead = readAgentServiceStore<{
    isRunning: boolean;
    sessionId: string | null;
  }>(
    (db) => {
      const standing = agentInRole(db, "main");
      const isRunning =
        standing !== null &&
        db
          .query<{ n: number }, [string]>(
            "select 1 as n from turn where agent_id = ? and ended_at is null limit 1"
          )
          .get(standing.id) !== null;
      return { isRunning, sessionId: standing?.session ?? null };
    },
    { isRunning: false, sessionId: null }
  );
  return mainRead.state === "ok"
    ? mainRead.value
    : { isRunning: false, sessionId: null };
}
