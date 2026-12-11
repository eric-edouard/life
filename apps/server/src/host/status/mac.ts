import { holder, SERVICES } from "../../core/lock";

// The archive and the watcher on the Mac Life runs on, as the status snapshot's capture cards read them. Read-only.

/** The archive and the watcher, whoever runs them: who holds each one's lock (`hold`, lock.ts). */
export function macState() {
  return {
    services: SERVICES.map((name) => ({
      name,
      running: !!holder(name),
    })),
  };
}
