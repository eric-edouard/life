import { holder } from "../../core/lock";
import type { LogEvent } from "../../core/log";
import { readDesk } from "../../desk-store/desk-read";
import { agentsNow } from "../agents-now";
import { type Card, firstOf } from "./card";

// The status card "Agents": the desk's helper and its registered agents, read from its store read-only (no matter
// book). Red when the desk is on and a store step failed since its helper started (it parks: `desk-helper.ts`), its
// store unreadable or its helper not running; amber when an agent shows amber.

/** The card at `now`, from the run errors of the last day (`errorsToday`). */
export function deskCard(
  now: number,
  errorsToday: (Pick<LogEvent, "at" | "step"> & { error?: unknown })[] = []
): Card {
  const read = readDesk((db) => agentsNow(db, now), []);
  const helper = holder("desk");
  const failed =
    read.state === "off"
      ? undefined
      : errorsToday.findLast(
          (e) =>
            e.step === "store_step" &&
            helper !== null &&
            Date.parse(e.at) >= helper.since.getTime()
        );
  const agents = read.state === "ok" ? read.value : [];
  const amber = agents.filter((a) => a.amber.length > 0);
  const count = (s: string) => agents.filter((a) => a.status === s).length;
  const active = count("running") + count("waiting");
  return {
    ...firstOf(
      [read.state === "off", { tone: "idle", word: "off" }],
      [failed !== undefined, { tone: "bad", word: "store step failed" }],
      [read.state === "unreadable", { tone: "bad", word: "unreadable" }],
      [!helper, { tone: "bad", word: "not running" }],
      [amber.length > 0, { tone: "warn", word: `${amber.length} amber` }],
      [true, { tone: active > 0 ? "ok" : "idle", word: `${active} active` }]
    ),
    ...(failed && { at: failed.at }),
    group: "outputs",
    headline: failed
      ? String(failed.error)
      : `${active} agent${active === 1 ? "" : "s"} active`,
    id: "agents",
    name: "Agents",
  };
}
