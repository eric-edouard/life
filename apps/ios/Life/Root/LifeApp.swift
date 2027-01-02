import LifeOnboarding
import LifeNavigation
import LifeThreadState
import LifeTransport
import LifeWire
import AppIntents
import BackgroundTasks
import Glance
import HeyLife
import LifeUI
import Library
import MacLink
import OwnerSettings
import AudioPipeline
import ServerAPI
import SwiftUI
import Timeline
import TipKit
import UIKit

@main
struct LifeApp: App {
    @UIApplicationDelegateAdaptor private var appDelegate: AppDelegate
    @Environment(\.scenePhase) private var scenePhase

    #if DEBUG
        /// A component link's one component, instead of the app: `-component <link>` on launch, or the link opened.
        @State private var componentLink = CommandLine.arguments.drop { $0 != "-component" }.dropFirst().first
            .flatMap { URL(string: $0) }.flatMap { ComponentLink(url: $0, isDebugBuild: true) }
    #endif

    init() {
        try? Tips.configure()
    }

    var body: some Scene {
        WindowGroup {
            #if DEBUG
                Group {
                    if let componentLink {
                        ComponentLinkView(link: componentLink).id(componentLink).stores(of: appDelegate)
                    } else {
                        catalogOrRoot
                    }
                }
                .onOpenURL { componentLink = ComponentLink(url: $0, isDebugBuild: true) ?? componentLink }
            #else
                root
            #endif
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .active:
                becameActive()
                appDelegate.claimLocation()
            case .background: appDelegate.sync.wentToBackground()
            default: break
            }
        }
    }

    #if DEBUG
        /// The design system's catalog, one page of it (`-catalog values 600`: its page, then where to start), instead of the app.
        @ViewBuilder private var catalogOrRoot: some View {
            if let state = PluginChatPreview.selected {
                PluginChatDemo(state: state).stores(of: appDelegate)
            } else if let state = SessionPillStates.selected {
                SessionPillStates(state: state).stores(of: appDelegate)
            } else if let liveVoiceState = LiveVoiceDemo.selected {
                LiveVoiceDemo(state: liveVoiceState).stores(of: appDelegate)
            } else if OmiUpdateStates.isSelected {
                OmiUpdateStates()
            } else if LifeActivityStates.isSelected {
                LifeActivityStates().stores(of: appDelegate)
            } else if let heyLife = HeyLifeDemo.selected {
                HeyLifeDemo(pose: heyLife).stores(of: appDelegate).environment(OutsideThreadDoor())
            } else if let ownerVoice = OwnerVoiceDemo.selected {
                OwnerVoiceDemo(state: ownerVoice).stores(of: appDelegate).environment(OutsideThreadDoor())
            } else if let recoveryDemo = OwnerVoiceRecoveryDemo.selected {
                OwnerVoiceRecoveryDemo(state: recoveryDemo).stores(of: appDelegate)
            } else if let demo = PendantDemo.selected {
                PendantDemo(state: demo).stores(of: appDelegate)
            } else if let openRouterDemo = OpenRouterPickerDemo.selected {
                OpenRouterPickerDemo(scene: openRouterDemo).stores(of: appDelegate)
            } else if let at = CommandLine.arguments.firstIndex(of: "-catalog") {
                let rest = CommandLine.arguments.dropFirst(at + 1)
                if let page = rest.first, !page.hasPrefix("-") {
                    CatalogView(
                        page: page,
                        scrolled: rest.dropFirst().first.flatMap(Double.init).map { CGFloat($0) } ?? 0
                    )
                    // A door of its own: a sample that opens pages has one, and opens nothing.
                    .environment(OutsideThreadDoor())
                    .stores(of: appDelegate)
                } else {
                    CatalogView().environment(OutsideThreadDoor()).stores(of: appDelegate)
                }
            } else {
                root
            }
        }
    #endif

    private var root: some View {
        RootView()
            // A fallback cycle while in the foreground only; background sync follows the Pendant's events.
            .task(id: scenePhase == .active) {
                guard scenePhase == .active else { return }
                appDelegate.life.unlock.retryPasswordCleanup()
                // What the notification extension recorded since (`AppGroup.keep`) goes as the app's own events.
                for kept in AppGroup.takeKeptEvents() {
                    appEvent(kept.name, kept.fields, at: kept.at)
                }
                await appDelegate.capture.resyncWhileActive()
            }
            .task(id: scenePhase == .active ? appDelegate.life.pairedLife : nil) {
                guard scenePhase == .active else { return }
                await appDelegate.reportedPendant.refreshOnce(
                    pairing: appDelegate.life.pairedLife,
                    isConnectedHere: appDelegate.capture.isConnectedHere)
            }
            .stores(of: appDelegate)
    }
    private func becameActive() {
        Task {
            await appDelegate.capture.becameActive()
            await HeyLifeCue.refreshNotificationSoundSetting()
        }
        Task { await appDelegate.life.refreshProtection() }
        Task { await appDelegate.appleHealth.refreshSleep(appDelegate.sync.client) }
    }

}

