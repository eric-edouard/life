import { z } from "zod";

import {
  HostComputer,
  SatelliteLiveState,
  SatelliteUpdateState,
} from "./host-computer";

// The overview: Life's window on the computer it runs on. The host decides every word, state and button here, once;
// Life.app and Windows' page draw it and decide nothing (`plan/2026-12-22-computer-overview.md`). `fixtures/overview/`
// holds made-up answers in this shape: both apps are tested against them, so neither can miss a state the other shows.

/** What pressing a node's one button does. Each app already has a native way for every kind; none sends or deletes. */
export const OverviewAction = z.discriminatedUnion("kind", [
  /** Sign in to a messaging network, or again to one Google account (`account`: its address). A first Google account is
   * added on setup's `sources` page, which asks for the address. */
  z.strictObject({
    account: z.string().nullable(),
    kind: z.literal("sign_in"),
    with: z.string().min(1),
  }),
  /** Turn a source on: the integration's id. */
  z.strictObject({
    kind: z.literal("turn_on"),
    integration: z.string().min(1),
  }),
  /** Open the system's own permission pane. */
  z.strictObject({
    kind: z.literal("permission"),
    permission: z.enum(["full_disk_access", "screen_recording"]),
  }),
  /** One choice of a panel's control, saved by `life settings choose` (`host/status/overview-controls.ts`). */
  z.strictObject({
    choice: z.string().min(1),
    control: z.string().min(1),
    kind: z.literal("choose"),
  }),
  /** Choose an export and see what is new in it before anything runs. */
  z.strictObject({ kind: z.literal("import"), source: z.string().min(1) }),
  /** The import that stopped partway goes on from where it was. */
  z.strictObject({
    kind: z.literal("continue_import"),
    source: z.string().min(1),
  }),
  /** Voice recordings, from a folder Life exported. */
  z.strictObject({ kind: z.literal("import_recordings") }),
  /** Older WhatsApp chats, from the phone's own copy. */
  z.strictObject({ kind: z.literal("older_chats") }),
  /** Start again a part of Life that stopped: the supervisor's name for it. */
  z.strictObject({ kind: z.literal("retry"), part: z.string().min(1) }),
  /** Activity, on one layer. */
  z.strictObject({
    kind: z.literal("activity"),
    layer: z.enum(["capture", "memory", "agents"]),
  }),
  /** One of setup's pages (`SETUP_PAGES`). */
  z.strictObject({ kind: z.literal("page"), page: z.string().min(1) }),
]);
export type OverviewAction = z.infer<typeof OverviewAction>;

const OverviewButton = z.strictObject({
  does: OverviewAction,
  words: z.string().min(1),
});

/** One setting on the panel of what it changes. The app draws it and passes back a choice's action, nothing else. */
export const OverviewControl = z.strictObject({
  choices: z
    .array(
      z.strictObject({
        /** What the app asks before it presses; null, nothing. */
        confirm: z
          .strictObject({
            button: z.string().min(1),
            title: z.string().min(1),
            words: z.string().min(1),
          })
          .nullable(),
        does: OverviewAction,
        id: z.string().min(1),
        label: z.string().min(1),
      })
    )
    .min(1),
  /** What the present choice does, or why it can't yet. */
  detail: z.string().nullable(),
  /** The one thing its present choice still needs, under it. */
  fix: OverviewButton.nullable(),
  id: z.string().min(1),
  label: z.string().min(1),
  /** `switch`: two choices, `on` and `off`. `button`: one choice, pressed by its own words. */
  look: z.enum(["button", "menu", "pills", "switch"]),
  /** The present choice's id; null when none of these is it. */
  now: z.string().nullable(),
});
export type OverviewControl = z.infer<typeof OverviewControl>;

