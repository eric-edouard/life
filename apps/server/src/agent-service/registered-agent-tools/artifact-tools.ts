import { z } from "zod";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { agentOf } from "../../agent-service-reads/agent-service-read";
import {
  isTappedEntry,
  readForwardedOwnerAsk,
} from "../../agent-service-reads/forwarded-ask-reads";
import { lifeSkillFileOf } from "../../core/paths";
import { notDone } from "../../core/refused";
import {
  publicPagePathOf,
  readArtifactCapabilities,
  readPublicPageOrigin,
} from "../../host/artifacts/artifact-context";
import {
  publishArtifact,
  takeDownArtifact,
} from "../../host/artifacts/artifact-publication";
import { ArtifactRejectedError } from "../../host/artifacts/artifact-render";
import {
  saveArtifactDraft,
  updateArtifactPreferences,
} from "../../host/artifacts/artifact-store";
import { ACTS_ON_HIS_WORDS } from "../../host/http/tools/shared-write";
import { folded, locate } from "../../memory/units/quote-check";
import {
  ArtifactDraftInput,
  ArtifactId,
  ArtifactRevisionId,
  artifactPreferencesPatchShape,
} from "../../wire/artifact-wire";
import { turnsIn } from "../main-session/main-session-turn-state";
import { activeTurnCredentialOf } from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import type { RegisteredAgentTool } from "./registered-agent-tool";
import {
  agentToolCapabilitiesOf,
  registeredAgentTool,
} from "./registered-agent-tool";

// Agent tools for web pages (stored as artifacts): draft one, publish it at the owner's own web address, take it down, read and change the
// defaults. Agents supply content without starting servers, browsers or installers. Publishing needs the owner's own
// request (`requireOwnerRequest`), so nothing a stranger wrote can put a page online.

const escapeMarkdownLabel = (raw: string): string =>
  raw.replaceAll("[", "\\[").replaceAll("]", "\\]");

const UpdatePreferencesInput = z.strictObject({
  ...artifactPreferencesPatchShape,
  said: z.string().trim().min(1).max(8000).optional(),
});

