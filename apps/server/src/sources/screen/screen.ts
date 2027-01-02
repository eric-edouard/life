import { existsSync } from "node:fs";

import { DAY, HOUR, iso } from "../../core/clock";
import { settings } from "../../core/settings";
import type { SourceEvent } from "../../records/source";
import { ARCHIVE, archiveDb, openArchiveReadOnly } from "../archive/archived";
import { WEB } from "../shared/activity-text";
import type { Descriptor, Newest } from "../shared/contract";
import type { ScreenRecord, Stream } from "./screen-biome";
import { BIOME, readPeers } from "./screen-biome";
import { copyScreen } from "./screen-copy";

// Screen Time as a source: his time in each app and Safari website, on the Mac and on each iOS device that syncs to it,
// as Apple's Biome records them. Biome prunes them after a week or a few, so `copyScreen` keeps every record in the
// archive (`screen.sqlite`), raw; `readScreen` reads them back as stints. Nothing in an app is read, only its name.

const PLATFORMS: Record<number, string> = { 2: "iOS device", 3: "Mac" };
/** What he calls a device (the `devices` setting), else its platform. */
const deviceName = (id: string, peers: ReturnType<typeof readPeers>) =>
  settings().deviceNames?.[id] ??
  PLATFORMS[peers.find((p) => p.id === id)?.platform ?? 0] ??
  "device";

/** An app's time in front, or a website's, from when it came to when it left. */
interface Stint {
  at: string;
  device: string;
  until: string;
  /** The app's bundle id, or `web: <domain>`. */
  what: string;
}

// What only frames the apps (the lock and home screens, Finder, settings, sign-in prompts) and Life itself: each still
// ends the stint before it. Call screens stay.
const FRAME =
  /^com\.apple\.(?:loginwindow|finder|SecurityAgent|control-center|systempreferences|Preferences|springboard|SpringBoard|SleepLockScreen|LocalAuthentication|UserNotificationCenter|ScreenSaver)|^app\.life\.mac$/;

/**
 * The stints in `records` (one device's, one stream's, in time order): an app's from its coming to the front to its
 * leaving or the next app's coming (an end at the same instant first); a website's by its visit id. Frames left out.
 */
export function stintsOf(
  records: (ScreenRecord & { device: string })[],
  stream: Stream
): Stint[] {
  const raw: Stint[] = [];
  const open = new Map<string, ScreenRecord & { device: string }>();
  for (const r of records.toSorted(
    (a, b) => a.at.localeCompare(b.at) || a.starting - b.starting
  )) {
    const key = stream === "app" ? "front" : r.visit;
    const was = open.get(key);
    // An app coming ends the one in front; an end ends only its own app's or visit's stint.
    if (
      was &&
      (r.starting
        ? stream === "app"
        : stream === "web" || was.bundle === r.bundle)
    ) {
      raw.push({
        at: was.at,
        device: r.device,
        until: r.at,
        what: stream === "app" ? was.bundle : `${WEB}${was.domain}`,
      });
      open.delete(key);
    }
    if (r.starting) {
      open.set(key, r);
    }
  }
  return joined(
    raw
      .filter((x) => !FRAME.test(x.what) && x.until > x.at)
      .sort((a, b) => a.at.localeCompare(b.at))
  );
}

/** Union touching or overlapping stints of the same app or website, keeping gaps out of usage totals. */
function joined(stints: Stint[]) {
  const kept: Stint[] = [];
  for (const s of stints) {
    const last = kept.findLast((k) => k.what === s.what);
    if (last && s.at <= last.until) {
      last.until = s.until > last.until ? s.until : last.until;
    } else {
      kept.push({ ...s });
    }
  }
  return kept;
}

/**
 * The stints of every device since `since`, as events: chat the device (its name the `devices` setting's), text the app
 * or website, `until` when it left.
 */
