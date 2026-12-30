import { sliceWellFormedOf } from "../core/clip-words";
import type { PluginCard, PluginFact } from "../wire/plugin-card";
import type { PluginCapability } from "./contract";
import type { InstalledPluginInfo } from "./plugin-state";

/** The row of each capability; `chat` and `live_voice` receive his words, the others add to Life. */
const CAPABILITY_FACTS: Record<PluginCapability, readonly PluginFact[]> = {
  actions: [
    {
      detail: "Each one waits for your approval",
      icon: "tool",
      title: "Suggests actions",
    },
  ],
  pill: [{ icon: "tool", title: "Shows a status in the top pill" }],
  annotations: [{ icon: "tool", title: "Adds notes to what Life shows" }],
  chat: [
    {
      detail: "Your messages, and the context you choose",
      icon: "chat",
      title: "Adds a chat",
    },
  ],
  events: [
    {
      detail: "Such as a new message or the end of your day",
      icon: "memory",
      title: "Is told when things happen",
    },
  ],
  live_voice: [
    {
      detail: "Only while you talk with it",
      icon: "microphone",
      title: "Hears you",
    },
    {
      detail: "Recent messages, and names close to one you say",
      icon: "chat",
      title: "Sees your Life chat",
    },
  ],
  payments: [{ icon: "money", title: "Shows Life your payments" }],
  source: [{ icon: "memory", title: "Adds to Life’s memory" }],
  tools: [{ icon: "tool", title: "Gives Life new tools" }],
};

/** A host as he knows it: Google by name, any other as it is. */
export const reachNameOf = (host: string): string =>
  host === "googleapis.com" || host.endsWith(".googleapis.com")
    ? "Google"
    : host;

const listed = (names: readonly string[], max: number): string => {
  const [first = "", ...rest] = names;
  if (rest.length === 0) return first;
  if (names.length <= max) {
    return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
  }
  return `${names.slice(0, max).join(", ")} and ${names.length - max} more`;
};

const clipped = (text: string, max: number): string =>
  text.length <= max ? text : `${sliceWellFormedOf(text, max - 1)}…`;

/** What a plugin receives, does and reaches, in plain rows, from its manifest alone. Its permissions are what it declares: nothing stops a command from doing more, so its last row says it runs here. */
export function pluginFactsOf(
  info: Pick<
    InstalledPluginInfo,
    "capabilities" | "chat" | "hasCommand" | "permissions"
  >
): PluginFact[] {
  const {
    dataDir,
    memoryRead: memoryReadGiven = [],
    network = [],
    secrets = [],
  } = info.permissions ?? {};
  const memoryRead = [...new Set(memoryReadGiven)];
  const receives = [...new Set(info.capabilities)].flatMap(
    (capability) => CAPABILITY_FACTS[capability]
  );
  const reaches = [
    ...new Set(
      [...(info.chat ? [new URL(info.chat.url).host] : []), ...network].map(
        reachNameOf
      )
    ),
  ];
  const key = secrets.length > 0 ? "With your own key" : undefined;
  return [
    ...receives,
    ...(memoryRead.length > 0
      ? [
          {
            detail: `About ${listed(memoryRead, 7)}`,
            icon: "memory" as const,
            title: "Reads Life’s memory",
          },
        ]
      : []),
    ...(reaches.length > 0
      ? [
          {
            ...(key === undefined ? {} : { detail: key }),
            icon: "network" as const,
            title: clipped(
              `${receives.length + memoryRead.length > 0 ? "Sends this to" : "Connects to"} ${listed(reaches, 2)}`,
              120
            ),
          },
        ]
      : key === undefined
        ? []
        : [{ icon: "network" as const, title: "Uses your own key" }]),
    ...(dataDir === true
      ? [{ icon: "computer" as const, title: "Keeps files on your computer" }]
      : []),
    ...(info.hasCommand === true
      ? [
          {
            detail: "Add only plugins you trust",
            icon: "computer" as const,
            title: "Runs on your computer",
          },
        ]
      : []),
  ];
}

/** The plugin card Life stamps on a plugin's approval; none for a plugin that declares nothing. */
export function pluginCardOf(
  info: InstalledPluginInfo,
  id: string,
  asks: PluginCard["asks"]
): PluginCard | undefined {
  const facts = pluginFactsOf(info);
  return facts.length === 0
    ? undefined
    : {
        ...(info.appearance === undefined
          ? {}
          : { appearance: info.appearance }),
        asks,
        ...(info.description === undefined
          ? {}
          : { description: info.description }),
        facts,
        id,
        name: info.name ?? id,
      };
}
