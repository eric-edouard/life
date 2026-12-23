import { MIN } from "../../../core/clock";
import { oneAtATime } from "../../../core/lock";
import { settings } from "../../../core/settings";
import { SOURCES } from "../../../memory/units/sources";
import type { OverviewAction } from "../../../wire/overview";
import type { SetupRunner } from "../../platform/children";
import { openInBrowser } from "../../platform/children";
import { WINDOWS_HOST } from "../../platform/host-platform-windows";
import type { whatsappLive } from "../../platform/whatsapp-live";
import { runImport } from "./export-upload";

// What a button of the computer overview does on Windows: the same setup commands and pages the tray and setup already
// have. The host names the action; the page only passes it back.

/** The source an integration's id names, when Windows can turn it on: no Mac app, no bridged network, none linked by a code. */
const sourceHere = (integration: string) =>
  SOURCES.find(
    (s) =>
      `source:${s.name}` === integration &&
      s.macOnly !== true &&
      s.retired !== true &&
      s.bridge === undefined &&
      s.linked === undefined
  )?.name;

/** What a press came to: a page of setup to show, or why it did not work. Neither: done. */
export interface Pressed {
  /** Done, and what an import could not read. */
  note?: string;
  /** One of setup's pages (`WINDOWS_PAGES`). */
  page?: string;
  why?: string;
}

const NOT_HERE: Pressed = { why: "Life can’t do this on Windows." };
/** How long a save may run: a hung one never holds up the next. */
const SAVE_MS = MIN;
/** An address, never a flag of the command it is given to. */
const GOOGLE_ACCOUNT = /^[^\s-]\S*@\S+$/u;

export function overviewActions({
  onMutate,
  open = openInBrowser,
  retry = () => Promise.resolve(false),
  run,
  whatsapp,
}: {
  onMutate: (() => void) | undefined;
  open?: (url: string) => Promise<boolean>;
  /** Starts one of the supervisor's children again; false when it runs none of that name, or keeps it stopped. */
  retry?: (part: string) => Promise<boolean>;
  run: SetupRunner;
  whatsapp:
    | Pick<ReturnType<typeof whatsappLive>, "command" | "hasArchive" | "status">
    | undefined;
}) {
  /** Each save writes the whole list of sources: the next one reads it only once this one is in. */
  const inTurn = oneAtATime();

  /** WhatsApp's link tried again, with the archive that holds it when that stopped. One already coming back is left alone. */
  async function linkAgain() {
    if (whatsapp === undefined) {
      return false;
    }
    return (await whatsapp.command("sync"))
      ? whatsapp.hasArchive() || (await retry("archive"))
      : ["connected", "starting"].includes(whatsapp.status().state);
  }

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
        return WINDOWS_HOST.setupPage(does.page)
          ? { page: does.page }
          : NOT_HERE;
      }
      // Both are setup's Sources page: its WhatsApp part links by a code and imports an exported chat.
      case "older_chats": {
        return { page: "sources" };
      }
      case "sign_in": {
        // A first Google account's address is asked for there too.
        if (
          does.with === "whatsapp" ||
          (does.with === "google" && does.account === null)
        ) {
          return { page: "sources" };
        }
        // No bridge runs on Windows.
        if (does.with !== "google" || does.account === null) {
          return NOT_HERE;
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
        const name = sourceHere(does.integration);
        if (name === undefined) {
          return NOT_HERE;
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
        return why === undefined ? {} : { why: why.replace("Not done: ", "") };
      }
      case "retry": {
        // Windows links WhatsApp itself; every other part is a child of the supervisor's.
        return (
          does.part === "whatsapp" ? await linkAgain() : await retry(does.part)
        )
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
        // `activity` and `import` are the page's own. `permission` is macOS's. A browser gives no
        // recordings' folder: the tray's Imports asks for it.
        break;
      }
    }
    return NOT_HERE;
  };
}