/// iOS may relaunch the app in the background for a Bluetooth event (state restoration) without showing a
/// scene, so capture starts here rather than in a view.
final class AppDelegate: NSObject, UIApplicationDelegate {
    let capture: CaptureStore
    /// Opened at launch beside capture, so reading past conversations never waits for processing. `nil` when it
    /// can't be opened (written by a newer app, an unreadable file): it fails closed, and screens say so.
    let library: LibraryStore?
    /// The one processing driver: uploads, the outbox, the feed, the status every tab shows.
    lazy var sync = SyncStore(capture: capture, library: library, path: path)
    /// The phone's network path, followed once: the pendant's sync and Life's store read it.
    let path = NetworkPath()
    private let location = LocationRecorder()
    let appleHealth = AppleHealthReader()
    /// Rings his reminders on this phone with the computer off: told of each contact with Life.
    lazy var ringer = ReminderRinger(api: life.api, alarms: SystemAlarmCenter(), sounds: AppGroup.notificationSounds)
    private var ringerWatches: [any NSObjectProtocol] = []
    private func syncRings() async {
        await ringer.sync(paired: life.pairedLife, pushToken: PushToken.kept())
    }
    /// Life's reads (the thread's asks) and its pairing: the phone is one more app of Life's connector.
    lazy var life: LifeStore = {
        #if DEBUG
            let life = LifeStore(now: E2E.now, path: path)
        #else
            let life = LifeStore(path: path)
        #endif
        // Replayed answers carry no acts: every completed reply reads settings and applies the phone's picks.
        life.thread.completedReply = { [weak self, weak life] in
            Task {
                await life?.refreshSettings()
                await self?.syncRings()
            }
        }
        // His tap moved a reminder: what this phone is to ring moved with it.
        life.thread.remindersMoved = { [weak self, weak life] in
            Task { await self?.syncRings() }
        }
        life.appliesSettings = { [weak self, weak life] view in
            guard let self, let life else { return }
            PhoneSettings.apply(view, life: life, sync: sync, capture: capture, onboarding: onboarding)
            guard let target = life.pairedLife?.target else { return }
            let isChanged = AppGroup.notificationSounds.save(
                view.setting("phone.notificationSounds")?.value, for: target)
            Task {
                await AppGroup.notificationSounds.fetchChosen(from: life.api, for: target)
                if isChanged { await self.syncRings() }
            }
        }
        life.thread.onHeyLifeChange = { [weak self] ask in self?.heyLifeChanged(ask) }
        life.thread.onAskedChange = { [weak self] ask in self?.askedOutside.follow(ask) }
        life.sendBegan = { [sendOutside] in sendOutside.began() }
        life.dictationChanged = { [dictationOutside] in dictationOutside.follow(since: $0, isAway: $1) }
        return life
    }()
    /// Life's Live Activity on the Lock Screen and the Dynamic Island, and what leads it: the newest "Hey Life" ask (or a
    /// notification of it), the newest ask typed in the app, a slow send, a dictation that goes on with the app away.
    private let activity = LifeActivityHost()
    private(set) lazy var heyLifeOutside = HeyLifeLiveActivity(host: activity) { [weak self] entry in
        self?.life.thread.isWorkRunning(on: entry)
    }
    private lazy var askedOutside = AskedLiveActivity(host: activity)
    private lazy var sendOutside = SendLiveActivity(host: activity)
    private lazy var dictationOutside = DictationLiveActivity(host: activity)
    /// Plays recorded audio and marks it quiet for the Pendant.
    lazy var playback = PlaybackStore(library: library, sync: sync)
    /// Pendant state reported by the paired computer, shared between iPhone and Mac.
    let reportedPendant = ReportedPendantStore(viewer: PhoneServices.pendantViewer)
    /// The first pairing's questions, in the thread.
    lazy var onboarding = OnboardingStore(capture: capture, life: life, reportedPendant: reportedPendant)

