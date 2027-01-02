import { describe, expect, it } from "bun:test";
import { runInNewContext } from "node:vm";

import { z } from "zod";

import { otaLandingHtml, versionInPage } from "./ota-page";
import type {
  InstallView,
  PageBuild,
  PageMaking,
  PageStatus,
  PhoneReport,
} from "./ota-view";
import {
  agoOf,
  buildLabelOf,
  changesSinceOf,
  detectPhoneModelOf,
  improvementsOf,
  installViewOf,
  makingViewOf,
  phoneRowsOf,
} from "./ota-view";

const NOW = Date.parse("2026-12-16T12:00:00Z");
const MINUTE_MS = 60_000;
const SECOND_MS = 1000;
const MINUTES_AGO_FAR = 40;
const OPEN_NUDGE_MINUTES = 4;
const HALF = 0.5;
const SENT = 5;
const TOTAL = 10;
const NO_START_S = 50;
const STILL_ASKING_S = 10;
const MINUTES_PER_HOUR = 60;
const HOURS = 3;
const DAYS = 2;
const HOURS_PER_DAY = 24;

const ago = (minutes: number): string =>
  new Date(NOW - minutes * MINUTE_MS).toISOString();

const latest: PageBuild = {
  build: "20261216.1100",
  builtAt: ago(MINUTES_PER_HOUR),
  bytes: 1,
  changes: [],
  commit: "abc1234",
  installUrl: "itms-services://latest",
};

const statusWith = (part: PageStatus): PageStatus => ({
  latest,
  ...part,
});

/** A phone on `build`, last seen `minutes` ago and running it since `since` minutes ago. */
const phoneOn = (
  build: string,
  minutes = 1,
  since = minutes,
  model = "iPhone18,3"
): PhoneReport => ({
  build,
  model,
  runningSince: ago(since),
  seenAt: ago(minutes),
});

const downloaded = (minutes: number): { at: string; build: string } => ({
  at: ago(minutes),
  build: latest.build,
});

describe("installViewOf: where his phone stands", () => {
  it("names an unreachable Mac and a page with no build", () => {
    expect(installViewOf(undefined, 0, NOW)).toMatchObject({
      action: { href: "/", label: "Try again" },
      title: "Can't reach your Mac",
      tone: "flag",
    });
    expect(installViewOf(statusWith({ latest: undefined }), 0, NOW).title).toBe(
      "No build yet"
    );
  });

  it("tells not installed, behind, current, ahead and unknown apart", () => {
    const view = (phone: PhoneReport | "none" | undefined): InstallView =>
      installViewOf(
        statusWith({
          phones:
            phone === undefined ? undefined : phone === "none" ? [] : [phone],
        }),
        0,
        NOW
      );
    expect(view("none")).toMatchObject({
      action: { label: "Install Life", primary: true },
      title: "Not installed",
    });
    expect(view(phoneOn("20261215.0900"))).toMatchObject({
      action: { href: latest.installUrl, label: "Update", primary: true },
      detail: "Newer than your iPhone's build.",
      title: "Update ready",
    });
    expect(view(phoneOn(latest.build))).toMatchObject({
      action: { label: "Reinstall", primary: false },
      title: "Up to date",
      tone: "ok",
    });
    expect(view(phoneOn("20261217.0100")).title).toBe("Ahead of this page");
    expect(view(undefined)).toMatchObject({
      action: { label: "Install", primary: true },
      title: "Ready to install",
    });
  });
});

