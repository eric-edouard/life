import { z } from "zod";

import { readArtifactCapabilities } from "../../host/outputs/artifact-context";
import { ArtifactRejectedError } from "../../host/outputs/artifact-interactive";
import { artifactStatusReportOf } from "../../host/outputs/artifact-publication";
import {
  saveArtifactDraft,
  updateArtifactPreferences,
} from "../../host/outputs/artifact-store";
import {
  ArtifactDraftInput,
  ArtifactPreferencesPatch,
} from "../../wire/artifact-wire";
import { turnsIn } from "../main-session/main-session-turn-state";
import type { AgentService } from "../store/agent-service-writes";
import type { RegisteredAgentTool } from "./registered-agent-tool";
import { registeredAgentTool } from "./registered-agent-tool";

// Narrow agent tools for private artifact creation and preference reads/updates on the agent tool server.
// Agents supply content through these narrow operations without starting servers, browsers or installers.
// No agent tool can publish an artifact publicly.

const escapeMarkdownLabel = (raw: string): string =>
  raw.replaceAll("[", "\\[").replaceAll("]", "\\]");

const UpdatePreferencesInput = ArtifactPreferencesPatch.extend({
  said: z.string().trim().min(1).max(8000),
});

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
        "Read effective artifact preferences, installed design skills, offer state, recent private drafts and actual host capabilities before choosing an artifact format.",
        "Returns effective style defaults (`useLifeTheme`, `footer`, `themeSwitch`, `defaultShareDays`), whether `frontend-design` or another design skill is active or disabled, whether a one-time design skill offer is eligible (`shouldOfferFrontendDesign`), recent drafts and actual host preview/sharing capabilities. Public sharing stays off unless explicitly authorized.",
      ],
    }),
    registeredAgentTool({
      access: "write",
      allowedAgentRoles: ["main", "worker"],
      input: ArtifactDraftInput,
      name: "create_artifact_draft",
      run: (args) => {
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
            return { error: `${error.code}: ${error.message}` };
          }
          throw error;
        }
      },
      says: [
        "Compile and store one private offline artifact draft (`markdown` or standalone `html`) with optional inline local assets and style overrides. Returns its `life:artifact:<id>/<rev>` preview link.",
        "Markdown uses offline Life styling by default with safe inline SVG and readable diagram fallbacks. Standalone HTML forbids arbitrary `<script>` tags and `on*` handlers; use reviewed declarative attributes (`data-calc`, `data-show`, `data-set`, `data-step`, `data-reset`, `data-decimals`, `data-prefix`, `data-suffix`, `data-fallback`) for interactive calculators and controls inside an opaque sandbox with no remote requests, forms, popups or frames. Never publishes publicly; include the returned `previewLink` in the reply for private phone preview.",
      ],
    }),
    registeredAgentTool({
      access: "write",
      allowedAgentRoles: ["main"],
      input: UpdatePreferencesInput,
      name: "update_artifact_preferences",
      run: ({ said, ...patch }, _, turn) => {
        const active = turn && turnsIn(agentService.db).get(turn.id);
        if (
          !active ||
          active.isStopped === true ||
          active.isTap === true ||
          !active.words.some((w) => w.text.includes(said))
        ) {
          return {
            error:
              "Quote the owner's standing preference change from the current turn.",
          };
        }
        return { preferences: updateArtifactPreferences(patch) };
      },
      says: [
        "Update standing artifact defaults (`useLifeTheme`, `footer`, `themeSwitch`, `defaultShareDays` or one-time `designSkillOffer` status) only when the owner asks, quoting the request in `said`.",
        "For one-off artifact styling, pass `style` to `create_artifact_draft` instead of changing standing preferences. Cannot enable public hosting.",
      ],
    }),
  ];
}
