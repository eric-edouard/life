import { z } from "zod";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { agentOf } from "../../agent-service-reads/agent-service-read";
import { notDone } from "../../core/refused";
import {
  publicPagePathOf,
  readArtifactCapabilities,
  readPublicPageOrigin,
} from "../../host/outputs/artifact-context";
import {
  publishArtifact,
  takeDownArtifact,
} from "../../host/outputs/artifact-publication";
import { ArtifactRejectedError } from "../../host/outputs/artifact-render";
import {
  recordDesignSkillOffer,
  saveArtifactDraft,
  updateArtifactPreferences,
} from "../../host/outputs/artifact-store";
import { folded, locate } from "../../memory/units/quote-check";
import {
  ArtifactDraftInput,
  ArtifactId,
  ArtifactRevisionId,
  artifactPreferencesPatchShape,
} from "../../wire/artifact-wire";
import { readForwardedOwnerAsk } from "../assignments/forwarded-ask";
import { turnsIn } from "../main-session/main-session-turn-state";
import { activeTurnCredentialOf } from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import type { RegisteredAgentTool } from "./registered-agent-tool";
import { registeredAgentTool } from "./registered-agent-tool";

// Agent tools for artifacts: draft one, publish it at the owner's own web address, take it down, read and change the
// defaults. Agents supply content without starting servers, browsers or installers. Publishing needs the owner's own
// request (`requireOwnerRequest`), so nothing a stranger wrote can put a page online.

const escapeMarkdownLabel = (raw: string): string =>
  raw.replaceAll("[", "\\[").replaceAll("]", "\\]");

const UpdatePreferencesInput = z.strictObject({
  ...artifactPreferencesPatchShape,
  said: z.string().trim().min(1).max(8000).optional(),
});

/** Matches an owner quote strictly against the active current turn's words (exact whole ask or folded >=8-char quote). */
function hasCurrentTurnQuote(
  words: readonly { text: string }[],
  said: string | undefined
): boolean {
  const quote = said?.trim();
  if (quote === undefined || quote === "") {
    return false;
  }
  const wanted = folded(quote).out.trim();
  if (wanted === "") {
    return false;
  }
  return words.some(
    (w) =>
      folded(w.text).out.trim() === wanted || locate(quote, [w.text]) !== null
  );
}

function requireFullMainTurn(
  agentService: AgentService,
  turn: { id: number } | null | undefined
) {
  const active = turn ? turnsIn(agentService.db).get(turn.id) : undefined;
  const grant =
    turn === undefined || turn === null
      ? undefined
      : activeTurnCredentialOf(agentService.db, turn.id);
  if (
    !active ||
    active.isStopped === true ||
    active.isTap ||
    grant?.power !== "full"
  ) {
    throw notDone(
      "Only an active full main turn of the owner's words can do this."
    );
  }
  return active;
}

const OwnerRequestInput = {
  ask: z.string().min(1).max(200).optional(),
  said: z.string().trim().min(1).max(8000).optional(),
};

/**
 * Refuses unless the owner asked: the main session quotes his words of this turn (`said`); a worker names an ask handed
 * to it from his thread (`ask`). A told ask without a thread entry is a tapped Start, whose words are Life's goal text.
 */
function requireOwnerRequest(
  agentService: AgentService,
  s: AssignmentRow,
  turn: { id: number } | null | undefined,
  { ask, said }: { ask?: string; said?: string }
): void {
  if (agentOf(agentService.db, s.agent_id)?.role === "main") {
    const active = requireFullMainTurn(agentService, turn);
    if (!hasCurrentTurnQuote(active.words, said)) {
      throw notDone(
        "Quote in `said` the owner's words of this turn that ask for it."
      );
    }
    return;
  }
  requireFullTurn(agentService, turn);
  if (
    ask === undefined ||
    readForwardedOwnerAsk(agentService, s, ask).entry === undefined
  ) {
    throw notDone(
      "Name in `ask` the ask of the owner's that was handed to you (`read_forwarded_owner_ask`) and asks for it. Without one, return the private preview."
    );
  }
}