export function readScreen(
  since: Date,
  before?: Date,
  { dir = ARCHIVE, biome = BIOME } = {}
) {
  const path = archiveDb("screen", dir);
  if (!existsSync(path)) {
    return [];
  }
  const db = openArchiveReadOnly("screen", dir);
  // Reconstruct complete stints before clipping their overlap with the requested range.
  // ponytail: a day of records either side of the bounds; a stint longer than a day is cut there.
  const rows = (() => {
    try {
      return db
        .query<
          ScreenRecord & { device: string; stream: Stream },
          [string, string | null]
        >(
          "select device, stream, at, starting, bundle, domain, visit from events where at >= ?1 and (?2 is null or at < ?2) order by at"
        )
        .all(
          iso(since.getTime() - DAY),
          before ? iso(before.getTime() + DAY) : null
        );
    } finally {
      db.close();
    }
  })();
  const peers = readPeers(biome);
  const from = since.toISOString();
  const to = before?.toISOString();
  const groups = Map.groupBy(rows, (r) => `${r.device}|${r.stream}`);
  return [...groups.values()]
    .flatMap((g) => {
      const first = g[0];
      return first ? stintsOf(g, first.stream) : [];
    })
    .map((s) => ({
      ...s,
      at: s.at < from ? from : s.at,
      id: `screen:${s.device}/${s.what}/${s.at}`,
      until: to !== undefined && s.until > to ? to : s.until,
    }))
    .filter((s) => s.at < s.until)
    .map((s): SourceEvent => ({
      at: s.at,
      chat: s.device,
      chatName: deviceName(s.device, peers),
      fromMe: true,
      id: s.id,
      sender: "me",
      source: "screen",
      text: s.what,
      until: s.until,
    }))
    .sort((a, b) => a.at.localeCompare(b.at));
}

/**
 * Each device's newest record (the status snapshot): one part per device he still uses, so a retired one turns
 * nothing amber. A device Biome no longer syncs with is gone; of one platform (iOS, Mac), the one heard from last
 * replaced the others.
 */
// ponytail: two iOS devices in use at once (an iPhone and an iPad) show as one; a setting naming retired devices then.
export function newestScreen(dir = ARCHIVE, biome = BIOME): Newest {
  const peers = readPeers(biome);
  // The archive's unique key starts with (device, stream, at): one max seek per
  // known device and stream, instead of grouping all archived events.
  using db = openArchiveReadOnly("screen", dir);
  const latest = db
    .query<Pick<Newest, "at">, []>("select max(at) as at from events")
    .get();
  if (!latest) {
    throw new Error("Screen Time status aggregate returned no row");
  }
  const byStream = db.query<{ at: string | null }, [string, Stream]>(
    "select max(at) as at from events where device = ? and stream = ?"
  );
  const parts = peers
    .flatMap((peer) => {
      const at = [
        byStream.get(peer.id, "app")?.at,
        byStream.get(peer.id, "web")?.at,
      ]
        .filter((value): value is string => Boolean(value))
        .sort((a, b) => a.localeCompare(b))
        .at(-1);
      return at !== undefined && at !== "" ? [{ at, label: peer.id }] : [];
    })
    .sort((a, b) => b.at.localeCompare(a.at) || a.label.localeCompare(b.label));
  const platformOf = (id: string) => peers.find((p) => p.id === id)?.platform;
  const current = parts.filter(
    (p, i, all) =>
      platformOf(p.label) !== undefined &&
      all.findIndex((q) => platformOf(q.label) === platformOf(p.label)) === i
  );
  return {
    at: latest.at,
    parts: current.map((p) => ({ ...p, label: deviceName(p.label, peers) })),
  };
}

// His time in each app and website (Biome), on the Mac and the iOS devices that sync to it. The system writes it, so
// no app is kept open; Biome prunes it after about a week, so the archive's copy is what is read.
export const screenSource: Descriptor = {
  integration: {
    privacy:
      "Read on this computer from Screen Time's store; what Life reads goes to the AI you chose, and turning the source off stops it.",
    requirements: [{ check: "full_disk_access", kind: "permission" }],
    value: {
      answer:
        "Four hours in your editor and one in the browser, most of it in the morning.",
      ask: "What did I spend most time on yesterday?",
    },
  },
  kind: "screen",
  label: "Screen Time",
  onMap: {
    about:
      "Which apps and sites you use, on all your devices. Never what’s in them.",
    group: 2,
    noun: "event",
    order: 4,
  },
  activity: { name: "your screen time" },
  macOnly: true,
  name: "screen",
  newest: newestScreen,
  read: readScreen,
  silentAfter: 24 * HOUR,
  stints: readScreen,
  store: {
    copies: "events",
    copy: () => ({ chatRows: 0, messages: copyScreen() }),
  },
};
