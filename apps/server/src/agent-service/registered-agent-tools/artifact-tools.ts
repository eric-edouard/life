import { z } from "zod";

import { notDone } from "../../core/refused";
import { readArtifactCapabilities } from "../../host/outputs/artifact-context";
import { ArtifactRejectedError } from "../../host/outputs/artifact-interactive";
import { artifactStatusReportOf } from "../../host/outputs/artifact-publication";
import {
  recordDesignSkillOffer,
  saveArtifactDraft,
  updateArtifactPreferences,
} from "../../host/outputs/artifact-store";
import { folded, locate } from "../../memory/units/quote-check";
import {
  ArtifactDraftInput,
  artifactPreferencesPatchShape,
} from "../../wire/artifact-wire";
import { turnsIn } from "../main-session/main-session-turn-state";
import { activeTurnCredentialOf } from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import type { RegisteredAgentTool } from "./registered-agent-tool";
import { registeredAgentTool } from "./registered-agent-tool";

// Narrow agent tools for private artifact creation and preference reads/updates on the agent tool server.
// Agents supply content through these narrow operations without starting servers, browsers or installers.
// No agent tool can publish an artifact publicly.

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
      "Only an active full main turn of the owner's words can update artifact preferences."
    );
  }
  return active;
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
        "Read artifact defaults, skills, drafts, capabilities and `pinnedFrontendDesignSource` before `create_artifact_draft`. Style offline first; install pinned skill via agent workflow only after approval (verify both files/scope, no overwrite).",
        [
          "Pure read: never installs skills, contacts the network or mutates state.",
          "Returns effective style defaults (`useLifeTheme`, `footer`, `themeSwitch`, `defaultShareDays`, `designSkill`), native design skills discovered across `CODEX_HOME/skills`, `~/.codex/skills`, `CLAUDE_CONFIG_DIR/skills`, `~/.claude/skills` and `~/.agents/skills` (respecting disabled, removed and replacement skills), `preferredAvailable`, `shouldOfferFrontendDesign`, `pinnedFrontendDesignSource` (always returned as verified reference metadata, independent of offer eligibility), `offerState`, recent private drafts and actual host preview/sharing capabilities.",
          "Prefer `preferredAvailable` when active for visual work, respecting local edits and replacements. Never block or delay offline artifact creation when no design skill is installed, offline or read-only: create immediately with built-in styling.",
          "Only on a relevant full main turn when `shouldOfferFrontendDesign` is true, optionally offer a one-time trusted install of `pinnedFrontendDesignSource` without interrupting creation.",
          "Identify the reviewed source, version and install scope before downloading, install via the existing agent workflow only after explicit owner approval (including on a later approval turn), verify both `SKILL.md` and `LICENSE.txt` SHA-256 integrity and license, never overwrite an existing skill, send no owner or artifact data in install requests, and record the offer once so ignored offers, refusal or later removal never nag or auto-reinstall.",
          "Public sharing stays off unless explicitly authorized.",
        ].join(" "),
      ],
    }),
    registeredAgentTool({
      access: "write",
      allowedAgentRoles: ["main", "worker"],
      input: ArtifactDraftInput,
      name: "create_artifact_draft",
      run: (args, _, turn) => {
        if (
          !turn ||
          activeTurnCredentialOf(agentService.db, turn.id)?.power !== "full"
        ) {
          throw notDone(
            "Only an active full turn can create an artifact draft."
          );
        }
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
            status: artifactStatusReportOf({
              artifactId: manifest.artifactId,
              hasLocalDraft: true,
            }),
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
        "Store a private offline `markdown`/`html` draft (`life:artifact:<id>/<rev>`). Call `read_artifact_context` first; style offline immediately, never wait on installs (approved pinned skill installs verify both files/scope, no overwrite).",
        [
          "Call `read_artifact_context` first to honor standing preferences (`useLifeTheme`, `footer`, `themeSwitch`) and any active installed design skill (`preferredAvailable`). Pass `style` only for one-off overrides without changing standing defaults.",
          "Never delay offline creation waiting for a design skill: built-in Life or neutral styling works immediately offline with safe inline SVG and readable diagram fallbacks.",
          "Standalone HTML forbids arbitrary `<script>` tags and `on*` handlers; use reviewed declarative attributes (`data-calc`, `data-show`, `data-set`, `data-step`, `data-reset`, `data-decimals`, `data-prefix`, `data-suffix`, `data-fallback`) for interactive calculators and controls inside an opaque sandbox with no remote requests, forms, popups or frames.",
          "Never publishes publicly; include the returned `previewLink` in the reply for private phone preview.",
        ].join(" "),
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
        "Update standing artifact defaults (`useLifeTheme`, `footer`, `themeSwitch`, `defaultShareDays`, `designSkill`, `resetDesignSkill`) or `designSkillOffer` on a full main turn (`said` required except `offered`).",
        [
          "Main session full turns only (never read-only, stopped or tap turns).",
          'To record that the one-time `frontend-design` install offer was made when `read_artifact_context` reports `shouldOfferFrontendDesign: true`, pass ONLY `designSkillOffer` with `status: "offered"` (plus reviewed `source`, `version`, `scope`); `said` is not required so an ignored offer or later removal never triggers repeated nags or automatic reinstallation.',
          "Every other write — standing defaults (`useLifeTheme`, `footer`, `themeSwitch`, `defaultShareDays`, `designSkill`, `resetDesignSkill: true`) or recording `designSkillOffer` as `declined` or `installed` — requires the owner's actual current-turn request quoted in `said`.",
          'Use `designSkill: null` to opt out of design skills, `designSkill: "<name>"` for a specific skill (no valid name is reserved), or `resetDesignSkill: true` (never combined with `designSkill` or quote-free `offered`) to return to automatic discovery while keeping all other preferences and offer history.',
          "For one-off artifact styling, pass `style` to `create_artifact_draft` instead of changing standing preferences. Only install `pinnedFrontendDesignSource` via the existing agent workflow on explicit owner approval after identifying source, version and scope, verifying both files' integrity and license without overwriting, and sending no user or artifact data. Cannot enable public hosting.",
        ].join(" "),
      ],
    }),
  ];
}