describe("ota-over-testflight: an iPhone running Life from TestFlight", () => {
  // regression case: ota-over-testflight (30 Dec 2026: "Life" is Already Installed, whatever the page's version)
  const duo: PhoneReport = {
    ...phoneOn("20261216.0900", 1, 1, "iPhone19,4"),
    isTestFlight: true,
  };
  const other = phoneOn("20261216.0900");
  const viewOn = (
    part: PageStatus,
    current = duo.model,
    picked = duo.model
  ): InstallView =>
    installViewOf(
      statusWith({ phones: [duo, other], ...part }),
      0,
      NOW,
      current,
      picked
    );

  it("is sent to TestFlight, even while the Mac is too old or the phone is silent", () => {
    const silent = { ...duo, seenAt: ago(DAYS * HOURS_PER_DAY * 60) };
    for (const part of [
      {},
      { host: { state: "too_old" as const } },
      { phones: [silent, other] },
    ]) {
      expect(viewOn(part)).toMatchObject({
        action: { href: "itms-beta://", label: "Open TestFlight" },
        other: { href: latest.installUrl, primary: false },
        title: "Updates come from TestFlight",
      });
    }
  });

  it("is never called behind, and the other iPhone still updates from the page", () => {
    const [first, second] = phoneRowsOf(latest, [duo, other], NOW);
    expect(first).toMatchObject({
      note: "From TestFlight · seen 1 min ago",
      tone: "quiet",
    });
    expect(second).toMatchObject({ tone: "flag" });
    expect(viewOn({}, other.model, other.model).action?.href).toBe(
      latest.installUrl
    );
    expect(viewOn({}, other.model).action).toBeUndefined();
  });

  it("follows a real download once Life was removed", () => {
    const status = (minutes: number): PageStatus => ({
      lastDownload: { ...downloaded(minutes), model: duo.model },
      phones: [{ ...duo, seenAt: ago(MINUTES_PER_HOUR) }, other],
    });
    expect(viewOn(status(0)).title).toBe("Installing on iPhone Duo");
    expect(viewOn(status(MINUTES_AGO_FAR)).title).toBe("Current build unknown");
  });
});

describe("changesSinceOf: the difference from his iPhone's build", () => {
  const withChanges: PageBuild = {
    ...latest,
    changes: [
      { at: "2026-12-16T10:30:00Z", sha: "c3", subject: "Third" },
      { at: "2026-12-16T09:30:00Z", sha: "c2", subject: "Second" },
      { at: "2026-12-15T08:00:00Z", sha: "c1", subject: "First" },
    ],
  };
  it("counts the changes made after a build and names them in the update", () => {
    expect(changesSinceOf(withChanges, "20261216.0900")).toBe("2 changes");
    expect(changesSinceOf(withChanges, "20261216.1000")).toBe("1 change");
    expect(changesSinceOf(withChanges, "20261216.1100")).toBe("");
    expect(changesSinceOf(withChanges, "1.2")).toBe("");
    expect(
      installViewOf(
        statusWith({ latest: withChanges, phones: [phoneOn("20261216.0900")] }),
        0,
        NOW
      ).detail
    ).toBe("2 changes since your iPhone's build.");
  });
});

describe("installViewOf: an install from tap to first report", () => {
  it("follows a tap, the manifest read and the download with its share", () => {
    const tapped = NOW - STILL_ASKING_S * SECOND_MS;
    const asking = installViewOf(statusWith({ phones: [] }), tapped, NOW);
    expect(asking.action).toBeUndefined();
    expect(asking).toMatchObject({ isLive: true, title: "Asking your iPhone" });
    expect(
      installViewOf(
        statusWith({ phones: [] }),
        NOW - NO_START_S * SECOND_MS,
        NOW
      ).title
    ).toBe("Not installed");
    expect(
      installViewOf(
        statusWith({ progress: { at: ago(0), kind: "asked" } }),
        tapped,
        NOW
      ).title
    ).toBe("Starting the download");
    expect(
      installViewOf(
        statusWith({
          progress: {
            at: ago(0),
            kind: "downloading",
            sent: SENT,
            total: TOTAL,
          },
        }),
        tapped,
        NOW
      )
    ).toMatchObject({
      fill: HALF,
      isLive: true,
      step: 0,
      title: "Downloading 50%",
    });
  });

  it("offers a retry after a cut that followed his tap", () => {
    const view = installViewOf(
      statusWith({ progress: { at: ago(0), kind: "cut" } }),
      NOW - SECOND_MS,
      NOW
    );
    expect(view).toMatchObject({
      action: { label: "Try again" },
      title: "Download stopped",
      tone: "flag",
    });
  });
});