export const OverviewNode = z.strictObject({
  /** What this is, in one plain sentence. */
  about: z.string(),
  /** How much is left of each AI account. `level`: 0 to 1; null when there is no honest full, and then no bar. */
  accounts: z.array(
    z.strictObject({
      isAgents: z.boolean(),
      left: z.string(),
      level: z.number().min(0).max(1).nullable(),
      name: z.string(),
      use: z.string(),
      words: z.string(),
    })
  ),
  action: OverviewButton.nullable(),
  /** Items dated today. A dot moves when this grows between two reads, never otherwise. */
  arrived: z.number().int().min(0),
  /** Where this source is collected when a helper computer is paired. */
  collectedOn: z.enum(["primary", "satellite"]).optional(),
  /** The settings that belong to this, as they are saved now. */
  controls: z.array(OverviewControl),
  facts: z.array(z.strictObject({ label: z.string(), value: z.string() })),
  /** Neighbours of one group sit together. */
  group: z.number().int(),
  /** `unknown`: it could not be read, which is neither well nor broken. */
  health: z.enum(["ok", "off", "connecting", "broken", "unknown"]),
  /** An icon both apps have, by name. */
  icon: z.string().min(1),
  id: z.string().min(1),
  /** The few words beside its name on the map. */
  line: z.string(),
  name: z.string().min(1),
  /** What leaves this computer because of it. */
  privacy: z.string().nullable(),
  recent: z.array(
    z.strictObject({
      id: z.string(),
      isFailure: z.boolean(),
      when: z.string(),
      words: z.string(),
    })
  ),
  recentTitle: z.string().nullable(),
  /** Canonical hardware identity (`shape`, optional `hasScreen`), populated on `overview.computer`. */
  hostComputer: HostComputer.optional(),
  /** How it is, in one sentence; what is wrong when it is broken. */
  status: z.string(),
});
export type OverviewNode = z.infer<typeof OverviewNode>;

/** The paired helper Mac (Version B "Two computers"), or null when none is paired. */
export const OverviewSatellite = z.strictObject({
  appVersion: z.string().optional(),
  availableVersion: z.string().optional(),
  clientId: z.string().min(1),
  collects: z.array(z.string()),
  health: z.enum(["ok", "away", "off", "broken"]),
  hostComputer: HostComputer.optional(),
  isSleeping: z.boolean(),
  lastSynced: z.string().nullable(),
  line: z.string(),
  missingPermissions: z.array(z.enum(["screen_recording", "full_disk_access"])),
  name: z.string().min(1),
  paused: z.boolean(),
  photosSynced: z.number().int().nonnegative().optional(),
  photosTotal: z.number().int().nonnegative().optional(),
  state: SatelliteLiveState,
  status: z.string(),
  updateState: SatelliteUpdateState.optional(),
});
export type OverviewSatellite = z.infer<typeof OverviewSatellite>;

export const Overview = z.strictObject({
  /** This computer, in the middle. */
  computer: OverviewNode,
  detail: z.string(),
  headline: z.string().min(1),
  /** What Life does with it, on the right. */
  life: z.array(OverviewNode),
  /** The first node that needs him: its button is at the top. Every broken node's line is red. */
  needsHim: z.string().nullable(),
  observedAt: z.string(),
  /** Paired helper computer, or null when unpaired. */
  satellite: OverviewSatellite.nullable().optional(),
  /** What comes in, on the left. */
  sources: z.array(OverviewNode),
});
export type Overview = z.infer<typeof Overview>;

/** One line of Activity in plain words. `opens`: the units whose words it shows; `raw`: the log's own line. */
export const ActivityWords = z.strictObject({
  at: z.string(),
  detail: z.string().nullable(),
  id: z.string(),
  isFailure: z.boolean(),
  layer: z.enum(["capture", "memory", "agents", "host"]),
  opens: z.array(z.string()),
  raw: z.record(z.string(), z.unknown()),
  /** How many times in a row it did the same. */
  times: z.number().int().min(1),
  words: z.string().min(1),
});
export type ActivityWords = z.infer<typeof ActivityWords>;

export const ActivityPage = z.strictObject({
  cursor: z.string().nullable(),
  lines: z.array(ActivityWords),
});
export type ActivityPage = z.infer<typeof ActivityPage>;

/** The words of one saved conversation, for reading: names, never ids. `more`: read on `from` here; null at its end. */
export const ActivityText = z.strictObject({
  id: z.string().min(1),
  more: z.number().int().min(1).nullable(),
  text: z.string(),
  title: z.string().nullable(),
});
export type ActivityText = z.infer<typeof ActivityText>;

/** What an export holds, before anything is read by a model or kept. `refused`: why it can't be imported, in words. */
export const ImportPreview = z.discriminatedUnion("can", [
  z.strictObject({
    can: z.literal("import"),
    file: z.string().min(1),
    /** Conversations already in Life. */
    known: z.number().int().min(0),
    /** New or changed conversations. */
    new: z.number().int().min(0),
    source: z.string().min(1),
    /** What reading them uses: "About $0.90", "Included in your Claude plan", or "Unknown". */
    usage: z.string().min(1),
  }),
  z.strictObject({ can: z.literal("not"), refused: z.string().min(1) }),
]);
export type ImportPreview = z.infer<typeof ImportPreview>;