/** Matches an owner quote strictly against the active current turn's words (exact whole ask or folded >=8-char quote), never words he only tapped. */
function hasCurrentTurnQuote(
  words: readonly { isTap?: boolean; text: string }[],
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
      w.isTap !== true &&
      (folded(w.text).out.trim() === wanted || locate(quote, [w.text]) !== null)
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
 * to it from his thread (`ask`). A tap is no ask of his: its words are Life's, whether an answer to its question or a
 * Start (told without a thread entry).
 */
function requireOwnerRequest(
  agentService: AgentService,
  s: AssignmentRow,
  turn: { id: number } | null | undefined,
  { ask, said }: { ask?: string; said?: string }
): void {
  if (
    agentToolCapabilitiesOf(agentOf(agentService.db, s.agent_id)).requiresSaid
  ) {
    const active = requireFullMainTurn(agentService, turn);
    if (!hasCurrentTurnQuote(active.words, said)) {
      throw notDone(
        "Quote in `said` the owner's words of this turn that ask for it."
      );
    }
    return;
  }
  requireFullTurn(agentService, turn);
  const entry =
    ask === undefined
      ? undefined
      : readForwardedOwnerAsk(agentService, s, ask).entry;
  if (entry === undefined || isTappedEntry(agentService.db, entry)) {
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
    throw notDone("No such page draft or revision.");
  }
  const url = `${origin}${publicPagePathOf(shown.token)}`;
  return {
    isReachable: await isReachable(url, shown.digest),
    revisionId: shown.revisionId,
    url,
  };
}

function runUpdateArtifactPreferences(
  agentService: AgentService,
  { said, ...patch }: z.infer<typeof UpdatePreferencesInput>,
  turn: { id: number } | null | undefined
) {
  const active = requireFullMainTurn(agentService, turn);
  if (Object.values<unknown>(patch).every((value) => value === undefined)) {
    throw notDone("Provide at least one page preference change to save.");
  }
  if (!hasCurrentTurnQuote(active.words, said)) {
    throw notDone(
      "Quote the owner's standing preference change from the current turn."
    );
  }
  return { preferences: updateArtifactPreferences(patch) };
}

/** Narrow web page tools exposed on the agent tool server (never on the external connector). */
export function artifactToolsOf(
  agentService: AgentService
): RegisteredAgentTool<z.ZodObject>[] {
  return [
    registeredAgentTool({
      access: "read",
      allowedAgentRoles: ["main", "worker"],
      input: z.strictObject({}),
      isData: true,
      name: "read_web_pages",
      run: () => ({ ...readArtifactCapabilities() }),
      says: [
        "Read the owner's web page defaults, recent drafts, and what is public now.",
        "Returns `preferences` (`useLifeTheme`, `footer`, `themeSwitch`), `recentDrafts`, and `published`: every public page with its `url` and the revision it shows (`url` null: the address or the connector is off). `transport.webAddress` with `connectorOn` is where pages are published.",
      ],
    }),
    registeredAgentTool({
      access: "write",
      allowedAgentRoles: ["main", "worker"],
      input: ArtifactDraftInput,
      name: "create_web_page_draft",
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
        "Store a private draft of a web page (`markdown` or `html`; `life:artifact:<id>/<rev>`), then `publish_web_page` if the owner asked to publish it. Life's `frontend-design` skill is available as a reference for `html` pages when the owner has not asked for another look.",
        [
          `Looks: the owner's own words and standing instructions win over the skill (\`${lifeSkillFileOf("frontend-design")}\`) and over this. Design for this very subject, from a phone's width up, in light and dark, by touch and by keyboard. Life's own look is the ground to start from (its colours, type and spacing as CSS variables, body padding, headings, links, tables): keep its calm where the subject asks for nothing else, and override what the design does not want, like the padding on a full-bleed page or a game that must fit the screen. Life adds the footer after the page, its mark included: never draw another, and leave it room.`,
          "Use the project's own brand when the page is for one of the owner's projects, with `useLifeTheme` off in `style`. `style` changes this page only, never the owner's defaults.",
          "`html` runs its own inline scripts, canvas and Web Audio: games, calculators and charts all work. It is one self-contained page: nothing loads from the network (scripts, fonts, images, fetch), and it can't save anything between visits (no storage, cookies, forms or alert dialogs). Put scripts and styles inline and pass images in `assets`, used by their `path` in `<img src>`. `warnings` names each thing that will not load: fix it and draft again with the same `artifactId`.",
          "`markdown` is for reports: links work, scripts do not run.",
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
      name: "publish_web_page",
      run: async ({ artifactId, revisionId, ...request }, s, turn) => {
        requireOwnerRequest(agentService, s, turn, request);
        return await runPublishArtifact({ artifactId, revisionId });
      },
      says: [
        "Put a web page online at the owner's own web address and get its public link. The owner asking for a page, game or report is the OK. Private details in it: show the preview and ask first.",
        [
          "Anyone with the link can open the page. The owner's request is needed: the main session quotes it from this turn in `said`; a worker names the ask handed to it in `ask`. Work no one asked for stays a private draft.",
          "Judge the content before publishing: details of the owner's life or of anyone else (health, money, messages, addresses, names) that the owner did not clearly mean to make public. Then return the private `previewLink` and ask, instead of publishing.",
          "Publishes the latest revision unless `revisionId` is given. Publishing again keeps the same link and shows the new revision.",
          "Returns `url` and `isReachable`. True: the link answered from outside with this revision. False: it is published but did not answer; say so, and never call it live. The link works while this computer is awake and online.",
        ].join(" "),
      ],
      turnRules: ACTS_ON_HIS_WORDS,
    }),
    registeredAgentTool({
      access: "write",
      allowedAgentRoles: ["main", "worker"],
      input: z.strictObject({ artifactId: ArtifactId, ...OwnerRequestInput }),
      name: "take_down_web_page",
      run: ({ artifactId, ...request }, s, turn) => {
        requireOwnerRequest(agentService, s, turn, request);
        if (!takeDownArtifact(artifactId)) {
          throw notDone(
            "This page is not public. `read_web_pages` lists what is."
          );
        }
        return { isPublic: false };
      },
      says: [
        "Take a public web page offline: its link stops working at once. The draft stays.",
        "The owner's request is needed, as for `publish_web_page` (`said` or `ask`). `read_web_pages` lists the public pages. Publishing it again later makes a new link.",
      ],
      turnRules: ACTS_ON_HIS_WORDS,
    }),
    registeredAgentTool({
      access: "write",
      allowedAgentRoles: ["main"],
      input: UpdatePreferencesInput,
      name: "update_web_page_preferences",
      run: (input, _, turn) =>
        runUpdateArtifactPreferences(agentService, input, turn),
      says: [
        "Change the owner's defaults for every web page (`useLifeTheme`, `footer`, `themeSwitch`), `said` quoting the owner's words of this turn.",
        "For one page, pass `style` to `create_web_page_draft` instead. Any other standing wish about web pages (a skill to use, a look, a tone) is a standing instruction: `apply_owner_instruction`.",
      ],
    }),
  ];
}