describe("installViewOf: after the download", () => {
  it("installs, nudges to open Life, then confirms by the phone's own report", () => {
    const installing = installViewOf(
      statusWith({
        lastDownload: downloaded(1),
        phones: [phoneOn("20261215.0900")],
      }),
      0,
      NOW
    );
    expect(installing).toMatchObject({
      isLive: true,
      step: 1,
      title: "Installing",
    });
    // iOS reports nothing while it installs: the page says what it knows and where iOS shows its progress.
    expect(installing.detail).toMatch(
      /^Downloaded [\d.]+ MB 1 min ago\. .*Home Screen icon/u
    );
    expect(
      installViewOf(
        statusWith({
          lastDownload: downloaded(OPEN_NUDGE_MINUTES),
          phones: [phoneOn("20261215.0900")],
        }),
        0,
        NOW
      )
    ).toMatchObject({ isLive: true, step: 2, title: "Open Life to finish" });
    expect(
      installViewOf(
        statusWith({
          lastDownload: downloaded(OPEN_NUDGE_MINUTES),
          phones: [phoneOn(latest.build, 1)],
        }),
        0,
        NOW
      )
    ).toMatchObject({ isLive: false, step: 3, title: "Installed", tone: "ok" });
  });

  it("never takes one iPhone's build for another's install", () => {
    const behind = "20261215.0900";
    // One phone ran the newest build long before the download; the other is still behind.
    const ahead = phoneOn(latest.build, 1, MINUTES_AGO_FAR * 2, "iPhone19,4");
    const waiting = installViewOf(
      statusWith({
        lastDownload: downloaded(OPEN_NUDGE_MINUTES),
        phones: [ahead, phoneOn(behind, 3)],
      }),
      0,
      NOW
    );
    expect(waiting).toMatchObject({ step: 2, title: "Open Life to finish" });
    // Then the second phone switches to it after the download.
    expect(
      installViewOf(
        statusWith({
          lastDownload: downloaded(OPEN_NUDGE_MINUTES),
          phones: [ahead, phoneOn(latest.build, 1, 2)],
        }),
        0,
        NOW
      )
    ).toMatchObject({
      detail: "iPhone 17 reported the new build.",
      title: "Installed",
    });
  });

  it("names the phone behind, and is up to date only when every phone is", () => {
    const two = (build: string): PageStatus =>
      statusWith({
        phones: [
          phoneOn(latest.build, 1, 1, "iPhone19,4"),
          phoneOn(build, MINUTES_AGO_FAR),
        ],
      });
    expect(installViewOf(two("20261215.0900"), 0, NOW)).toMatchObject({
      detail: "Newer than iPhone 17's build.",
      title: "Update ready",
    });
    expect(installViewOf(two(latest.build), 0, NOW)).toMatchObject({
      detail: "All 2 iPhones run the newest build.",
      title: "Up to date",
    });
  });

  it("lists each phone with its build, flagging the one behind", () => {
    expect(
      phoneRowsOf(
        latest,
        [
          phoneOn(latest.build, 1, 1, "iPhone19,4"),
          phoneOn("20261215.0900", MINUTES_PER_HOUR * HOURS),
          phoneOn("20261215.0900", 1, 1, "unknown"),
        ],
        NOW
      )
    ).toEqual([
      {
        build: buildLabelOf(latest.build),
        model: "iPhone19,4",
        name: "iPhone Duo",
        note: "Newest · seen 1 min ago",
        tone: "ok",
      },
      {
        build: buildLabelOf("20261215.0900"),
        model: "iPhone18,3",
        name: "iPhone 17",
        note: "Behind · seen 3 h ago",
        tone: "flag",
      },
      {
        build: buildLabelOf("20261215.0900"),
        model: "unknown",
        name: "Unknown iPhone",
        note: "Behind · seen 1 min ago",
        tone: "flag",
      },
    ]);
  });

  it("detects the viewing iPhone from screen size and focuses the stage per phone", () => {
    const phones = [
      phoneOn(latest.build, 1, 1, "iPhone19,4"),
      phoneOn("20261215.0900", 5, 5, "iPhone18,3"),
    ];
    // iPhone 17 logical screen (402x874 @ 3x) matches iPhone18,3.
    expect(
      detectPhoneModelOf({ dpr: 3, height: 874, width: 402 }, phones)
    ).toBe("iPhone18,3");
    // Unfolded iPhone Duo (near-square wide mobile) matches iPhone19,4.
    expect(
      detectPhoneModelOf({ dpr: 3, height: 960, width: 720 }, phones)
    ).toBe("iPhone19,4");
    // Folded iPhone Duo (distinct narrow screen) matches iPhone19,4.
    expect(
      detectPhoneModelOf({ dpr: 3, height: 790, width: 380 }, phones)
    ).toBe("iPhone19,4");
    // Desktop Mac screens (1440x900@2x and 1024x768@1x) do not pretend to be a phone.
    expect(
      detectPhoneModelOf({ dpr: 2, height: 900, width: 1440 }, phones)
    ).toBeUndefined();
    expect(
      detectPhoneModelOf({ dpr: 1, height: 768, width: 1024 }, phones)
    ).toBeUndefined();
    expect(
      detectPhoneModelOf(
        { dpr: 2, height: 768, isTouch: false, width: 1024 },
        phones
      )
    ).toBeUndefined();

    // Viewing on iPhone Duo (already up to date) shows Up to date for iPhone Duo.
    expect(
      installViewOf(statusWith({ phones }), 0, NOW, "iPhone19,4", "iPhone19,4")
    ).toMatchObject({
      action: { label: "Reinstall on iPhone Duo", primary: false },
      detail: "iPhone Duo runs the newest build.",
      title: "Up to date",
      tone: "ok",
    });

    // After Duo installs, still-behind iPhone 17 sees Update ready (never Duo's Installed state).
    expect(
      installViewOf(
        statusWith({
          lastDownload: { ...downloaded(1), model: "iPhone19,4" },
          phones: [
            phoneOn(latest.build, 1, 0, "iPhone19,4"),
            phoneOn("20261215.0900", 5, 5, "iPhone18,3"),
          ],
        }),
        0,
        NOW,
        "iPhone18,3",
        "iPhone18,3"
      )
    ).toMatchObject({
      action: { label: "Update iPhone 17", primary: true },
      title: "Update ready",
    });

    // Even when a concurrent download is untagged (no model), Duo's heartbeat never confirms iPhone 17.
    expect(
      installViewOf(
        statusWith({
          lastDownload: downloaded(1),
          phones: [
            phoneOn(latest.build, 1, 0, "iPhone19,4"),
            phoneOn("20261215.0900", 5, 5, "iPhone18,3"),
          ],
        }),
        0,
        NOW,
        "iPhone18,3",
        "iPhone18,3"
      )
    ).toMatchObject({
      isLive: true,
      step: 1,
      title: "Installing",
    });

    // Tapping iPhone 17 while viewing on iPhone Duo shows iPhone 17's behind state with no wrong-phone Install button.
    const inspecting = installViewOf(
      statusWith({ phones }),
      0,
      NOW,
      "iPhone19,4",
      "iPhone18,3"
    );
    expect(inspecting).toMatchObject({
      title: "iPhone 17 is behind",
      tone: "flag",
    });
    expect(inspecting.action).toBeUndefined();

    // Download tagged with iPhone18,3 names iPhone 17 and only confirms when iPhone18,3 reports the new build.
    expect(
      installViewOf(
        statusWith({
          lastDownload: {
            ...downloaded(OPEN_NUDGE_MINUTES),
            model: "iPhone18,3",
          },
          phones,
        }),
        0,
        NOW,
        "iPhone18,3",
        "iPhone18,3"
      )
    ).toMatchObject({
      isLive: true,
      step: 2,
      title: "Open Life on iPhone 17",
    });
  });

  it("forgets an old download: a report from before it proves nothing", () => {
    expect(
      installViewOf(
        statusWith({
          lastDownload: { at: ago(MINUTES_AGO_FAR), build: latest.build },
          phones: [phoneOn("20261215.0900")],
        }),
        0,
        NOW
      ).title
    ).toBe("Update ready");
    expect(
      installViewOf(
        statusWith({
          lastDownload: { at: ago(1), build: latest.build },
          phones: [phoneOn(latest.build, 2)],
        }),
        0,
        NOW
      ).title
      // A reinstall of the build it already ran: nothing to follow, it stays up to date.
    ).toBe("Up to date");
  });
});