function requireFullTurn(
  agentService: AgentService,
  turn: { id: number } | null | undefined
): void {
  if (
    !turn ||
    activeTurnCredentialOf(agentService.db, turn.id)?.power !== "full"
  ) {
    throw notDone("Only an active full turn can do this.");
  }
}

const REACH_MS = 10_000;

/** Whether `url` answers from outside with the very revision just published. */
const isReachable = async (url: string, digest: string): Promise<boolean> => {
  try {
    const res = await fetch(url, {
      method: "HEAD",
      redirect: "error",
      signal: AbortSignal.timeout(REACH_MS),
    });
    return res.ok && res.headers.get("x-life-artifact-digest") === digest;
  } catch {
    return false;
  }
};

async function runPublishArtifact({
  artifactId,
  revisionId,
}: {
  artifactId: string;
  revisionId?: string;
}) {
  const origin = readPublicPageOrigin();
  if (origin === null) {
    throw notDone(
      "This computer has no public web address on yet (Settings, web address and connector). Return the private preview."
    );
  }
  const shown = publishArtifact(artifactId, revisionId);
  if (!shown) {
    throw notDone("No such artifact draft or revision.");
  }
  const url = `${origin}${publicPagePathOf(shown.token)}`;
  return {
    isReachable: await isReachable(url, shown.digest),
    revisionId: shown.revisionId,
    url,
  };
}

function recordNarrowDesignSkillOffer(
  offer: NonNullable<z.infer<typeof UpdatePreferencesInput>["designSkillOffer"]>
) {
  if (!readArtifactCapabilities().designSkills.shouldOfferFrontendDesign) {
    throw notDone(
      "A one-time frontend-design offer is not eligible now (already decided, installed, disabled, replaced or opted out)."
    );
  }
  const { status: _status, ...offerDetails } = offer;
  const recorded = recordDesignSkillOffer(offerDetails);
  if (!recorded.ok) {
    throw notDone(
      `Design skill offer was already recorded (${recorded.preferences.designSkillOffer.status}).`
    );
  }
  return { preferences: recorded.preferences };
}

function runUpdateArtifactPreferences(
  agentService: AgentService,
  { said, ...patch }: z.infer<typeof UpdatePreferencesInput>,
  turn: { id: number } | null | undefined
) {
  const active = requireFullMainTurn(agentService, turn);
  const definedKeys = Object.entries<unknown>(patch)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key);
  if (definedKeys.length === 0) {
    throw notDone("Provide at least one artifact preference change to save.");
  }
  if (patch.resetDesignSkill === true && patch.designSkill !== undefined) {
    throw notDone("Cannot combine resetDesignSkill with designSkill.");
  }

  // Narrow exception: an authorized full main turn may record a one-time `offered` state alone without
  // requiring a fictitious owner quote, only while an offer is genuinely eligible (`unoffered` and no
  // installed/disabled/replaced/opted-out design skill).
  const isNarrowOfferRecord =
    definedKeys.length === 1 &&
    definedKeys[0] === "designSkillOffer" &&
    patch.designSkillOffer?.status === "offered";
  if (isNarrowOfferRecord && patch.designSkillOffer) {
    return recordNarrowDesignSkillOffer(patch.designSkillOffer);
  }
  if (patch.designSkillOffer?.status === "offered") {
    throw notDone(
      "Record a one-time designSkillOffer `offered` status on its own without combining standing preference changes."
    );
  }
  if (!hasCurrentTurnQuote(active.words, said)) {
    throw notDone(
      "Quote the owner's standing preference change from the current turn."
    );
  }
  return { preferences: updateArtifactPreferences(patch) };
}