    override init() {
        #if DEBUG
            E2E.install()
        #endif
        _ = ScreenTiming.launched
        // This process's role and where its Mac link key comes from, before any store sends: the Mac pipes only the
        // phones it paired. What only the library sees (a read Life did not answer, a Mac link dropped or dialed again)
        // is an app event, where every other event of the phone's goes.
        MacLinkDialer.configure(role: .app, secret: MacLinkSecret.read)
        AppEvents.sink = appEvent
        // Before any store opens: a restored library the owner chose replaces the live one.
        BackupStore.applyScheduledSwitch()
        library = Self.libraryAtLaunch()
        capture = CaptureStore(live: PhoneServices.permissions.contains(.bluetooth))
        super.init()
        // Shortcuts and the Recording control may launch the app just to run an intent; it reaches capture here.
        let capture = capture
        AppDependencyManager.shared.add(dependency: capture)
        capture.omiUpdate.report = { [weak self] report in
            self?.onboarding.reporter.send(
                .firmwareUpdate(
                    report.outcome, from: report.from, to: report.to, seconds: report.seconds, reason: report.reason))
        }
        capture.notifier.card = { [weak self] pushId, kept, life, client in
            await self?.life.notifiedCard(pushId: pushId, kept: kept, life: life, client: client)
        }
        capture.notifier.answer = { [weak self] ownerRequest, request, life in
            guard let self else {
                return ("Not sure.", "Open Life to check \(ownerRequest.title) before trying again.")
            }
            let ended = await self.life.answer(request, for: life, delivery: .sendNow)
            if self.life.pairedLife?.generation == life.generation {
                self.life.forget(.answer(ref: request.ref))
            }
            return ended.notificationOutcome(for: ownerRequest, request: request)
        }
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
        let sync = sync
        AppDependencyManager.shared.add(dependency: sync)
        let life = life
        AppDependencyManager.shared.add(dependency: life)
        if PhoneServices.usesWatch { life.watch = capture.watchRelay }
        capture.watchRelay.answerCard = { [weak self] answer in
            guard let self else {
                return WatchActionReply(ok: false, outcome: "Not ready", detail: GlanceCopy.lifeIsnTReadyYet)
            }
            return await self.life.answerFromWatch(answer)
        }
        // A dictation a crash left open is closed and queued for the server before any upload reads it.
        // Pending dictation recovery lives in `DictationRecoveryStore`; no quiet-range recovery needed.
    }

