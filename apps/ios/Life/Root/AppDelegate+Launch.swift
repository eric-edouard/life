import AudioPipeline
import BackgroundTasks
import Glance
import HeyLife
import Library
import LifeThreadState
import LifeTransport
import LifeUI
import LifeWire
import OwnerSettings
import ServerAPI
import SwiftUI
import Timeline
import UIKit

extension AppDelegate {
    func wireNotificationHandlers() {
        // His Done and Later, tapped anywhere, are kept until Life has them.
        life.thread.reminderRinger = ringer
        capture.notifier.actOnThread = { [weak self] action, route in
            guard let self else { return false }
            return await self.life.thread.actOnNotification(action, route: route, paired: self.life.pairedLife)
        }
        life.thread.sayOfTappedAnswer = { [weak self] tap, standing in
            await self?.capture.notifier.say(standing, of: tap)
        }
        capture.notifier.threadArrived = { [weak self] pushId in
            await self?.life.showPushedExchange(pushId: pushId)
        }
        capture.notifier.hostMoveArrived = { [weak self] in
            guard let self, let paired = self.life.pairedLife else { return }
            self.life.hostMove.markMoving(for: paired.target)
        }
        capture.notifier.isUpdatingComputer = { [weak self] in
            self?.life.hostUpdates.isUpdatingComputer == true
        }
        life.hostUpdates.onOfferCleared = { [weak self] in
            self?.capture.notifier.withdrawHostUpdateNotifications()
        }
        capture.notifier.ringShown = { [weak self] id, rungAt in
            await self?.life.showOwnRing(of: id, rungAt: rungAt) == true
        }
        capture.notifier.removeAppointment = { [weak self] id, life, client in
            guard case .succeeded? = await self?.life.removeNotifiedAppointment(id, life: life, client: client) else {
                return false
            }
            return true
        }
        capture.notifier.canOpenAppointment = { [weak self] origin, client in
            guard let self else { return false }
            return PairingStamp(life: origin, client: client).matches(self.life.pairedLife)
        }
        capture.notifier.canHandlePairing = { [weak self] origin, client in
            guard let self else { return false }
            return !PairingStamp(life: origin, client: client).isMismatched(self.life.pairedLife)
        }
        capture.onLocalConnectionChange = { [weak self] _ in
            guard let self else { return }
            self.reportedPendant.noteLocalConnection(pairing: self.life.pairedLife)
        }
        if capture.isConnectedHere {
            reportedPendant.noteLocalConnection(pairing: life.pairedLife)
        }
        capture.notifier.isPendantElsewhere = { [weak self] in
            guard let self else { return false }
            return self.reportedPendant.isHeldElsewhere(
                pairing: self.life.pairedLife,
                isConnectedHere: self.capture.isConnectedHere,
                hasKnownPendant: self.capture.hasKnownPendant
            )
        }
        capture.notifier.handleChatAction = { [weak self] actionID, userText, userInfo in
            await self?.life.handleChatNotificationAction(
                actionID: actionID, userText: userText, userInfo: userInfo)
        }
        life.messaging.keepPollingOffTab = PhoneServices.usesLocalChatNotifications
        if PhoneServices.usesLocalChatNotifications {
            life.messaging.onNotifiedChats = { [weak self] facts in
                await self?.life.postLocalChatNotifications(for: facts)
            }
            life.messaging.onReceiptsDismissed = { [weak self] facts in
                await self?.life.dismissLocalChatNotificationsIfRead(for: facts)
            }
        }
    }

    func configureQuietGuards() {
        if let library {
            let sync = self.sync
            // Words said to a live conversation on this phone are its own, never also a "Hey Life" ask.
            let live = life.liveVoice.session.hearing
            capture.heyLifeDetector.setIsQuiet(
                now: { range, _ in
                    sync.isDictatingNow || live.overlaps(range.dates) || library.isQuietNow(overlapping: range)
                },
                full: { range, _ in
                    if sync.isDictatingNow || live.overlaps(range.dates) { return true }
                    do {
                        return try await library.isQuiet(overlapping: range)
                    } catch {
                        _ = report(error)
                        return true
                    }
                })
            let quiet = SpokenAskLiveAudio.QuietGuard(
                isActiveDictation: { _ in sync.isDictatingNow },
                quietRanges: { range in
                    library.recentQuietRanges(overlapping: range)
                        + live.ranges(overlapping: range.dates).map {
                            CaptureInstant($0.lowerBound)..<CaptureInstant($0.upperBound)
                        }
                })
            capture.heyLifeLiveWords.setQuietGuard(quiet)
            capture.pressAudio.setQuietGuard(quiet)
            HeyLifeCue.isQuietRange = {
                let now = Date.now
                let span = CaptureInstant(now)..<CaptureInstant(now.addingTimeInterval(1))
                return sync.isDictatingNow || live.overlaps(span.dates) || library.isQuietNow(overlapping: span)
            }
        }
    }

    func configureBackgroundTasks() {
        if !SyncStore.backgroundTaskID.isEmpty {
            // Each contact sets the reminders' own notifications again, a new zone's too.
            ringerWatches = [UIApplication.didBecomeActiveNotification, .NSSystemTimeZoneDidChange].map { name in
                NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                    MainActor.assumeIsolated {
                        _ = Task { await self?.syncRings() }
                    }
                }
            }
            BGTaskScheduler.shared.register(forTaskWithIdentifier: SyncStore.backgroundTaskID, using: .main) {
                [sync, weak self] task in
                MainActor.assumeIsolated {
                    sync.handle(task) { outcome, duration in
                        self?.life.reportWorkerRun(worker: "upload", outcome: outcome, durationSeconds: duration)
                    }
                    Task { await self?.syncRings() }
                }
            }
        }
    }

    static func libraryAtLaunch() -> LibraryStore? {
        do {
            return try LibraryStore(
                directory: URL.applicationSupportDirectory.appending(
                    path: "lifelog/library", directoryHint: .isDirectory),
                report: { _ = report($0) })
        } catch {
            _ = report(error)
            return nil
        }
    }

    /// straight to the library: a background relaunch builds no pipeline to save one.
    func startLocation() {
        claimLocation()
        location.start(paused: { [capture] in capture.status.lastKnownRecording?.value == .paused }) {
            [library] fix in
            try? await library?.record(fix)
        }
        location.monitorVisits { [library] visit in try? await library?.record(visit) }
    }

    /// Holds Always location once a Pendant is paired: at launch and whenever the app comes forward.
    func claimLocation() {
        if PhoneServices.permissions.contains(.location), capture.hasKnownPendant { location.claim() }
    }

    func applicationProtectedDataDidBecomeAvailable(_ application: UIApplication) {
        life.restoreProtectedCachesIfNeeded()
        Task { await appleHealth.refreshSleep(sync.client) }
    }

    /// Kept for the runs to send (`PushToken`) until the paired server has it, and uploaded immediately on wake.
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
        PushToken.keep(token)
        sync.uploadPushToken { [weak self] ok in
            self?.life.reportPushEvent(kind: "token", outcome: ok ? "token_ok" : "token_failed")
        }
    }
}

extension EnvironmentValues {
    /// The library opened at launch (`AppDelegate.library`); `nil` when it didn't open, and in previews without one.
    @Entry var library: LibraryStore?
}

extension Settings {
    /// The owner's choices, read by views and by the code that runs without one (alerts).
    static let shared = Settings(defaults: .standard, group: AppGroup.defaults)
}

extension LibraryStore {
    /// What screens say when the library didn't open at launch.
    static let notOpen = "Life couldn’t open the library. The diagnostics report says why."
}