/** Narrow artifact tools exposed on the agent tool server (never on the external connector). */
export function artifactToolsOf(
  agentService: AgentService
): RegisteredAgentTool<z.ZodObject>[] {
  return [
    registeredAgentTool({
      access: "read",
      allowedAgentRoles: ["main", "worker"],
      input: z.strictObject({}),
      isData: true,
      name: "read_artifact_context",
      run: () => ({ ...readArtifactCapabilities() }),
      says: [
        "Read artifact defaults, skills, drafts, what is public now and `pinnedFrontendDesignSource` before `create_artifact_draft`. Style offline first; install pinned skill via agent workflow only after approval (verify both files/scope, no overwrite).",
        [
          "Pure read: never installs skills, contacts the network or mutates state.",
          "Returns effective style defaults (`useLifeTheme`, `footer`, `themeSwitch`, `designSkill`), native design skills discovered across `CODEX_HOME/skills`, `~/.codex/skills`, `CLAUDE_CONFIG_DIR/skills`, `~/.claude/skills` and `~/.agents/skills` (respecting disabled, removed and replacement skills), `preferredAvailable`, `shouldOfferFrontendDesign`, `pinnedFrontendDesignSource` (always returned as verified reference metadata, independent of offer eligibility), `offerState`, `recentDrafts`, and `published`: every public page with its `url` and the revision it shows (`url` null: the address or the connector is off). `transport.webAddress` with `connectorOn` is where pages are published.",
          "Prefer `preferredAvailable` when active for visual work, respecting local edits and replacements. Never block or delay offline artifact creation when no design skill is installed, offline or read-only: create immediately with built-in styling.",
          "Only on a relevant full main turn when `shouldOfferFrontendDesign` is true, optionally offer a one-time trusted install of `pinnedFrontendDesignSource` without interrupting creation.",
          "Identify the reviewed source, version and install scope before downloading, install via the existing agent workflow only after explicit owner approval (including on a later approval turn), verify both `SKILL.md` and `LICENSE.txt` SHA-256 integrity and license, never overwrite an existing skill, send no owner or artifact data in install requests, and record the offer once so ignored offers, refusal or later removal never nag or auto-reinstall.",
        ].join(" "),
      ],
    }),
    registeredAgentTool({
      access: "write",
      allowedAgentRoles: ["main", "worker"],
      input: ArtifactDraftInput,
      name: "create_artifact_draft",
      run: (args, _, turn) => {
        requireFullTurn(agentService, turn);
        try {
          const { manifest, previewRef } = saveArtifactDraft(args, {
            createdBy: "agent",
          });
          return {
            artifactId: manifest.artifactId,
            bytes: manifest.bytes,
            digest: manifest.digest,
            documentDigest: manifest.documentDigest,
            format: manifest.format,
            previewLink: `[${escapeMarkdownLabel(manifest.title)}](life:${previewRef})`,
            previewRef,
            revisionId: manifest.revisionId,
            style: manifest.style,
            warnings: manifest.warnings,
            wrapperDigest: manifest.wrapperDigest,
          };
        } catch (error) {
          if (error instanceof ArtifactRejectedError) {
            throw notDone(`${error.code}: ${error.message}`);
          }
          throw error;
        }
      },
      says: [
        "Store a private `markdown`/`html` draft (`life:artifact:<id>/<rev>`), then `publish_artifact` when the owner asked for a page. Call `read_artifact_context` first; style offline immediately, never wait on installs (approved pinned skill installs verify both files/scope, no overwrite).",
        [
          "Call `read_artifact_context` first to honor standing preferences (`useLifeTheme`, `footer`, `themeSwitch`) and any active installed design skill (`preferredAvailable`). Pass `style` only for one-off overrides without changing standing defaults.",
          "Never delay offline creation waiting for a design skill: built-in Life or neutral styling works immediately offline with safe inline SVG and readable diagram fallbacks.",
          "`html` runs your own inline scripts, canvas and Web Audio: games, calculators and charts all work. It is one self-contained page: nothing loads from the network (scripts, fonts, images, fetch), and it can't save anything between visits (no storage, cookies, forms or alert dialogs). Put scripts and styles inline and pass images in `assets`, used by their `path` in `<img src>`. `warnings` names each thing that will not load: fix it and draft again with the same `artifactId`.",
          "`markdown` is for reports: links work, scripts do not run.",
          "Use the project's own brand when the page is for one of his projects: turn off `useLifeTheme` in `style`.",
          "`previewLink` opens it privately on the owner's phone.",
        ].join(" "),
      ],
    }),
    registeredAgentTool({
      access: "write",
      allowedAgentRoles: ["main", "worker"],
      input: z.strictObject({
        artifactId: ArtifactId,
        revisionId: ArtifactRevisionId.optional(),
        ...OwnerRequestInput,
      }),
      name: "publish_artifact",
      run: async ({ artifactId, revisionId, ...request }, s, turn) => {
        requireOwnerRequest(agentService, s, turn, request);
        return await runPublishArtifact({ artifactId, revisionId });
      },
      says: [
        "Put an artifact online at the owner's own web address and get its public link. The owner asking for a page, game or report is the OK. Private details in it: show the preview and ask first.",
        [
          "Anyone with the link can open the page. The owner's request is needed: the main session quotes it from this turn in `said`; a worker names the ask handed to it in `ask`. Work no one asked for stays a private draft.",
          "Judge the content before publishing: details of the owner's life or of anyone else (health, money, messages, addresses, names) that the owner did not clearly mean to make public. Then return the private `previewLink` and ask, instead of publishing.",
          "Publishes the latest revision unless `revisionId` is given. Publishing again keeps the same link and shows the new revision.",
          "Returns `url` and `isReachable`. True: the link answered from outside with this revision. False: it is published but did not answer; say so, and never call it live. The link works while this computer is awake and online.",
        ].join(" "),
      ],
    }),
    registeredAgentTool({
      access: "write",
      allowedAgentRoles: ["main", "worker"],
      input: z.strictObject({ artifactId: ArtifactId, ...OwnerRequestInput }),
      name: "take_down_artifact",
      run: ({ artifactId, ...request }, s, turn) => {
        requireOwnerRequest(agentService, s, turn, request);
        if (!takeDownArtifact(artifactId)) {
          throw notDone(
            "This artifact is not public. `read_artifact_context` lists what is."
          );
        }
        return { isPublic: false };
      },
      says: [
        "Take a published artifact offline: its link stops working at once. The draft stays.",
        "The owner's request is needed, as for `publish_artifact` (`said` or `ask`). `read_artifact_context` lists the public pages. Publishing it again later makes a new link.",
      ],
    }),
    registeredAgentTool({
      access: "write",
      allowedAgentRoles: ["main"],
      input: UpdatePreferencesInput,
      name: "update_artifact_preferences",
      run: (input, _, turn) =>
        runUpdateArtifactPreferences(agentService, input, turn),
      says: [
        "Update standing artifact defaults (`useLifeTheme`, `footer`, `themeSwitch`, `designSkill`, `resetDesignSkill`) or `designSkillOffer` on a full main turn (`said` required except `offered`).",
        [
          "Main session full turns only (never read-only, stopped or tap turns).",
          'To record that the one-time `frontend-design` install offer was made when `read_artifact_context` reports `shouldOfferFrontendDesign: true`, pass ONLY `designSkillOffer` with `status: "offered"` (plus reviewed `source`, `version`, `scope`); `said` is not required so an ignored offer or later removal never triggers repeated nags or automatic reinstallation.',
          "Every other write — standing defaults (`useLifeTheme`, `footer`, `themeSwitch`, `designSkill`, `resetDesignSkill: true`) or recording `designSkillOffer` as `declined` or `installed` — requires the owner's actual current-turn request quoted in `said`.",
          'Use `designSkill: null` to opt out of design skills, `designSkill: "<name>"` for a specific skill (no valid name is reserved), or `resetDesignSkill: true` (never combined with `designSkill` or quote-free `offered`) to return to automatic discovery while keeping all other preferences and offer history.',
          "For one-off artifact styling, pass `style` to `create_artifact_draft` instead of changing standing preferences. Only install `pinnedFrontendDesignSource` via the existing agent workflow on explicit owner approval after identifying source, version and scope, verifying both files' integrity and license without overwriting, and sending no user or artifact data.",
        ].join(" "),
      ],
    }),
  ];
}
