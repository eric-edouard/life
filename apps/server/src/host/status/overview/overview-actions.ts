import { MIN } from "../../../core/clock";
import { oneAtATime } from "../../../core/lock";
import { refusalDetailOf } from "../../../core/refused";
import { settings } from "../../../core/settings";
import { SOURCES } from "../../../memory/units/sources";
import type { OverviewAction } from "../../../wire/overview";
import { hostPlatform } from "../../platform/host-platform";
import type {
  HostPlatform,
  SetupRunner,
} from "../../platform/host-platform-contract";
import { runImport } from "./export-upload";

// What a button of the shared computer overview does on Mac or Windows: the same setup commands and pages the host
// already has. The host names the action; the page only passes it back.

/** The source an integration's id names, when this computer (or a paired satellite for Photos) can turn it on. */
const sourceHere = (integration: string, allowMacOnly: boolean) =>
  SOURCES.find(
    (s) =>
      integration ===
        (s.bridge ? `network:${s.bridge.name}` : `source:${s.name}`) &&
      (allowMacOnly ||
        s.macOnly !== true ||
        (s.photos !== undefined &&
          settings().photos?.source === "satellite")) &&
      s.retired !== true
  )?.name;

/** What a press came to: a page of setup to show, or why it did not work. Neither: done. */
export interface Pressed {
  /** Done, and what an import could not read. */
  note?: string;
  /** One of setup's pages supported by this host. */
  page?: string;
  why?: string;
}

const notHereOf = (isMac: boolean): Pressed => ({
  why: isMac
    ? "Life can’t do this on this Mac."
    : "Life can’t do this on Windows.",
});
/** How long a save may run: a hung one never holds up the next. */
const SAVE_MS = MIN;
/** An address, never a flag of the command it is given to. */
const GOOGLE_ACCOUNT = /^[^\s-]\S*@\S+$/u;

export function overviewActions({
  onMutate,
  open = hostPlatform.openInBrowser,
  platform = hostPlatform,
  retry = () => Promise.resolve(false),
  run,
}: {
  onMutate: (() => void) | undefined;
  open?: (url: string) => Promise<boolean>;
  platform?: Pick<HostPlatform, "asksFullDiskAccess" | "setupPage">;
  /** Starts one of the supervisor's children again; false when it runs none of that name, or keeps it stopped. */
  retry?: (part: string) => Promise<boolean>;
  run: SetupRunner;
}) {
  const isMac = platform.asksFullDiskAccess;
  const notHere = notHereOf(isMac);
  /** Each save writes the whole list of sources: the next one reads it only once this one is in. */
  const inTurn = oneAtATime();

  /** One setup command; a page it opens (Google's) opens in his browser. */
  async function setUp(
    args: string[],
    otherwise: string,
    signal?: AbortSignal
  ): Promise<Pressed> {
    const { code, error } = await run(
      args,
      undefined,
      (line) => {
        if (line.startsWith("open: https://")) {
          void open(line.slice(6).trim());
        }
      },
      signal
    );
    if (code !== 0) {
      return {
        why: signal?.aborted === true ? otherwise : (error ?? otherwise),
      };
    }
    onMutate?.();
    return {};
  }

  /** `signal`: the page's own. Only a sign-in, which waits on him in a browser, stops with it. */
  return async (
    does: OverviewAction,
    signal: AbortSignal,
    isConfirmed = false
  ): Promise<Pressed> => {
    switch (does.kind) {
      case "page": {
        return platform.setupPage(does.page) ? { page: does.page } : notHere;
      }
      // Setup's Messaging page connects each network and imports an exported WhatsApp chat.
      case "older_chats": {
        return { page: "messaging" };
      }
      case "sign_in": {
        if (does.with !== "google") {
          return { page: "messaging" };
        }
        // A first Google account's address is asked for there.
        if (does.account === null) {
          return { page: "sources" };
        }
        return GOOGLE_ACCOUNT.test(does.account)
          ? await setUp(
              ["connect-google", does.account],
              "Google sign-in didn’t finish.",
              signal
            )
          : { why: "This isn’t an email address." };
      }
      case "turn_on": {
        const name = sourceHere(does.integration, isMac);
        if (name === undefined) {
          return notHere;
        }
        return await inTurn(() =>
          setUp(
            [
              "settings",
              "set",
              "sources",
              JSON.stringify([...new Set([...settings().sources, name])]),
              "--setup",
            ],
            "Life couldn’t turn this on.",
            AbortSignal.timeout(SAVE_MS)
          )
        );
      }
      case "choose": {
        const { why } = await inTurn(() =>
          setUp(
            [
              "settings",
              "choose",
              does.control,
              does.choice,
              ...(isConfirmed ? ["--confirmed"] : []),
            ],
            "Life couldn’t save this.",
            AbortSignal.timeout(SAVE_MS)
          )
        );
        return why === undefined ? {} : { why: refusalDetailOf(why) };
      }
      case "retry": {
        return (await retry(does.part))
          ? {}
          : { why: "Life couldn’t start this again." };
      }
      case "continue_import": {
        const { isRefused: _, ...end } = await runImport(run, [
          "--continue",
          does.source,
        ]);
        return end;
      }
      case "activity":
      case "import":
      case "import_recordings":
      case "permission": {
        // `activity` and `import` are the page's own. On macOS, `permission` and `import_recordings` are handled
        // natively by the Mac app window's `lifeHost` bridge; on Windows, the tray's Imports asks for recordings.
        break;
      }
    }
    return notHere;
  };
}