describe("the next build on its way", () => {
  const making = (part: Partial<PageMaking>): PageMaking => ({
    isRunning: true,
    startedAt: ago(HOURS),
    step: "github",
    stepAt: ago(1),
    ...part,
  });
  it("names the step its job reported, and nothing without a job", () => {
    expect(makingViewOf(statusWith({}), NOW)).toBeUndefined();
    expect(makingViewOf(statusWith({ making: making({}) }), NOW)).toMatchObject(
      {
        detail: "Next build · 3 min so far",
        done: 0,
        title: "Compiling on GitHub",
      }
    );
    const signing = statusWith({
      latest: { ...latest, tookMs: SENT * MINUTE_MS },
      making: making({ step: "sign" }),
    });
    expect(makingViewOf(signing, NOW)).toMatchObject({
      detail: "Next build · 3 min so far · last one took 5 min",
      done: 2,
      title: "Signing on your Mac",
    });
    expect(
      makingViewOf(statusWith({ making: making({ step: "mac" }) }), NOW)
    ).toMatchObject({ done: 0, title: "Compiling on your Mac" });
  });

  it("says a job that died stopped, then forgets it", () => {
    const stopped = (minutes: number): PageStatus =>
      statusWith({
        making: making({ isRunning: false, stepAt: ago(minutes) }),
      });
    expect(makingViewOf(stopped(1), NOW)).toMatchObject({
      title: "The next build stopped",
      tone: "flag",
    });
    expect(makingViewOf(stopped(MINUTES_PER_HOUR + 1), NOW)).toBeUndefined();
  });
});

