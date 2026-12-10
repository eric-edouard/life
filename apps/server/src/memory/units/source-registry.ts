import type { SourceName } from "../../core/source-name";
import { appleHealthSource } from "../../sources/apple-health";
import { assistantSources } from "../../sources/assistants";
import { bridgedSources } from "../../sources/bridged-sources";
import type { Descriptor } from "../../sources/contract";
import { githubSource, gitSource } from "../../sources/github";
import { imessageSource } from "../../sources/imessage-source";
import { gmailSource, mailSource } from "../../sources/mail-sources";
import { notesSource } from "../../sources/notes";
import { phoneSource } from "../../sources/phone";
import { photosSource } from "../../sources/photos";
import { screenSource } from "../../sources/screen";
import { voiceSource } from "../../sources/voice-server/voice-server-feed";
import { whatsappSource } from "../../sources/whatsapp-source";
import { agentSource } from "./agent-source";
import { toldLifeSource } from "./told-life";

// The registry: every source's descriptor (`Descriptor`, `contract.ts`), each exported by its reader, listed once in cut
// order. A new source is its descriptor, its line here, its `SOURCE_NAMES` entry (`core/source-name.ts`, which cannot import
// sources) and its settings choice; `registryProblemsOf` fails until each is present.

/**
 * Cut order: of two units with the same content, the first stays and the second is dropped as a duplicate.
 * Checked against `SOURCE_NAMES` at start (`memory/units/sources.ts`) and in `source-registry.test.ts`.
 */
export const REGISTERED_SOURCES: readonly Descriptor[] = [
  voiceSource,
  imessageSource,
  whatsappSource,
  phoneSource,
  ...bridgedSources,
  githubSource,
  mailSource,
  gmailSource,
  notesSource,
  ...assistantSources,
  toldLifeSource,
  agentSource,
  gitSource,
  screenSource,
  appleHealthSource,
  photosSource,
];

/**
 * What is wrong with a registry `sources` against the stored names `names` (in order) and, when given, a settings
 * choices list's values: a name missing, a name listed twice (also paired with a missing one), a choice out of order.
 */
export const registryProblemsOf = (
  sources: readonly Pick<Descriptor, "name">[],
  names: readonly SourceName[],
  choices?: readonly string[]
) => {
  const listed = sources.map((s) => s.name);
  return [
    ...names
      .filter((n) => !listed.includes(n))
      .map((n) => `${n} is in SOURCE_NAMES but not registered`),
    ...listed
      .filter((n, i) => listed.indexOf(n) !== i)
      .map((n) => `${n} is registered twice`),
    ...listed
      .filter((n) => !names.includes(n))
      .map((n) => `${n} is registered but not in SOURCE_NAMES`),
    ...(choices && choices.join() !== names.join()
      ? ["the settings sources choices differ from SOURCE_NAMES, in order"]
      : []),
  ];
};