    private static func libraryAtLaunch() -> LibraryStore? {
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

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions _: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        // How iOS launched this process, read before capture starts and sends a heartbeat. No content. launchOptions
        // is left out: it came empty on every launch, Bluetooth relaunches included (Oct 15–20). The boot time is left out
        // too: its required reason (35F9.1, PrivacyInfo.xcprivacy) forbids sending it off the phone.
        let state = application.applicationState
        let launch = [
            "state": state == .active ? "active" : state == .inactive ? "inactive" : "background",
            "protectedData": "\(application.isProtectedDataAvailable)",
            "sinceHeartbeatS": HealthReporter.saved?.lastSent.map { "\(Int(Date.now.timeIntervalSince($0)))" } ?? "",
        ]
        capture.onAudioSaved = { [sync] in sync.run(audio: true) }
        capture.onShortPress = { [weak self] in self?.receivedButton($0) }
        capture.onRecordingModeEvidence = { [weak self] in self?.applyRecordingMode($0) }
        life.thread.onPressReset = { [capture] in
            capture.transcribesPresses = false
            capture.wakePresses.disconnect()
        }
        life.thread.onPressUnanswered = {
            Self.logPressFast(id: $0, outcome: "no_entry", soundMs: 0, checkMs: 0, sendMs: 0)
        }
        life.thread.onPressHistory = { [weak self] entries in
            let pressIDs = Set(entries.compactMap(\.pressId))
            self?.resolveButtons(historyPressIDs: pressIDs) { entries.releasesPress(heldUnder: $0, now: .now) }
        }
        life.thread.onCancelHeyLife = { [weak self] in
            self?.heyLifeRun.cancelCheck()
        }
        sync.onHeyLifeSwitch = { [capture, life, weak sync] enabled, threshold, modelSha, client in
            if !enabled { life.thread.stopSayingStillListening() }
            capture.heyLifeDetector.setEnabled(enabled, threshold: threshold, modelSha: modelSha, client: client)
            capture.transcribesPresses = sync?.feed.switches?.transcription == true
            life.thread.reconcilePresses()
            capture.heyLifeLiveWords.setEnabled(enabled && capture.transcribesPresses)
        }
        sync.onHeyLifePairingReset = { [capture] in
            capture.transcribesPresses = false
            capture.wakePresses.disconnect()
            capture.heyLifeDetector.resetForPairingChange()
            capture.heyLifeLiveWords.setEnabled(false)
        }
        if let library {
            let sync = self.sync
            // Words said to a live conversation on this phone are its own, never also a "Hey Life" ask.
            let live = life.liveVoiceSession.hearing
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
        Task { await HeyLifeCue.refreshNotificationSoundSetting() }
        capture.heyLifeDetector.setOnWakeCandidate { [weak self, capture, sync] start, end in
            Task { @MainActor in
                guard let self else { return }
                if await self.isWakeSuppressed(start: start, end: end) {
                    appEvent(
                        "hey_life.wake_suppressed",
                        [
                            "start_ms": "\(CaptureInstant(start).millis)",
                            "end_ms": "\(CaptureInstant(end).millis)",
                            "reason": "quiet",
                        ])
                    return
                }
                let source = CaptureStore.deviceID
                // The ask first, so its Live Activity starts at once in front and the wake's post says it shows.
                let life = sync.feed.switches?.heyLife == true ? self.life : nil
                if let life, life.isPaired {
                    life.noteSpokenWake(start: start, end: end)
                } else {
                    // Posted with no ask to follow it: this is its one end here.
                    let ending = HeyLifeWakeEnding(
                        wake: .init(start: start, end: end), why: life == nil ? "not_known_on" : "unpaired")
                    appEvent("hey_life.ended", ending.fields(at: .now))
                }
                let ask = self.heyLifeOutside.ask(holding: start)
                sync.wakeTriggered(
                    source: source, start: start, end: end, ask: ask?.id, hasActivity: ask?.isShowing ?? false,
                    notPosted: { [weak self] in self?.life.wakeNotPosted($0, start: start) }
                ) {
                    [weak self] reason in
                    self?.life.thread.endSpokenWake(reason, wakeStart: start)
                }
                if CaptureStore.pairedKind == .omi {
                    Task { await capture.syncNow() }
                }
                if let life, life.isPaired { await life.thread.keepWarm() }
            }
        }
        // From launch: it clears a notification an earlier run left, and hears of the activity his computer pushed.
        _ = heyLifeOutside
        // iOS closed Life mid-ask and its Live Activity still waits: the thread and the composer take the ask up too.
        if let wake = life.pendingSpokenWake(), heyLifeOutside.isWaiting(for: wake) {
            life.takeUpSpokenWake(wake)
        }
        capture.onLiveWordsLost = { [weak self] reason in self?.life.thread.interruptSpokenWake(reason) }
        sync.onUploadsFailing = { [weak self] sentThrough, since in
            self?.life.thread.uploadsFailing(sentThrough: sentThrough, since: since)
        }
        sync.onSentThrough = { [weak self] in self?.life.thread.uploadsReached(through: $0) }
        heyLifeOutside.onComputerTranscribing = { [weak self] in self?.life.thread.computerTranscribingHeyLife(ask: $0)
        }
        followThreadCached()
        capture.connectNotifications()
        if PhoneServices.permissions.contains(.bluetooth) { capture.start(client: { [sync] in sync.client }) }
        appEvent("app.launch", launch)
        // Titles in Life's faces: a large title (over 24 pt) in DM Sans, every title in cream, never the system's white.
        let titles = UINavigationBar.appearance()
        titles.largeTitleTextAttributes = [
            .font: TypeStep.largeTitle.uiFont(at: .large), .foregroundColor: UIColor(Palette.fg),
        ]
        titles.titleTextAttributes = [.foregroundColor: UIColor(Palette.fg)]
        // No page is open at launch: no page's file stays.
        PageTempFiles.shared.sweepAtLaunch()
        Uploads.sweepAtLaunch()
        #if DEBUG
            E2E.start(life: life)
        #endif
        // An end-to-end run asks the phone for nothing: no location or Health sheet over a flow.
        #if DEBUG
            let isEndToEnd = E2E.isOn
        #else
            let isEndToEnd = false
        #endif
        if !isEndToEnd {
            if PhoneServices.permissions.contains(.location) { startLocation() }
            appleHealth.start { [sync] in sync.client }
        }
        PhoneServices.registerForPush(application)
        // The Mac drives the Live Activity by push: register tokens over OAuth so revocation invalidates them,
        // and clear them when Live Activities are turned off in iPhone Settings.
        life.liveActivityTokens = { [activity] in activity.registrationTokens() }
        activity.sendToken = { [life] hex, askId in await life.setLiveActivityToken(hex, askId: askId) }
        activity.clearTokens = { [life] in await life.clearLiveActivityTokens() }
        Task { [life] in await life.sendLiveActivityTokens() }
        // Back online, the pendant's run goes at once; Life's reads are made again when the app comes forward.
        Task { [path, sync] in await path.follow { sync.run() } }
        // Handlers must be registered before launch ends. `.main` delivers the task on the main actor.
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
        return true
    }

    /// The newest "Hey Life" ask moved: outside Life it follows, and its run (Kit's `HeyLifeRun`) hears it on.
    private func heyLifeChanged(_ ask: SpokenAskState?) {
        heyLifeOutside.follow(ask)
        HeyLifeCue.follow(ask, isOnMainThread: capture.notifier.isOnMainThread)
        heyLifeRun.follow(ask)
        if let ask, ask.sent != nil {
            resolveButtons(liveOnly: true) { start in
                ask.wakes.contains { SpokenAskState.Wake.isSame($0.start, start) } ? false : nil
            }
        }
    }

    /// One "Hey Life" ask from its wake to his words going out: the rules are Kit's `HeyLifeRun`, the wiring is here.
    lazy var heyLifeRun = makeHeyLifeRun()

    private func makeHeyLifeRun() -> HeyLifeRun {
        let (capture, sync, library, thread, api) = (capture, sync, library, life.thread, life.api)
        let (words, voice) = (capture.heyLifeLiveWords, capture.heyLifeDetector.voice)
        let live = life.liveVoiceSession.hearing
        return HeyLifeRun(
            HeyLifeRun.Needs(
                now: { .now },
                sleep: { try await Task.sleep(for: .seconds($0)) },
                log: { appEvent($0, $1) },
                shown: { thread.heyLife.shown },
                isDictating: { sync.isDictating },
                isQuiet: { span in
                    live.overlaps(span)
                        || library?.isQuietNow(
                            overlapping: CaptureInstant(span.lowerBound)..<CaptureInstant(span.upperBound))
                            == true
                },
                listen: { [weak self] isOn in
                    guard isOn else { return capture.heyLifeDetector.setOnLevel(nil) }
                    capture.heyLifeDetector.setOnLevel { [weak self] level, at, start, frames, pcm in
                        Task { @MainActor in
                            self?.heyLifeRun.heardPage(level: level, at: at, start: start, frames: frames, pcm: pcm)
                        }
                    }
                },
                retained: { HeyLifeLiveWords.decode(words.retainedChunks(since: $0)) },
                frames: { voice.hear($0, start: $1).frames },
                followWords: { [weak self] ask, since, isContinuation, rehearOnce in
                    words.follow(
                        listening: ask, since: since, isContinuation: isContinuation, rehearOnce: rehearOnce,
                        hear: { ogg, from, to, continuation in
                            await Self.hearLiveWords(sync, ogg, from: from, to: to, isContinuation: continuation)
                        },
                        words: { [weak self] preview in await self?.heyLifeRun.heardLiveWords(preview) },
                        onEmptyRehear: { ask, since in await thread.rehearFoundNoSpeech(ask: ask, since: since) })
                },
                requestEnd: { lines in
                    guard let reply = try? await api.readHeyLifeRequestEnd(lines: lines) else { return nil }
                    switch reply.intent {
                    case .cancelled: return .cancelled
                    case .noRequest: return .noRequest
                    case .request, nil: return reply.last.map { .request(last: $0) }
                    case .unknown: return nil
                    }
                },
                verifiedWords: {
                    await words.verifiedWords(ask: $0, through: $1, within: $2, onSkip: $3, verify: $4)
                },
                speculativeVerifiedWords: {
                    await words.speculativeVerifiedWords(ask: $0, through: $1, within: $2, onSkip: $3, verify: $4)
                },
                verdict: { await Self.voiceCheck(sync, $0, from: $1, to: $2, isContinuation: $3) },
                heardLevel: { thread.heardLevel($0, at: $1) },
                heardWords: {
                    thread.heardWords($0.words, start: $0.audioStart, end: $0.audioEnd, ask: $0.ask)
                },
                speechEnded: { wakeStart, end, request in
                    thread.speechEnded(wakeStart: wakeStart, at: end, request: request)
                    sync.speechEnded(
                        source: CaptureStore.deviceID, wakeStart: wakeStart, at: end, isClosed: request != nil)
                },
                spokenCancelled: { thread.spokenCancelHeyLife(ask: $0) },
                dismiss: { [weak self] id, why in
                    // A false alarm leaves a button pressed during it to the recording, which releases it (`releasesPress`).
                    if why == "held", let ask = thread.heyLife.shown, ask.id == id {
                        self?.resolveButtons(liveOnly: true) { start in
                            ask.wakes.contains { SpokenAskState.Wake.isSame($0.start, start) } ? false : nil
                        }
                    }
                    thread.dismissHeyLife(ask: id, why: why)
                },
                checking: { thread.checkingHeyLife(ask: $0, $1, $2, $3) },
                send: { words, ask, speechEnd in
                    thread.sendHeyLifeWords(
                        words.text, ask: ask, speechEnd: speechEnd, audioStart: words.audioStart,
                        audioEnd: words.audioEnd, isPartlyUnconfirmed: words.isPartlyUnconfirmed) != nil
                }))
    }

    /// Re-checks phone dictation and quiet ranges on the main actor right before any wake side effect fires, closing
    /// the async handoff window between the background detector and an opening dictation.
    private func isWakeSuppressed(start: Date, end: Date) async -> Bool {
        if sync.isDictating { return true }
        let span = CaptureInstant(min(start, end))..<CaptureInstant(max(start, end))
        if life.liveVoiceSession.hearing.overlaps(span.dates) { return true }
        guard let library else { return false }
        do {
            return try await library.isQuiet(overlapping: span)
        } catch {
            _ = report(error)
            return true
        }
    }

    /// The paired computer's voice check of a "Hey Life" ask's audio: his words, or a reason code.
    private static func voiceCheck(
        _ sync: SyncStore, _ ogg: Data, from: Date, to: Date, isContinuation: Bool
    ) async -> HeyLifeRun.Verdict {
        guard let client = sync.client else { return .init(text: nil, why: "unpaired") }
        do {
            let verdict = try await client.heyLifeVerifiedWords(ogg, from: from, to: to, isContinuation: isContinuation)
            return .init(
                text: verdict.text, why: verdict.why, isPartlyUnconfirmed: verdict.isPartlyUnconfirmed == true)
        } catch ServerClient.ClientError.server(_, let code?, _) {
            return .init(text: nil, why: code)
        } catch is CancellationError {
            return .init(text: nil, why: nil)
        } catch {
            return .init(text: nil, why: Task.isCancelled ? nil : "request_failed")
        }
    }

    /// One hearing of a "Hey Life" ask's live words by the paired computer: `held` (it may be his dictation to the
    /// Mac) or a failed request tries again with more; Hey Life or transcription off, no speech service, or a refusal stops.
    private static func hearLiveWords(
        _ sync: SyncStore, _ ogg: Data, from: Date, to: Date, isContinuation: Bool
    ) async -> HeyLifeLiveWords.Heard {
        guard let client = sync.client else { return .held }
        do {
            let heard = try await client.heyLifeWords(ogg, from: from, to: to, isContinuation: isContinuation)
            let timed = heard.words ?? []
            return .words(heard.text, timed: timed.map { .init(text: $0.text, start: $0.start, end: $0.end) })
        } catch ServerClient.ClientError.server(status: 503, "held"?, _) {
            return .held
        } catch ServerClient.ClientError.server(status: 503, _?, _) {
            // `transcription_off`, `identity_busy`: asking again won't help this ask.
            return .stop
        } catch ServerClient.ClientError.server(let status, _, _) where ServerClient.refuses(status) {
            // A refusal (404, 413…): asking again won't help. A 5xx or a busy answer tries again with more.
            return .stop
        } catch {
            return .held
        }
    }

    /// Life's thread pushes are alerts, which never wake the app: the notification extension pings once it kept the
    /// pushed entry (`AppGroup.pingThreadCached`), and the app, running in the background on the pendant, reads the
    /// thread again while a "Hey Life" ask waits, so the ask (and its Live Activity) ends where Life's did.
    private func followThreadCached() {
        let observer = Unmanaged.passUnretained(self).toOpaque()
        CFNotificationCenterAddObserver(
            CFNotificationCenterGetDarwinNotifyCenter(), observer,
            { _, observer, _, _, _ in
                guard let observer else { return }
                let app = Unmanaged<AppDelegate>.fromOpaque(observer).takeUnretainedValue()
                Task { @MainActor in await app.threadCached() }
            },
            AppGroup.threadCachedPing as CFString, nil, .deliverImmediately)
    }

    private func threadCached() async {
        // What the extension kept shows at once, whether or not a "Hey Life" ask waits on it.
        life.adoptNotifiedExchanges()
        guard let ask = life.thread.heyLife.shown, !Self.isSettled(ask) || ask.isHearing(at: .now) else { return }
        appEvent("hey_life.thread_cached", ["state": ask.hasEntry ? "entry" : "noEntry"])
        await life.refreshItems()
    }

    private static func isSettled(_ ask: SpokenAskState) -> Bool {
        switch ask.phase {
        case .answered, .entryEnded: true
        case .listening, .transcribing, .answering, .ended: false
        }
    }

    /// Starts noting where the phone is, at launch in the foreground or a background relaunch. Fixes and visits go
    /// straight to the library: a background relaunch builds no pipeline to save one.
    private func startLocation() {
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

    /// The server's silent push (`"voice": "processing"`): words or a summary landed, or blocks are wanted; or Life's
    /// cards that closed, whose notifications go; or a new card's alert, which wakes the app too. A push carries its kind and ids, never words: an alert's fixed
    /// words per kind go through the notification center instead.
    func application(
        _ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any]
    ) async -> UIBackgroundFetchResult {
        if case .chatMessagesRemoved(let gone)? = NotificationRoute(userInfo: userInfo) {
            life.reportPushEvent(kind: "other", outcome: "deleted")
            await LifeStore.removeChatNotifications(named: gone)
            if !sync.feed.pushTokenRegistered { PhoneServices.registerForPush(application) }
            return .newData
        }
        if case .removed(let gone)? = NotificationRoute(userInfo: userInfo) {
            life.reportPushEvent(kind: "other", outcome: "deleted")
            await LifeStore.removeNotifications(named: gone)
            // The badge follows the same read: what closed no longer counts.
            await life.refreshItems(sparingResults: true)
            await syncRings()
            if !sync.feed.pushTokenRegistered { PhoneServices.registerForPush(application) }
            return .newData
        }
        if userInfo["kind"] as? String == "chat.message" {
            life.reportPushEvent(kind: "chat", outcome: "received")
            return .newData
        }
        // An answer of Life's may have set or moved a reminder.
        if userInfo["kind"] as? String == "thread.answered" {
            life.reportPushEvent(kind: "ask", outcome: "received")
            await syncRings()
            return .newData
        }
        // A host move started on his computer: persist moving state immediately even if he doesn't tap the alert.
        if let paired = life.pairedLife,
            life.hostMove.handleNotification(userInfo: userInfo, for: paired.target)
        {
            life.reportPushEvent(kind: "news", outcome: "received")
            return .newData
        }
        // A new card's alert, which also wakes the app: the Home Screen widget shows it without him opening Life.
        if userInfo["kind"] as? String == "requestForOwner.new" {
            life.reportPushEvent(kind: "card", outcome: "received")
            await life.refreshHomeGlance()
            return .newData
        }
        guard userInfo["voice"] as? String == "processing" else {
            life.reportPushEvent(kind: "other", outcome: "received")
            return .noData
        }
        life.reportPushEvent(kind: "news", outcome: "received")
        // Beside the sync, never after it: iOS gives both about 30 s.
        async let glance: Void = life.refreshHomeGlance(atMostEvery: 10 * 60)
        await sync.pushed()
        await glance
        await syncRings()
        return .newData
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

extension View {
    /// The stores every screen reads, built once at launch: the one list, for the app and its debug poses alike.
    fileprivate func stores(of app: AppDelegate) -> some View {
        environment(app.capture).environment(\.library, app.library).environment(app.sync).environment(app.life)
            .environment(app.playback).environment(app.appleHealth).environment(app.onboarding)
            .environment(app.reportedPendant)
            .environment(\.facePictures, (app.life.parties.pictures).images)
            .stores(in: app.life)
    }

    /// What Life says, each kind in its own store, read from here and never through `LifeStore`
    /// (`scripts/gates/ios-life-store.test.ts`): each is one instance, for as long as `life` is.
    func stores(in life: LifeStore) -> some View {
        environment(life.reachability).environment(\.lifeReach, life.reachability.reach)
            .environment(\.reportDictation, DictationReporter(life: life))
            .environment(life.settingsActions).environment(life.cards).environment(
                life.messaging
            ).environment(life.thread)
            .environment(life.composers)
            .environment(life.hostUpdates).environment(life.hostMove).environment(life.parties).environment(life.toasts)
            .environment(life.designReadStore).environment(life.settingsStore).environment(life.instructionsStore)
            .environment(life.integrationsStore).environment(life.agentsStore).environment(life.agentWorkStore)
            .environment(life.peopleStore).environment(life.personStore).environment(life.personReachStore)
            .environment(life.mattersStore).environment(life.projectsStore)
            .environment(life.linksStore).environment(life.connectedLivesStore).environment(life.liveVoiceVoices)
            .environment(life.liveVoiceSession)
    }
}