describe("improvementsOf: what is new for his iPhone", () => {
  it("gathers every build his iPhone missed, each line once, polish only when alone", () => {
    const build: PageBuild = {
      ...latest,
      earlier: [
        { build: "20261216.1000", notes: "- Two\n- One\n- Fixes and polish" },
        { build: "20261216.0900", notes: "- Already there" },
      ],
      notes: "- One",
    };
    expect(improvementsOf(build, "20261216.0900")).toStrictEqual([
      "One",
      "Two",
    ]);
    expect(improvementsOf(build, latest.build)).toStrictEqual(["One"]);
    expect(improvementsOf(build, "")).toStrictEqual(["One"]);
    expect(
      improvementsOf({ ...latest, notes: "- Fixes and polish" }, "")
    ).toStrictEqual(["Fixes and polish"]);
  });
});

describe("the page", () => {
  it("carries a version that changes with the page", () => {
    const version = versionInPage(otaLandingHtml({ title: "Life" }));
    expect(version).not.toBe("");
    expect(versionInPage(otaLandingHtml({ title: "Other" }))).not.toBe(version);
  });

  it("embeds the next build's view too", () => {
    const script = otaLandingHtml({ title: "Life" }).split("<script>")[1] ?? "";
    const result = z
      .object({ title: z.string() })
      .nullable()
      .parse(
        runInNewContext(
          `${script.split("const $ =")[0]}\n;improvementsOf(latest, ""); makingViewOf(status, now)`,
          {
            latest,
            now: NOW,
            status: {
              making: {
                isRunning: true,
                startedAt: ago(1),
                step: "publish",
                stepAt: ago(0),
              },
            },
          }
        )
      );
    expect(result?.title).toBe("Putting it on this page");
  });
});

describe("the page's script", () => {
  it("embeds the tested view as written and runs", () => {
    const html = otaLandingHtml({ title: "Life" });
    const script = html.split("<script>")[1]?.split("</script>")[0] ?? "";
    const behind = statusWith({
      latest: {
        ...latest,
        changes: [{ at: ago(1), sha: "c1", subject: "One" }],
      },
      phones: [phoneOn("20261216.0900")],
    });
    const duo = phoneOn("20261216.0900", 1, 1, "iPhone19,4");
    const testFlight = statusWith({ phones: [{ ...duo, isTestFlight: true }] });
    const ViewResultSchema = z.object({
      detail: z.string(),
      title: z.string(),
    });
    const [emptyView, behindView, testFlightView] = z
      .tuple([ViewResultSchema, ViewResultSchema, ViewResultSchema])
      .parse(
        runInNewContext(
          `${script.split("const $ =")[0]}\n;[installViewOf(empty, 0, now), installViewOf(behind, 0, now), installViewOf(testFlight, 0, now, duoModel)]`,
          {
            behind,
            duoModel: duo.model,
            empty: statusWith({ phones: [] }),
            now: NOW,
            testFlight,
          }
        )
      );
    expect(emptyView.title).toBe("Not installed");
    expect(behindView.detail).toBe("1 change since your iPhone's build.");
    expect(testFlightView.title).toBe("Updates come from TestFlight");
    expect(html).toContain('rel="manifest"');
    expect(html).toContain('rel="apple-touch-icon"');
    expect(html).not.toContain("—");
  });

  it("names a build by when it was made, any other as written", () => {
    expect(buildLabelOf("20261216.0905")).toBe(
      new Date("2026-12-16T09:05:00Z").toLocaleString("en-GB", {
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        month: "short",
      })
    );
    expect(buildLabelOf("dev")).toBe("dev");
  });

  it("says how long ago in his words", () => {
    expect(agoOf(ago(0), NOW)).toBe("just now");
    expect(agoOf(ago(HOURS * MINUTES_PER_HOUR), NOW)).toBe("3 h ago");
    expect(agoOf(ago(DAYS * HOURS_PER_DAY * MINUTES_PER_HOUR), NOW)).toBe(
      "2 d ago"
    );
  });
});

