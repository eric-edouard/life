import { realTime, SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { FeedAsset } from "./feed-asset";
import type {
  ActiveOffer,
  HostUpdateBusyReason,
  PhoneUpdateResult,
  UpdateMachine,
} from "./windows-update-feed";
import {
  AHEAD_REST_MS,
  defaultUpdateMachineOf,
  isNewerVersion,
  isSameOfferVersionChanged,
  isUpdateBarred,
  publishNonAvailableOffer,
  releaseNotesOf,
  syncPhoneUpdateOutcome,
  trayUpdateOf,
  UPDATE_MINUTES,
  updateErrorMessageOf,
  updateFailureReasonOf,
} from "./windows-update-feed";

export {
  applyUpdate,
  checkForUpdate,
  DEFAULT_VERSION,
  downloadUpdate,
  FEED_FILE,
  HANDOFF_GRACE_MS,
  isFreeCost,
  isNewerVersion,
  isSafeVersion,
  newestUpdateOf,
  PACKAGE_ID,
  readFeed,
  releaseNotesOf,
  UPDATE_DOWNLOAD_ERROR,
  UPDATE_MINUTES,
  UPDATE_VERIFY_ERROR,
  velopackRoot,
} from "./windows-update-feed";

// Velopack's updates, without its SDK: the installed app reads the release's feed (`releases.win.json`), offers any
// newer Full release through the native tray prompt with optional plain-text `ReleaseNotes` (Update or Later), and only
// after the user accepts that exact version downloads the package into Velopack's `packages`, checks its sha256 and
// size, and, once every child of the supervisor has stopped, hands it to `Update.exe`, which waits for the supervisor
// to exit and starts the new `life.exe` (the Mac's Sparkle, in Life.app).

/**
 * The update loop: at start and every six hours checks `releases.win.json` for a newer Full release and offers it via
 * the tray prompt (Update or Later) without downloading. Only when the user accepts that exact version does it download
 * and verify the package, then hand it to Quit at the first idle minute (`isIdle`: setup done, no nightly or import running).
 * Choosing Later dismisses the prompt until the user reopens it from the tray or the next scheduled check reminds them;
 * a newer published release supersedes any unaccepted or errored offer.
 */
export function updateLoopOf(
  {
    busyReason,
    isIdle,
    onActiveChange,
    onChange,
    onError,
    quit,
  }: {
    busyReason?: () => HostUpdateBusyReason | undefined;
    isIdle: () => boolean;
    onActiveChange?: (active: boolean) => void;
    onChange?: () => void;
    onError?: (error: unknown) => void;
    quit: (handoff: () => Promise<void>) => void;
  },
  machine: UpdateMachine = defaultUpdateMachineOf()
) {
  let offer: ActiveOffer | undefined;
  let promptSeq = 0;
  let checking: Promise<void> | undefined;
  let downloading: Promise<void> | undefined;
  let cancelDownload: AbortController | undefined;
  /** The package downloaded before he chose, or on its way (no `file` yet). */
  let ahead:
    | { asset: FeedAsset; cancel: AbortController; file?: string }
    | undefined;
  let aheadRestsUntil = 0;
  let minutes = 0;
  let lastCheckedAt: number | undefined;
  const skippedVersions = new Set<string>();
  const { phone } = machine;
  let installing: { version: string; attemptId?: string } | undefined;
  let lastReportedActive = false;
  const enabled = () => !phone || phone.enabled();
  const isActive = (): boolean =>
    installing !== undefined ||
    (offer !== undefined &&
      (offer.state === "downloading" || offer.state === "waiting_idle"));
  const syncActive = () => {
    const active = isActive();
    if (active !== lastReportedActive) {
      lastReportedActive = active;
      onActiveChange?.(active);
    }
  };
  type UpdateResult = PhoneUpdateResult;
  const isBarred = isUpdateBarred;
  const isAheadOf = (asset: FeedAsset) =>
    ahead?.asset.SHA256 === asset.SHA256 &&
    ahead.asset.FileName === asset.FileName;
  const dropAhead = () => {
    const dropped = ahead;
    ahead = undefined;
    aheadRestsUntil = 0;
    dropped?.cancel.abort();
    if (dropped?.file !== undefined) {
      machine.ahead
        ?.remove(dropped.file)
        .catch((error: unknown) => onError?.(error));
    }
  };
  /** Gets the package on offer ready while his switch is on. It never installs: only `accept` leads there. */
  const downloadAhead = () => {
    if (!machine.ahead || isBusyOffer()) {
      return;
    }
    if (
      !machine.ahead.enabled() ||
      (ahead && offer && !isAheadOf(offer.asset))
    ) {
      dropAhead();
    }
    if (
      offer?.state !== "available" ||
      ahead ||
      downloading ||
      realTime() < aheadRestsUntil ||
      !machine.ahead.enabled()
    ) {
      return;
    }
    const { enabled: isAheadOn, isFreeNetwork: isFree } = machine.ahead;
    const { asset } = offer;
    const cancel = new AbortController();
    const mine = { asset, cancel };
    ahead = mine;
    const isStillWanted = () => ahead === mine;
    const mayStillStart = () =>
      !downloading && offer?.state === "available" && isAheadOn();
    void (async () => {
      let run: Promise<void> | undefined;
      try {
        const isAllowed = await isFree();
        if (!isStillWanted()) {
          return;
        }
        // Windows takes a while to say, and an accept never waits for it: his own download may be running, or done.
        if (!isAllowed || !mayStillStart()) {
          ahead = undefined;
          aheadRestsUntil = isAllowed ? 0 : realTime() + AHEAD_REST_MS;
          return;
        }
        const arriving = machine.download(asset, cancel.signal);
        // An accept meanwhile waits for this one's end, then finds the file (`downloadUpdate`).
        run = arriving.then(
          () => undefined,
          () => undefined
        );
        downloading = run;
        const file = await arriving;
        if (isStillWanted()) {
          ahead = { ...mine, file };
          aheadRestsUntil = realTime() + AHEAD_REST_MS;
        }
      } catch (error) {
        if (!cancel.signal.aborted) {
          log("run.error", { ...errorOf(error), step: "windows-update.ahead" });
        }
        if (isStillWanted()) {
          ahead = undefined;
          aheadRestsUntil = realTime() + AHEAD_REST_MS;
        }
      } finally {
        if (run && downloading === run) {
          downloading = undefined;
        }
      }
    })();
  };
  const withdraw = () => {
    cancelDownload?.abort();
    dropAhead();
    if (offer) {
      offer = undefined;
      syncActive();
      onChange?.();
    }
  };
  // An explicit check can reopen the tray, including a failed target that remains desktop-only.
  let showOnLookup = false;
  function reopen(active: ActiveOffer) {
    active.deferred = false;
    active.prompt = ++promptSeq;
    onChange?.();
  }
  function takePhoneOfferDecision(
    active: ActiveOffer,
    target: string
  ): boolean {
    if (!phone) {
      return false;
    }
    if (active.offerId === undefined && phone.eligible(active.asset)) {
      active.offerId = crypto.randomUUID();
    }
    const id = active.offerId;
    if (id === undefined) {
      return false;
    }
    const decision = phone.take(id);
    if (!decision) {
      return false;
    }
    active.offerId = undefined;
    if (decision === "later") {
      later(target);
    }
    if (decision === "skip") {
      skippedVersions.add(target);
      withdraw();
    }
    if (decision === "update" && enabled() && phone.eligible(active.asset)) {
      active.remote = true;
      void accept(target);
    }
    heartbeat();
    return true;
  }

  function takeRecoveryDecision(
    active: ActiveOffer,
    target: string,
    result?: UpdateResult
  ): boolean {
    if (!phone) {
      return false;
    }
    if (active.recoveryOfferId === undefined && phone.eligible(active.asset)) {
      active.recoveryOfferId = crypto.randomUUID();
    }
    const id = active.recoveryOfferId;
    if (id === undefined) {
      return false;
    }
    const decision = phone.take(id);
    if (!decision) {
      return false;
    }
    active.recoveryOfferId = undefined;
    if (decision === "skip") {
      const attemptId = active.attemptId ?? result?.attemptId;
      const phase =
        active.state === "error"
          ? "failed"
          : result?.phase === "rolledBack" || result?.phase === "manual"
            ? result.phase
            : "failed";
      if (attemptId !== undefined) {
        const resultDataState =
          result && "dataState" in result ? result.dataState : undefined;
        phone.markFailureCleared?.({
          at: active.failedAt ?? result?.at ?? realTime(),
          attemptId,
          ...(active.state === "error"
            ? { dataState: "untouched" }
            : resultDataState === undefined
              ? {}
              : { dataState: resultDataState }),
          phase,
          ...(active.state === "error" && active.reason !== undefined
            ? { reason: active.reason }
            : {}),
          target,
        });
      }
      skippedVersions.add(target);
      withdraw();
    }
    if (decision === "retry" && enabled() && phone.eligible(active.asset)) {
      active.remote = true;
      void accept(target);
    }
    heartbeat();
    return true;
  }

  function publishActiveOffer(
    active: ActiveOffer,
    requested: boolean,
    result: UpdateResult
  ) {
    if (!phone) {
      return;
    }
    const target = active.asset.Version;
    const details = { target, notes: active.notes };
    if (active.state !== "available") {
      if (
        (active.state === "downloading" || active.state === "waiting_idle") &&
        active.attemptId !== undefined &&
        phone.takeCancel?.(active.attemptId) === true
      ) {
        cancelDownload?.abort();
        offer = {
          ...active,
          attemptId: undefined,
          deferred: true,
          error: undefined,
          offerId: undefined,
          readyFile: undefined,
          reason: undefined,
          remote: false,
          requiredBytes: undefined,
          stageAt: undefined,
          state: "available",
        };
        syncActive();
        onChange?.();
        heartbeat();
        return;
      }
      if (requested && active.state === "error") {
        reopen(active);
      }
      if (active.state === "error" && takeRecoveryDecision(active, target)) {
        return;
      }
      publishNonAvailableOffer(
        phone,
        { ...active, state: active.state },
        lastCheckedAt,
        busyReason
      );
      return;
    }
    if (result?.target === target) {
      active.offerId = undefined;
      if (requested) {
        reopen(active);
      }
      if (
        (result.phase === "failed" || result.phase === "rolledBack") &&
        takeRecoveryDecision(active, target, result)
      ) {
        return;
      }
      const { at: _resultAt, ...publicResult } = result;
      phone.publish({
        ...publicResult,
        ...(active.recoveryOfferId === undefined
          ? {}
          : { recoveryOfferId: active.recoveryOfferId }),
        ...(lastCheckedAt === undefined ? {} : { lastCheckedAt }),
      });
      return;
    }
    if (takePhoneOfferDecision(active, target)) {
      return;
    }
    if (requested) {
      reopen(active);
    }
    phone.publish({
      ...details,
      ...(lastCheckedAt === undefined ? {} : { lastCheckedAt }),
      phase: active.offerId === undefined ? "desktop" : "available",
      offerId: active.offerId,
      deferred: active.deferred,
      ...(isAheadOf(active.asset) && ahead?.file !== undefined
        ? { downloaded: true }
        : {}),
    });
  }

  function heartbeat() {
    if (!phone) {
      return;
    }
    try {
      const rawResult = phone.result();
      // While the recovery script watches, a check is left unread: it expires on its own.
      const requested =
        rawResult?.phase !== "checking" && machine.takeCheck?.() === true;
      syncPhoneUpdateOutcome(phone, rawResult);
      const result =
        rawResult &&
        rawResult.target !== undefined &&
        skippedVersions.has(rawResult.target) &&
        (rawResult.phase === "failed" || rawResult.phase === "rolledBack")
          ? undefined
          : rawResult;
      if (installing !== undefined) {
        phone.publish({
          ...(installing.attemptId === undefined
            ? {}
            : { attemptId: installing.attemptId }),
          phase: "installing",
          target: installing.version,
        });
        return;
      }
      const isParked = result?.phase === "manual";
      if (!enabled() || isParked || result?.phase === "checking") {
        showOnLookup = false;
        if (!enabled() || !offer || isBarred(result, offer.asset.Version)) {
          withdraw();
        }
        if (enabled() && isParked && requested) {
          void look();
        }
        if (result?.phase === "checking" && phone.isServing?.() === true) {
          // Life works. The script goes on watching and can still put the old version back.
          phone.publish({
            ...(result.attemptId === undefined
              ? {}
              : { attemptId: result.attemptId }),
            capabilities: [],
            phase: "updated",
            target: result.target,
          });
        } else if (result) {
          const { at: _resultAt, ...publicResult } = result;
          phone.publish(publicResult);
        } else {
          phone.publish({ phase: "current" });
        }
        return;
      }
      if (!offer) {
        if (requested) {
          showOnLookup = true;
          void look();
        }
        const publicResult = result
          ? (({ at: _resultAt, ...rest }) => rest)(result)
          : { phase: "current" };
        phone.publish({
          ...(lastCheckedAt === undefined ? {} : { lastCheckedAt }),
          ...publicResult,
        });
        return;
      }
      publishActiveOffer(offer, requested, result);
      downloadAhead();
    } catch (error) {
      if (offer) {
        offer.offerId = undefined;
      }
      onError?.(error);
    }
  }

  const trayUpdate = () => trayUpdateOf(offer);

  const tryApply = (): boolean => {
    if (
      offer?.state !== "waiting_idle" ||
      offer.readyFile === undefined ||
      !isIdle()
    ) {
      return false;
    }
    if (!enabled()) {
      withdraw();
      return false;
    }
    const accepted = offer;
    const handoff = machine.handoffOf(offer.readyFile);
    if (handoff === undefined) {
      return false;
    }
    if (phone && (accepted.remote === true || phone.eligible(accepted.asset))) {
      if (!phone.eligible(accepted.asset)) {
        withdraw();
        return false;
      }
      installing = {
        attemptId: accepted.attemptId,
        version: accepted.asset.Version,
      };
      heartbeat();
      quit(async () => {
        try {
          const heartbeatTimer = setInterval(heartbeat, 10 * SECOND);
          const armed = await phone
            .arm(accepted.asset, accepted.attemptId)
            .finally(() => clearInterval(heartbeatTimer));
          if (!enabled() || !armed()) {
            throw new Error("Windows update cancelled");
          }
          await handoff();
        } catch (error) {
          if (phone.result()?.phase !== "checking") {
            phone.refused(accepted.asset, accepted.attemptId);
          }
          throw error;
        }
      });
    } else {
      quit(handoff);
    }
    offer = undefined;
    return true;
  };

  const isBusyOffer = (): boolean =>
    offer !== undefined &&
    (offer.state === "downloading" || offer.state === "waiting_idle");

  const isSameVersionChanged = isSameOfferVersionChanged;

  const applyCheckedAsset = (asset: ActiveOffer["asset"] | undefined) => {
    const result = phone?.result();
    if (
      !enabled() ||
      asset === undefined ||
      isBarred(result, asset.Version) ||
      (!showOnLookup && skippedVersions.has(asset.Version))
    ) {
      withdraw();
      return;
    }
    // Suppress repeated phone and desktop prompts after recovery. Keep a deliberate tray retry,
    // which still has to pass the same verification and recovery checks.
    const suppress = result?.target === asset.Version;
    const notes = releaseNotesOf(asset.ReleaseNotes);
    if (
      offer === undefined ||
      isNewerVersion(asset.Version, offer.asset.Version)
    ) {
      promptSeq += 1;
      offer = {
        asset,
        deferred: suppress && !showOnLookup,
        notes,
        prompt: promptSeq,
        state: "available",
      };
      onChange?.();
      return;
    }
    if (asset.Version !== offer.asset.Version) {
      withdraw();
      return;
    }
    const shouldRemind =
      (!suppress && offer.deferred) || offer.state === "error";
    const changed = isSameVersionChanged(offer, asset, notes, shouldRemind);
    if (changed) {
      promptSeq += 1;
    }
    offer = {
      ...offer,
      asset,
      deferred: suppress,
      error: shouldRemind ? undefined : offer.error,
      notes,
      prompt: promptSeq,
      offerId: changed ? undefined : offer.offerId,
      state: "available",
    };
    if (changed) {
      onChange?.();
    }
  };

  /** Checks the feed: deduplicated while in flight; reminds deferred/errored offers or supersedes with a newer release. */
  const look = (): Promise<void> => {
    if (isBusyOffer()) {
      return Promise.resolve();
    }
    checking ??= (async () => {
      try {
        const asset = await machine.check();
        lastCheckedAt = realTime();
        if (!isBusyOffer()) {
          applyCheckedAsset(asset);
        }
        heartbeat();
      } catch (error) {
        onError?.(error);
      } finally {
        showOnLookup = false;
        checking = undefined;
      }
    })();
    return checking;
  };

  /** Records Later for `version`: keeps tray menu reentry and reminds on a later scheduled check. */
  const later = (version: string): void => {
    if (
      offer === undefined ||
      offer.asset.Version !== version ||
      isBusyOffer()
    ) {
      return;
    }
    const changed = !offer.deferred || offer.state === "error";
    offer = {
      ...offer,
      deferred: true,
      offerId: undefined,
      remote: false,
      error: undefined,
      state: "available",
    };
    if (changed) {
      onChange?.();
    }
  };

  /** Accepts `version`, downloading and verifying it only if it matches the currently offered version. */
  const accept = (version: string): Promise<void> => {
    if (offer === undefined || offer.asset.Version !== version) {
      return Promise.resolve();
    }
    if (isBusyOffer()) {
      return downloading ?? Promise.resolve();
    }
    if (!enabled()) {
      withdraw();
      return Promise.resolve();
    }
    const acceptedAsset = offer.asset;
    const acceptedAttemptId = crypto.randomUUID();
    offer = {
      ...offer,
      attemptId: acceptedAttemptId,
      deferred: false,
      error: undefined,
      offerId: undefined,
      reason: undefined,
      requiredBytes: undefined,
      stageAt: realTime(),
      state: "downloading",
    };
    syncActive();
    onChange?.();
    const currentOffer = (): ActiveOffer | undefined => offer;
    // A withdrawn one still ending: the new one starts after it.
    const before = downloading;
    const cancel = new AbortController();
    cancelDownload = cancel;
    downloading = (async () => {
      try {
        if (before) {
          await before;
          cancel.signal.throwIfAborted();
        }
        const file = await machine.download(acceptedAsset, cancel.signal);
        if (
          cancel.signal.aborted ||
          currentOffer()?.asset !== acceptedAsset ||
          currentOffer()?.state !== "downloading" ||
          currentOffer()?.attemptId !== acceptedAttemptId
        ) {
          return;
        }
        offer = {
          ...offer,
          readyFile: file,
          reason: busyReason?.(),
          stageAt: realTime(),
          state: "waiting_idle",
        };
        if (!tryApply()) {
          onChange?.();
        }
      } catch (error) {
        if (cancel.signal.aborted) {
          return;
        }
        onError?.(error);
        if (currentOffer()?.asset !== acceptedAsset) {
          return;
        }
        promptSeq += 1;
        const failedAt = realTime();
        const reason = updateFailureReasonOf(error);
        offer = {
          ...offer,
          attemptId: acceptedAttemptId,
          deferred: false,
          error: updateErrorMessageOf(error),
          failedAt,
          prompt: promptSeq,
          reason,
          stageAt: undefined,
          state: "error",
        };
        phone?.recordFailure?.({
          at: failedAt,
          attemptId: acceptedAttemptId,
          dataState: "untouched",
          phase: "failed",
          reason,
          target: acceptedAsset.Version,
        });
        syncActive();
        onChange?.();
      } finally {
        if (cancelDownload === cancel) {
          downloading = undefined;
          cancelDownload = undefined;
        }
      }
    })();
    return downloading;
  };

  /** The supervisor's minute: the six-hourly look, and an accepted, verified package applied once idle. */
  const tick = () => {
    minutes += 1;
    if (minutes % UPDATE_MINUTES === 0) {
      void look();
    }
    tryApply();
  };

  return {
    accept,
    isActive,
    later,
    look,
    tick,
    trayUpdate,
    heartbeat,
    deferred: () => offer?.deferred,
  };
}
