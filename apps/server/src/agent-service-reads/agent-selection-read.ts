import type { Database } from "bun:sqlite";

import type { AgentRole } from "../core/agent-role";
import type { AgentSelection, SelectionOption } from "../core/model-selection";
import { optionsOf, selectionKeyOf } from "../core/model-selection";
import { settings } from "../core/settings";
import { scopeSelectionOf } from "../memory/matters/matter-scope";
import type { AgentChange } from "../records/registered-agent";
import { builtInOf, withReasoningOf } from "./agent-choices";

type AgentSelectionRow = {
  model: string | null;
  options: string | null;
  role: AgentRole | null;
  runtime: string;
};

/** A built-in default as a setting reads (`model`, not the constant's `modelId`). */
const selectionOfBuiltIn = (b: ReturnType<typeof builtInOf>) =>
  b && { instanceId: b.instanceId, model: b.modelId, options: b.options };

/** A setup tap binds only T3's primary instance (its driver id). Never search across providers after that tap. */
function settingOf(role?: AgentRole | null) {
  const service = settings().agentService;
  const explicit =
    (role === "main" ? service?.roleSelections?.main : undefined) ??
    service?.defaultSelection;
  if (explicit) return explicit;
  const provider = service?.setupProvider;
  if (!provider) return selectionOfBuiltIn(builtInOf());
  return provider === "none"
    ? undefined
    : {
        instanceId: provider,
        model: undefined,
        options: undefined,
        setupProvider: provider,
      };
}

type NamedSelection = {
  instanceId: string;
  model?: string | undefined;
  options?: SelectionOption[] | undefined;
};

function resolvedModelAndOptionsOf(
  c: Pick<AgentChange, "model" | "options">,
  instanceId: string,
  named: NamedSelection[]
): { model: string | null; options?: SelectionOption[] } {
  const own = settings().agentService?.instanceDefaults?.[instanceId];
  const model =
    c.model ??
    named.find((n) => typeof n.model === "string")?.model ??
    own?.model;
  const builtIn = model === undefined ? builtInOf(instanceId) : undefined;
  const options =
    c.options ??
    named.find((n) => n.options !== undefined)?.options ??
    own?.options ??
    builtIn?.options;
  return {
    model: model ?? builtIn?.modelId ?? null,
    ...(options ? { options } : {}),
  };
}

function setupProviderFor(
  set: ReturnType<typeof settingOf>,
  scoped: ReturnType<typeof scopeSelectionOf>,
  instanceId: string
) {
  return set &&
    "setupProvider" in set &&
    !scoped &&
    set.instanceId === instanceId
    ? { setupProvider: set.setupProvider }
    : {};
}

function selectionForInstance(
  instanceId: string,
  c: Pick<AgentChange, "model" | "options">,
  scoped: ReturnType<typeof scopeSelectionOf>,
  set: ReturnType<typeof settingOf>
): AgentSelection {
  const named: NamedSelection[] = [scoped, set].filter(
    (n): n is NonNullable<typeof n> =>
      n !== undefined && n.instanceId === instanceId
  );
  return {
    instanceId,
    ...setupProviderFor(set, scoped, instanceId),
    ...resolvedModelAndOptionsOf(c, instanceId, named),
  };
}

/**
 * What a start or a turn runs on: the instance it names (`runtime`), else its matter's scope's choice
 * (`scopeSelectionOf` over `scope`), else its role's setting, else the default, else his built-in default; none when
 * nothing is set or listed. Its model and options: its own, else its scope's choice on the same instance, else the
 * role's or default setting's on it, else his `instanceDefaults` for it, else his built-in default for it.
 */
export function selectionOf(
  c: Pick<AgentChange, "model" | "options" | "runtime"> & {
    role?: AgentRole | null;
    scope?: readonly string[];
  }
): AgentSelection | undefined {
  const scoped = scopeSelectionOf(c.scope ?? []);
  const set = settingOf(c.role);
  const instanceId = c.runtime ?? scoped?.instanceId ?? set?.instanceId;
  if (instanceId === undefined || instanceId === "") {
    return undefined;
  }
  return selectionForInstance(instanceId, c, scoped, set);
}

/** The T3 instance a start runs on (`selectionOf`); none when nothing is set. */
export const runtimeOf = (
  c: Pick<AgentChange, "runtime"> & {
    role?: AgentRole | null;
    scope?: readonly string[];
  }
) => selectionOf(c)?.instanceId;

/** What agent `a` runs on for work in `scope` (`selectionOf`): its instance, its own model and options, else what its scope's choice, its role's or the default setting names on that instance, else his `instanceDefaults` for it, else his built-in default, else the instance's default. */
export function agentSelectionOf(
  a: AgentSelectionRow,
  scope?: readonly string[]
): AgentSelection {
  return selectionForInstance(
    a.runtime,
    { model: a.model ?? undefined, options: optionsOf(a.options) },
    scopeSelectionOf(scope ?? []),
    settingOf(a.role)
  );
}

/** The reasoning the main session runs at when nothing he set names one (`withReasoningOf`): his default, medium. */
const MAIN_REASONING = "medium";

/**
 * Whether standing main agent `agent` (`id`, `runtime`) is currently held on `runtime` by a completed explicit
 * `hand_over` recorded at or after the current configured selection `desired` was last seen in `role_runtime_seen`.
 * Once the configured selection changes, this returns false so a new pending or failed switch is never masked by an
 * older handover.
 */
export function isActiveMainHandOver(
  db: Database,
  agent: { id: string; runtime: string },
  desired: AgentSelection | undefined = selectionOf({ role: "main" })
): boolean {
  const desiredKey = desired ? selectionKeyOf(desired) : "none";
  return (
    db
      .query<{ found: number }, [string, string, string]>(
        `select 1 as found from move m join role_runtime_seen r on r.role = 'main'
     where m.agent_id = ? and m.assignment_id is null and m.to_runtime = ?
     and r.runtime = ? and m.asked_at >= r.seen_at and m.ask not like 'setting:%'
     and m.moved_at is not null and m.failed is null limit 1`
      )
      .get(agent.id, agent.runtime, desiredKey) !== null
  );
}

/**
 * What a turn of agent `a` on work in `scope` runs on: its selection (`agentSelectionOf`), the main session at his
 * default `medium` reasoning when nothing he set names one and T3 offers it (case main-session-quick). Shown as it runs.
 */
export function runSelectionOf(
  a: AgentSelectionRow,
  scope?: readonly string[],
  standing?: { db: Database; id: string }
): AgentSelection {
  const own = agentSelectionOf(a, scope);
  if (a.role !== "main") return own;
  // A previous main session may still stand while a setup change waits for sign-in.
  const service = settings().agentService;
  if (
    service?.setupProvider &&
    !service.defaultSelection &&
    !service.roleSelections?.main
  ) {
    // An explicit switch after this setting took effect wins. Never mistake the previous
    // session, a pending switch or a rolled-back move for a new account choice.
    const isSwitched =
      standing !== undefined &&
      a.runtime !== service.setupProvider &&
      isActiveMainHandOver(standing.db, {
        id: standing.id,
        runtime: a.runtime,
      });
    if (!isSwitched) {
      own.setupProvider = service.setupProvider;
    }
  }
  return withReasoningOf(own, MAIN_REASONING);
}

/** What a turn of agent `a` on work in `scope` runs on, as the price table names it (`core/prices.ts`): `<instance>:<model>`, `default` for the instance's own. */
export const turnModelOf = (a: AgentSelectionRow, scope?: readonly string[]) =>
  `${a.runtime}:${agentSelectionOf(a, scope).model ?? "default"}`;