describe("host compatibility and silent phones", () => {
  const QUIET_NIGHT_HOURS = 7;
  const SILENT_HOURS = 13;

  it("blocks primary install when the main Mac host is too old and shows a quiet escape hatch", () => {
    const viewWithNeeded = installViewOf(
      statusWith({
        host: {
          currentVersion: "1.5.0",
          neededVersion: "1.6.0",
          state: "too_old",
        },
        phones: [phoneOn("20261215.0900")],
      }),
      0,
      NOW
    );
    expect(viewWithNeeded).toMatchObject({
      action: {
        href: latest.installUrl,
        label: "Install anyway",
        primary: false,
      },
      isLive: false,
      title: "Waiting for your Mac",
      tone: "flag",
    });
    expect(viewWithNeeded.detail).toContain("Life 1.5.0");
    expect(viewWithNeeded.detail).toContain("Life 1.6.0 or newer");
    expect(viewWithNeeded.detail).toContain(
      "your recordings wait on your iPhone"
    );
    expect(viewWithNeeded.detail).toContain("You don't need to do anything");

    const viewUnknownNeeded = installViewOf(
      statusWith({
        host: { currentVersion: "1.5.0", state: "too_old" },
        phones: [phoneOn("20261215.0900")],
      }),
      0,
      NOW
    );
    expect(viewUnknownNeeded.title).toBe("Waiting for your Mac");
    expect(viewUnknownNeeded.detail).toContain("Life 1.5.0");
    expect(viewUnknownNeeded.detail).not.toContain("undefined");
    expect(viewUnknownNeeded.action?.primary).toBe(false);
  });

  it("does not offer Install anyway when the phone already reports or downloaded the newest build", () => {
    const alreadyRunning = installViewOf(
      statusWith({
        host: {
          currentVersion: "1.5.0",
          neededVersion: "1.6.0",
          state: "too_old",
        },
        phones: [phoneOn(latest.build, 2, 2, "iPhone18,3")],
      }),
      0,
      NOW,
      "iPhone18,3",
      "iPhone18,3"
    );
    expect(alreadyRunning).toMatchObject({
      isLive: false,
      title: "Waiting for your Mac",
      tone: "flag",
    });
    expect(alreadyRunning.action).toBeUndefined();
    expect(alreadyRunning.detail).toContain("already has this build");
    expect(alreadyRunning.detail).toContain("Life 1.6.0 or newer");
    expect(alreadyRunning.detail).toContain("recordings wait on your iPhone");

    // Phone's own recorded download was the newest build, even though its last report is older.
    const alreadyDownloaded = installViewOf(
      statusWith({
        host: {
          currentVersion: "1.5.0",
          neededVersion: "1.6.0",
          state: "too_old",
        },
        lastDownload: {
          at: ago(MINUTES_AGO_FAR),
          build: latest.build,
          model: "iPhone18,3",
        },
        phones: [phoneOn("20261215.0900", 50, 50, "iPhone18,3")],
      }),
      0,
      NOW,
      "iPhone18,3",
      "iPhone18,3"
    );
    expect(alreadyDownloaded.title).toBe("Waiting for your Mac");
    expect(alreadyDownloaded.action).toBeUndefined();
    expect(alreadyDownloaded.detail).toContain("already has this build");
    expect(alreadyDownloaded.detail).toContain("Life 1.6.0 or newer");

    // It reported its old build after that download: the install failed, so it does not have the new one.
    const installFailed = installViewOf(
      statusWith({
        host: { currentVersion: "1.5.0", state: "too_old" },
        lastDownload: {
          at: ago(MINUTES_AGO_FAR),
          build: latest.build,
          model: "iPhone18,3",
        },
        phones: [phoneOn("20261215.0900", 5, 5, "iPhone18,3")],
      }),
      0,
      NOW,
      "iPhone18,3",
      "iPhone18,3"
    );
    expect(installFailed.detail).not.toContain("already has this build");
    expect(installFailed.action?.label).toBe("Install anyway");
  });

  it("says when the host version could not be checked without claiming match or too old", () => {
    const view = installViewOf(
      statusWith({
        host: { state: "unknown" },
        phones: [phoneOn("20261215.0900")],
      }),
      0,
      NOW
    );
    expect(view).toMatchObject({
      action: { label: "Install anyway", primary: false },
      title: "Couldn't check your Mac",
      tone: "flag",
    });
    expect(view.detail).toContain(
      "can't tell which version of Life your Mac has"
    );
    expect(view.detail).toContain("If it's too old");
  });

  it("returns to normal when the host is compatible", () => {
    const view = installViewOf(
      statusWith({
        host: { currentVersion: "1.6.0", state: "compatible" },
        phones: [phoneOn("20261215.0900")],
      }),
      0,
      NOW
    );
    expect(view).toMatchObject({
      action: { label: "Update", primary: true },
      title: "Update ready",
    });
  });

  it("keeps a phone seen 7 h ago known, and marks one past 12 h or older than its own download unknown", () => {
    const quietNightPhone = phoneOn(
      "20261215.0900",
      QUIET_NIGHT_HOURS * MINUTES_PER_HOUR,
      QUIET_NIGHT_HOURS * MINUTES_PER_HOUR,
      "iPhone18,3"
    );
    expect(phoneRowsOf(latest, [quietNightPhone], NOW)).toEqual([
      {
        build: buildLabelOf("20261215.0900"),
        model: "iPhone18,3",
        name: "iPhone 17",
        note: "Behind · seen 7 h ago",
        tone: "flag",
      },
    ]);

    const silentPhone = phoneOn(
      "20261215.0900",
      SILENT_HOURS * MINUTES_PER_HOUR,
      SILENT_HOURS * MINUTES_PER_HOUR,
      "iPhone18,3"
    );
    const silentView = installViewOf(
      statusWith({ phones: [silentPhone] }),
      0,
      NOW,
      "iPhone18,3",
      "iPhone18,3"
    );
    expect(silentView).toMatchObject({
      action: { label: "Install on iPhone 17", primary: true },
      title: "Current build unknown",
      tone: "quiet",
    });
    expect(silentView.detail).toContain("13 h ago");
    expect(silentView.detail).not.toContain("20261215");

    const silentRows = phoneRowsOf(latest, [silentPhone], NOW);
    expect(silentRows).toEqual([
      {
        build: "Build unknown",
        model: "iPhone18,3",
        name: "iPhone 17",
        note: "Last reported 13 h ago",
        tone: "quiet",
      },
    ]);

    // A phone whose last report is older than its own recorded download is also unknown.
    const olderThanDownload = phoneOn("20261215.0900", 50, 50, "iPhone18,3");
    const recordedDownload = {
      at: ago(MINUTES_AGO_FAR),
      build: latest.build,
      model: "iPhone18,3",
    };
    const staleRows = phoneRowsOf(
      latest,
      [olderThanDownload],
      NOW,
      undefined,
      undefined,
      recordedDownload
    );
    expect(staleRows[0]).toMatchObject({
      build: "Build unknown",
      note: "Last reported 50 min ago",
      tone: "quiet",
    });

    // An unattributed download (no model) is never tied to a phone.
    const unattributedRows = phoneRowsOf(
      latest,
      [olderThanDownload],
      NOW,
      undefined,
      undefined,
      { at: ago(MINUTES_AGO_FAR), build: latest.build }
    );
    expect(unattributedRows[0]).toMatchObject({
      build: buildLabelOf("20261215.0900"),
      note: "Behind · seen 50 min ago",
      tone: "flag",
    });
  });

  it("embeds host compatibility and silent-phone logic cleanly in the page script", () => {
    const html = otaLandingHtml({ title: "Life" });
    const script = html.split("<script>")[1]?.split("</script>")[0] ?? "";
    const status = statusWith({
      host: { currentVersion: "1.5.0", state: "too_old" },
    });
    const phones = [phoneOn("20261215.0900", SILENT_HOURS * MINUTES_PER_HOUR)];
    const shown: unknown = runInNewContext(
      `${script.split("const $ =")[0]}\n;[installViewOf(${JSON.stringify(status)}, 0, ${NOW}).title, phoneRowsOf(${JSON.stringify(latest)}, ${JSON.stringify(phones)}, ${NOW})[0].build].join(" | ")`,
      {}
    );
    expect(shown).toBe("Waiting for your Mac | Build unknown");
  });
});
