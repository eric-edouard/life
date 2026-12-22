import LifeNavigation
import LifeWire
import AppIntents
import BackgroundTasks
import Glance
import LifeUI
import Library
import MacLink
import OwnerSettings
import AudioPipeline
import ServerAPI
import SwiftUI
import Synchronization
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
            if OmiUpdateStates.isSelected {
                OmiUpdateStates()
            } else if HeyLifeStates.isSelected {
                HeyLifeStates().stores(of: appDelegate)
            } else if let ownerVoice = OwnerVoiceDemo.selected {
                OwnerVoiceDemo(state: ownerVoice).stores(of: appDelegate)
            } else if let recoveryDemo = OwnerVoiceRecoveryDemo.selected {
                OwnerVoiceRecoveryDemo(state: recoveryDemo).stores(of: appDelegate)
            } else if let demo = PendantDemo.selected {
                PendantDemo(state: demo).stores(of: appDelegate)
            } else if let at = CommandLine.arguments.firstIndex(of: "-catalog") {
                let rest = CommandLine.arguments.dropFirst(at + 1)
                if let page = rest.first, !page.hasPrefix("-") {
                    CatalogView(
                        page: page,
                        scrolled: rest.dropFirst().first.flatMap(Double.init).map { CGFloat($0) } ?? 0
                    )
                    .stores(of: appDelegate)
                } else {
                    CatalogView().stores(of: appDelegate)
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
                // What the notification extension recorded since (`AppGroup.keep`) goes as the app's own events.
                for kept in AppGroup.takeKeptEvents() {
                    appEvent(kept.name, kept.fields, at: kept.at)
                }
                await appDelegate.capture.resyncWhileActive()
            }
            .stores(of: appDelegate)
    }
    private func becameActive() { Task { await appDelegate.capture.becameActive() } }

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
    /// Life's reads (the thread's asks) and its pairing: the phone is one more app of Life's connector.
    lazy var life: LifeStore = {
        #if DEBUG
            let life = LifeStore(now: E2E.now, path: path)
        #else
            let life = LifeStore(path: path)
        #endif
        // Replayed answers carry no acts: every completed reply reads settings and applies the phone's picks.
        life.thread.completedReply = { [weak life] in
            Task { await life?.refreshSettings() }
        }
        life.appliesSettings = { [weak self, weak life] view in
            guard let self, let life else { return }
            PhoneSettings.apply(view, life: life, sync: sync, capture: capture, onboarding: onboarding)
        }
        life.thread.onHeyLifeChange = { [weak self] ask in self?.heyLifeChanged(ask) }
        return life
    }()
    /// The newest "Hey Life" ask on the Lock Screen and the Dynamic Island, or as a notification.
    let heyLifeOutside = HeyLifeLiveActivity()
    /// Plays recorded audio and marks it quiet for the Pendant.
    lazy var playback = PlaybackStore(library: library, sync: sync)
    /// The first pairing's questions, in the thread.
    lazy var onboarding = OnboardingStore(capture: capture, life: life)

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
        capture = CaptureStore()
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
        capture.notifier.actOnThread = { [weak self] action, route in
            guard let self else { return false }
            return await self.life.thread.actOnNotification(action, route: route, paired: self.life.pairedLife)
        }
        capture.notifier.threadArrived = { [weak self] pushId in
            await self?.life.showPushedExchange(pushId: pushId)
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
        let sync = sync
        AppDependencyManager.shared.add(dependency: sync)
        let life = life
        AppDependencyManager.shared.add(dependency: life)
        // A dictation a crash left open is closed and queued for the server before any upload reads it.
        Task { [library] in await DictationCapture.recover(library: library) }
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
        capture.onShortPress = { [sync] press in sync.pressTriggered(press) }
        life.thread.onCancelHeyLife = { [weak self] in
            self?.verifyingTask?.cancel()
            self?.verifyingTask = nil
        }
        sync.onHeyLifeSwitch = { [capture, weak sync] enabled, threshold, modelSha, client in
            capture.heyLifeShadow.setEnabled(enabled, threshold: threshold, modelSha: modelSha, client: client)
            capture.heyLifeLiveWords.setEnabled(enabled && (sync?.feed.switches?.transcription ?? false))
        }
        sync.onHeyLifePairingReset = { [capture] in
            capture.heyLifeShadow.resetForPairingChange()
            capture.heyLifeLiveWords.setEnabled(false)
        }
        if let library {
            capture.heyLifeShadow.setIsQuiet(
                now: { range, now in library.isQuietOrDictatingNow(overlapping: range, at: now) },
                full: { range, now in
                    do {
                        return try await library.isQuietOrDictating(overlapping: range, at: now)
                    } catch {
                        _ = report(error)
                        return true
                    }
                })
            capture.heyLifeLiveWords.setQuietGuard(
                HeyLifeLiveWords.QuietGuard(
                    isActiveDictation: { library.hasActiveDictation(at: $0) },
                    quietRanges: { library.recentQuietRanges(overlapping: $0) }))
        }
        capture.heyLifeShadow.setOnWakeCandidate { [weak self, capture, sync] start, end in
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
                    // Uploads already failing a while: this ask's words won't go either, until they do.
                    if let since = sync.uploadsFailingSince {
                        life.thread.uploadsFailing(sentThrough: sync.uploads?.sentThrough, since: since)
                    }
                }
                let ask = self.heyLifeOutside.ask(holding: start)
                sync.wakeTriggered(
                    source: source, start: start, end: end, ask: ask?.id, hasActivity: ask?.isShowing ?? false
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
        if life.isPaired, let left = heyLifeOutside.leftRunning { life.thread.resumeSpokenWake(left) }
        capture.onLiveWordsLost = { [weak self] reason in self?.life.thread.interruptSpokenWake(reason) }
        sync.onUploadsFailing = { [weak self] sentThrough, since in
            self?.life.thread.uploadsFailing(sentThrough: sentThrough, since: since)
        }
        followThreadCached()
        capture.start(client: { [sync] in sync.client })
        appEvent("app.launch", launch)
        // Titles in Life's faces: a large title (over 24 pt) in DM Sans, every title in cream, never the system's white.
        let titles = UINavigationBar.appearance()
        titles.largeTitleTextAttributes = [
            .font: TypeStep.largeTitle.uiFont(at: .large), .foregroundColor: UIColor(Palette.fg),
        ]
        titles.titleTextAttributes = [.foregroundColor: UIColor(Palette.fg)]
        // No page is open at launch: no page's file stays.
        PageTempFiles.shared.sweepAtLaunch()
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
            startLocation()
            appleHealth.start { [sync] in sync.client }
        }
        application.registerForRemoteNotifications()
        // The Mac drives the Hey Life Live Activity by push: register tokens over OAuth so revocation invalidates them.
        heyLifeOutside.sendToken = { [life] hex, askId in await life.setLiveActivityToken(hex, askId: askId) }
        // Back online, the pendant's run goes at once; Life's reads are made again when the app comes forward.
        Task { [path, sync] in await path.follow { sync.run() } }
        // Handlers must be registered before launch ends. `.main` delivers the task on the main actor.
        if !SyncStore.backgroundTaskID.isEmpty {
            BGTaskScheduler.shared.register(forTaskWithIdentifier: SyncStore.backgroundTaskID, using: .main) {
                [sync] task in
                MainActor.assumeIsolated { sync.handle(task) }
            }
        }
        return true
    }

    /// The newest "Hey Life" ask moved: outside Life it follows, live words hear only active/uncovered speech, and the
    /// pendant's level listener and Smart Turn stay armed through `joinsUntil` independently of `sent` or answer phase.
    private func heyLifeChanged(_ ask: HeyLifeState?) {
        if ask == nil || ask?.phase != .transcribing {
            verifyingTask?.cancel()
            verifyingTask = nil
        }
        heyLifeOutside.follow(ask)
        HeyLifeCue.follow(ask, isOnMainThread: capture.notifier.isOnMainThread)
        let isListening = ask?.phase == .listening && ask?.sent == nil
        let rehearOnce = !isListening && ask?.needsPreviewRehear == true
        let previewAsk = (isListening || rehearOnce) ? ask?.id : nil
        let previewSince = ask?.previewSince ?? ask?.wakes.first?.start
        let isContinuation = ask?.isContinuation == true
        capture.heyLifeLiveWords.follow(
            listening: previewAsk, since: previewSince, isContinuation: isContinuation, rehearOnce: rehearOnce,
            hear: { [sync] ogg, from, to, continuation in
                await Self.hearLiveWords(sync, ogg, from: from, to: to, isContinuation: continuation)
            },
            words: { [weak self] preview in await self?.heardLiveWords(preview) },
            onEmptyRehear: { [weak self] ask, since in
                await self?.life.thread.rehearFoundNoSpeech(ask: ask, since: since)
            })
        guard let ask, ask.isHearing(at: .now) else {
            capture.heyLifeShadow.setOnLevel(nil)
            speechEnd = nil
            silenceWatchdog?.cancel()
            silenceWatchdog = nil
            logTurnRecord()
            forgetSmartTurnAudio()
            return
        }
        let heard: LiveLevel = { [weak self] level, at, start, frames, pcm in
            Task { @MainActor in
                self?.heardPage(level: level, at: at, start: start, frames: frames, pcm: pcm)
            }
        }
        capture.heyLifeShadow.setOnLevel(heard)
        seedSpeechEndIfNeeded(for: ask)
    }

    /// Where the listening ask's speech ends, from its newest wake on: a new wake joining the ask starts it over.
    private var speechEnd: (wake: HeyLifeState.Wake, end: HeyLifeSpeechEnd)?
    /// How the newest wake's ask ended, logged once as `hey_life.turn_end`, and the wake it was logged for.
    private var turnRecord: HeyLifeTurnRecord?
    private var turnLogged: Date?
    /// Serialises audio writes and forgets into `SmartTurnRunner` so seeded chunks, live pages and forgets stay ordered.
    private var smartTurnKeep: Task<Void, Never>?

    private func keepSmartTurnAudio(_ chunks: [(start: Date, pcm: [Int16])]) {
        guard !chunks.isEmpty else { return }
        let previous = smartTurnKeep
        let smartTurn = capture.smartTurn
        smartTurnKeep = Task {
            await previous?.value
            await smartTurn.keep(chunks)
        }
    }

    private func forgetSmartTurnAudio() {
        let previous = smartTurnKeep
        let smartTurn = capture.smartTurn
        smartTurnKeep = Task {
            await previous?.value
            await smartTurn.forget()
        }
    }

    /// Seeds `HeyLifeSpeechEnd`, `HeyLifeTurnRecord`, and `SmartTurnRunner` once per wake from the deduplicated
    /// retained tail (`retainedChunks(since: wake.start)`), including the triggering page. Loud speech from
    /// `wake.start` counts toward the plain 2 s cut only; Smart Turn's early 1 s cut requires `spoken` (0.5 s) of loud
    /// speech after `wake.end`.
    private static func activeWake(of ask: HeyLifeState) -> HeyLifeState.Wake? {
        if ask.speechCutoff != nil, let activeStart = ask.activeWakeStart,
            let matched = ask.wakes.first(where: { abs($0.start.timeIntervalSince(activeStart)) <= 0.5 })
        {
            return matched
        }
        return ask.wakes.last
    }

    private func seedSpeechEndIfNeeded(for ask: HeyLifeState) {
        guard let wake = Self.activeWake(of: ask) else { return }
        if speechEnd?.wake == wake {
            // After a tap or earlier covered interval before any cut fired, advance turn-end past covered audio.
            if let cutoff = ask.speechCutoff, speechEnd?.end.ended == nil,
                let after = speechEnd?.end.after, cutoff > after
            {
                speechEnd = (wake, HeyLifeSpeechEnd(after: cutoff))
            }
            return
        }
        guard library?.hasActiveDictation(at: .now) != true else { return }
        let initialAfter = max(wake.start, ask.speechCutoff ?? wake.start)
        let initialQuickAfter = max(wake.end, ask.speechCutoff ?? wake.end)
        speechEnd = (wake, HeyLifeSpeechEnd(after: initialAfter, quickAfter: initialQuickAfter))
        let decoded = HeyLifeLiveWords.decode(capture.heyLifeLiveWords.retainedChunks(since: initialAfter))
        guard !decoded.isEmpty else { return }
        keepSmartTurnAudio(decoded)
        let sampleRate = Int(PendantAudio.sampleRate)
        var lastSeedEnd: Date?
        for (start, pcm) in decoded {
            let frames = HeyLifeSpeechEnd.levels(of: pcm, sampleRate: sampleRate)
            let duration = Double(pcm.count) / Double(sampleRate)
            lastSeedEnd = max(lastSeedEnd ?? start, start.addingTimeInterval(duration))
            record(start: start, frames: frames, duration: duration, wake: wake)
            guard ask.phase == .listening, ask.sent == nil, speechEnd?.wake == wake, speechEnd?.end.ended == nil
            else { continue }
            if let end = speechEnd?.end.heard(start: start, levels: frames, duration: duration) {
                turnRecord?.ended(
                    speechEnd: end, decidedAt: end.addingTimeInterval(HeyLifeSpeechEnd.quiet), bySmartTurn: false)
                cut(ask: ask.id, wake: wake, at: end, isContinuation: ask.isContinuation == true)
            }
        }
        guard ask.phase == .listening, ask.sent == nil, speechEnd?.wake == wake, speechEnd?.end.ended == nil
        else { return }
        if let lastSeedEnd {
            armSilenceWatchdog(askId: ask.id, wake: wake, pageEnd: lastSeedEnd)
        }
        guard let asks = speechEnd?.end.asks, !asks.isEmpty,
            let armAfter = speechEnd?.end.after
        else { return }
        Task { await askSmartTurn(asks, askId: ask.id, wake: wake, armAfter: armAfter) }
    }

    /// Re-checks phone dictation and quiet ranges on the main actor right before any wake side effect fires, closing
    /// the async handoff window between the background detector and an opening dictation.
    private func isWakeSuppressed(start: Date, end: Date) async -> Bool {
        guard let library else { return false }
        let span = CaptureInstant(min(start, end))..<CaptureInstant(max(start, end))
        do {
            return try await library.isQuietOrDictating(overlapping: span, at: .now)
        } catch {
            _ = report(error)
            return true
        }
    }

    /// One live page from the wake detector: updates the level meter unless the page overlaps quiet/dictation audio or
    /// ends at or before the active cut or covered audio (a duplicate or stale page never re-arms `.transcribing`),
    /// then advances turn-end detection.
    private func heardPage(level: Double, at: Date, start: Date?, frames: [Double], pcm: [Int16]) {
        let duration = Double(pcm.count) / Double(PendantAudio.sampleRate)
        let pageEnd = start.map { $0.addingTimeInterval(duration) }
        let pageRange =
            if let start, let pageEnd {
                CaptureInstant(start)..<CaptureInstant(pageEnd)
            } else {
                CaptureInstant(at.addingTimeInterval(-duration))..<CaptureInstant(at)
            }
        if library?.isQuietOrDictatingNow(overlapping: pageRange, at: .now) == true { return }
        let activeCut = speechEnd?.end.ended ?? life.thread.heyLife.shown?.speechCutoff
        let isBeforeCut = activeCut.flatMap { ended in pageEnd.map { $0 <= ended } } ?? false
        if !isBeforeCut {
            let isTranscribing = life.thread.heyLife.shown?.phase == .transcribing
            // Only frames starting strictly at or after `activeCut` may re-arm, so pre-cut speech never leaks into
            // the post-cut threshold. While `.transcribing`, require >= 2 loud post-cut frames (~200ms) and suppress
            // missing-timestamp peaks from flipping back to listening.
            let liveLevel: Double
            if let activeCut, let start, !frames.isEmpty, start < activeCut || isTranscribing {
                let pastCut = frames.enumerated().compactMap { index, value -> Double? in
                    let frameStart = start.addingTimeInterval(Double(index) * HeyLifeSpeechEnd.frame)
                    return frameStart >= activeCut ? value : nil
                }
                let peak = pastCut.max() ?? 0
                if isTranscribing && pastCut.count(where: { $0 >= HeyLifeState.speechLevel }) < 2 {
                    liveLevel = min(peak, HeyLifeState.speechLevel - 0.01)
                } else {
                    liveLevel = peak
                }
            } else if isTranscribing {
                liveLevel = min(level, HeyLifeState.speechLevel - 0.01)
            } else {
                liveLevel = level
            }
            life.thread.heardLevel(liveLevel, at: at)
            if isTranscribing, life.thread.heyLife.shown?.phase == .listening {
                // User resumed speaking before verification finished: cancel the stale cut so it never sends mid-sentence.
                verifyingTask?.cancel()
                verifyingTask = nil
            }
        }
        if let start { heardLive(start: start, frames: frames, pcm: pcm) }
    }

    /// One live page while an ask is heard: once his speech after its newest wake ends (Smart Turn's quick end or the
    /// plain quiet, `HeyLifeSpeechEnd`), the ask says "Transcribing" and his words go at once (`SyncStore.speechEnded`).
    /// Listening again after an end, tap, verified send, or earlier answer re-arms Smart Turn for the continuation.
    private func heardLive(start: Date, frames: [Double], pcm: [Int16]) {
        guard let ask = life.thread.heyLife.shown, ask.isHearing(at: start), let wake = Self.activeWake(of: ask)
        else { return }
        let duration = Double(pcm.count) / Double(PendantAudio.sampleRate)
        if speechEnd?.wake != wake {
            seedSpeechEndIfNeeded(for: ask)
        } else if let cutoff = ask.speechCutoff, speechEnd?.end.ended == nil,
            let after = speechEnd?.end.after, cutoff > after
        {
            speechEnd = (wake, HeyLifeSpeechEnd(after: cutoff))
        }
        // Each page's audio reaches Smart Turn in order, before any of its asks.
        keepSmartTurnAudio([(start: start, pcm: pcm)])
        record(start: start, frames: frames, duration: duration, wake: wake)
        guard ask.phase == .listening, ask.sent == nil else {
            silenceWatchdog?.cancel()
            silenceWatchdog = nil
            return
        }
        if let next = speechEnd?.end.next {
            speechEnd = (wake, next)
        }
        if let end = speechEnd?.end.heard(start: start, levels: frames, duration: duration) {
            turnRecord?.ended(
                speechEnd: end, decidedAt: end.addingTimeInterval(HeyLifeSpeechEnd.quiet), bySmartTurn: false)
            cut(ask: ask.id, wake: wake, at: end, isContinuation: ask.isContinuation == true)
            return
        }
        let pageEnd = start.addingTimeInterval(duration)
        armSilenceWatchdog(askId: ask.id, wake: wake, pageEnd: pageEnd)
        guard let asks = speechEnd?.end.asks, !asks.isEmpty, let armAfter = speechEnd?.end.after else { return }
        Task { await askSmartTurn(asks, askId: ask.id, wake: wake, armAfter: armAfter) }
    }

    /// Wall-clock watchdog when the pendant's firmware VAD stops sending BLE pages during silence: runs Smart Turn at
    /// `quickQuiet` + BLE margin, then falls back to plain `quiet`, always calling `cut(...)` + fast verification.
    private var silenceWatchdog: Task<Void, Never>?

    /// Minimum inactivity past the pendant's normal ~1.5 s BLE page cadence before assuming firmware VAD paused pages.
    private static let blePageCadenceMargin: TimeInterval = 1.8

    private func armSilenceWatchdog(askId: UUID, wake: HeyLifeState.Wake, pageEnd: Date) {
        silenceWatchdog?.cancel()
        silenceWatchdog = nil
        guard let current = speechEnd, current.wake == wake, current.end.ended == nil,
            let lastLoud = current.end.lastLoud,
            current.end.canEnd
        else { return }
        let armAfter = current.end.after
        let alreadyQuiet = max(0, pageEnd.timeIntervalSince(lastLoud))
        // Never fire before a normal 1.5 s live BLE page has had time to arrive and cancel this watchdog.
        let quickDelay = max(Self.blePageCadenceMargin, HeyLifeSpeechEnd.quickQuiet - alreadyQuiet)
        let quietDelay = max(
            quickDelay + (HeyLifeSpeechEnd.quiet - HeyLifeSpeechEnd.quickQuiet),
            HeyLifeSpeechEnd.quiet - alreadyQuiet + Self.blePageCadenceMargin)
        silenceWatchdog = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(quickDelay)) } catch { return }
            guard let self, !Task.isCancelled,
                let active = self.speechEnd, active.wake == wake, active.end.after == armAfter,
                active.end.ended == nil, active.end.lastLoud == lastLoud,
                let shown = self.life.thread.heyLife.shown, shown.id == askId,
                shown.phase == .listening, shown.sent == nil
            else { return }
            if active.end.canAskSmartTurn {
                await self.smartTurnKeep?.value
                let syntheticAsk = HeyLifeSpeechEnd.Ask(
                    at: lastLoud.addingTimeInterval(HeyLifeSpeechEnd.quickQuiet),
                    quiet: HeyLifeSpeechEnd.quickQuiet,
                    speechEnd: lastLoud)
                let answer = await self.capture.smartTurn.probability(from: armAfter, to: pageEnd)
                guard !Task.isCancelled,
                    var arm = self.speechEnd?.end, self.speechEnd?.wake == wake, arm.after == armAfter,
                    arm.ended == nil, arm.lastLoud == lastLoud,
                    let stillShown = self.life.thread.heyLife.shown, stillShown.id == askId,
                    stillShown.phase == .listening, stillShown.sent == nil
                else { return }
                let end = answer.probability.flatMap { arm.decided(syntheticAsk, probability: $0) }
                self.speechEnd = (wake, arm)
                if self.turnRecord?.after == wake.end {
                    self.turnRecord?.answered(
                        syntheticAsk, probability: answer.probability, latency: answer.latency, ended: end != nil)
                }
                if let end {
                    self.cut(ask: askId, wake: wake, at: end, isContinuation: stillShown.isContinuation == true)
                    return
                }
            }
            let remaining = max(0, quietDelay - quickDelay)
            if remaining > 0 {
                do { try await Task.sleep(for: .seconds(remaining)) } catch { return }
            }
            guard !Task.isCancelled,
                var arm = self.speechEnd?.end, self.speechEnd?.wake == wake, arm.after == armAfter,
                arm.ended == nil, arm.lastLoud == lastLoud,
                let stillShown = self.life.thread.heyLife.shown, stillShown.id == askId,
                stillShown.phase == .listening, stillShown.sent == nil
            else { return }
            let quietAt = lastLoud.addingTimeInterval(HeyLifeSpeechEnd.quiet)
            guard let end = arm.silenceElapsed(to: quietAt) else { return }
            self.speechEnd = (wake, arm)
            self.turnRecord?.ended(speechEnd: end, decidedAt: quietAt, bySmartTurn: false)
            self.cut(ask: askId, wake: wake, at: end, isContinuation: stillShown.isContinuation == true)
        }
    }

    /// Asks Smart Turn, one quiet frame after another, whether his turn was complete; its first yes ends his speech.
    /// Not loaded or failing, it never answers yes and the plain quiet ends it.
    private func askSmartTurn(
        _ asks: [HeyLifeSpeechEnd.Ask], askId: UUID, wake: HeyLifeState.Wake, armAfter: Date
    ) async {
        await smartTurnKeep?.value
        for ask in asks {
            // A newer wake, a re-arm, an end already said, or his speech since: these asks are moot.
            guard speechEnd?.wake == wake, speechEnd?.end.after == armAfter, speechEnd?.end.ended == nil,
                speechEnd?.end.lastLoud == ask.speechEnd
            else { return }
            let answer = await capture.smartTurn.probability(from: armAfter, to: ask.at)
            guard speechEnd?.wake == wake, speechEnd?.end.after == armAfter, var arm = speechEnd?.end,
                let shown = life.thread.heyLife.shown, shown.id == askId, shown.phase == .listening, shown.sent == nil
            else { return }
            let end = answer.probability.flatMap { arm.decided(ask, probability: $0) }
            speechEnd = (wake, arm)
            if turnRecord?.after == wake.end {
                turnRecord?.answered(ask, probability: answer.probability, latency: answer.latency, ended: end != nil)
            }
            guard let end else { continue }
            cut(ask: askId, wake: wake, at: end, isContinuation: shown.isContinuation == true)
            return
        }
    }

    /// In-flight speaker verification for the active wake cut: cancelled immediately if the ask is cancelled.
    private var verifyingTask: Task<Void, Never>?

    /// His speech after `wake` ended at `end`: moves the ask to "Transcribing", ends its fragment, and runs fast
    /// owner-voice verification for both initial wakes and continuations.
    private func cut(ask: UUID, wake: HeyLifeState.Wake, at end: Date, isContinuation: Bool) {
        silenceWatchdog?.cancel()
        silenceWatchdog = nil
        life.thread.speechEnded(wakeStart: wake.start, at: end)
        sync.speechEnded(source: CaptureStore.deviceID, wakeStart: wake.start, at: end)
        verifyingTask?.cancel()
        verifyingTask = Task { await sendVerifiedWords(ask: ask, speechEnd: end, isContinuation: isContinuation) }
    }

    /// How long his ask waits at its speech end for the paired computer's verdict before the pendant's ask stays his
    /// ask: a verdict (turns, then one embedding per turn) takes well under it.
    private static let verdictWait: Duration = .seconds(4)

    /// His speech ended (the owner's rulings of 21 Dec 2026: hands-free yes, ship live): everything heard since the wake
    /// goes once to the paired computer, which gives his words only when the wake phrase opens them and every turn
    /// is his voice (`POST /dictation/hey-life/verified`). Those words go as his ask with their exact submitted audio
    /// bounds (`LifeThread.sendHeyLifeWords(_:ask:speechEnd:audioStart:audioEnd:)`).
    private func sendVerifiedWords(ask: UUID, speechEnd: Date, isContinuation: Bool) async {
        let why = VerdictWhy()
        let verify: HeyLifeLiveWords.Verify = { [sync] ogg, from, to in
            guard let client = sync.client else {
                why.set("unpaired")
                return nil
            }
            do {
                let verdict = try await client.heyLifeVerifiedWords(
                    ogg, from: from, to: to, isContinuation: isContinuation)
                why.set(verdict.why)
                return verdict.text
            } catch ServerClient.ClientError.server(_, let code?, _) {
                why.set(code)
                return nil
            } catch is CancellationError {
                return nil
            } catch {
                if !Task.isCancelled { why.set("request_failed") }
                return nil
            }
        }
        let localSkip = VerdictWhy()
        let verified = await capture.heyLifeLiveWords.verifiedWords(
            ask: ask, within: Self.verdictWait,
            onSkip: { localSkip.set($0) },
            verify: verify
        )
        // Seconds and a reason only, never the words: live tuning of the verified send.
        let since = String(format: "%.1f", Date.now.timeIntervalSince(speechEnd))
        guard let verified else {
            let reason: String
            if let local = localSkip.value, local != "server_empty" {
                reason = local
            } else {
                reason = why.value ?? localSkip.value ?? "no_verdict"
            }
            appEvent("hey_life.auto_send_skipped", ["sinceSpeechEndS": since, "why": reason])
            if reason == "held" {
                // Mac dictation quiet range held this wake; batch upload will also hold it, so clear the composer.
                life.thread.dismissHeldHeyLife(ask: ask)
            }
            return
        }
        guard !Task.isCancelled,
            let current = life.thread.heyLife.shown,
            current.id == ask,
            current.phase == .transcribing
        else {
            appEvent("hey_life.auto_send_skipped", ["sinceSpeechEndS": since, "why": "resumed_speaking"])
            return
        }
        guard
            life.thread.sendHeyLifeWords(
                verified.text, ask: ask, speechEnd: speechEnd,
                audioStart: verified.audioStart, audioEnd: verified.audioEnd) != nil
        else {
            appEvent("hey_life.auto_send_skipped", ["sinceSpeechEndS": since, "why": "not_waiting"])
            return
        }
        appEvent("hey_life.auto_sent", ["sinceSpeechEndS": since])
    }

    /// Feeds the page or seeded chunk to its wake's record: a new wake logs the last one's first.
    private func record(start: Date, frames: [Double], duration: TimeInterval, wake: HeyLifeState.Wake) {
        guard turnLogged != wake.end else { return }
        if turnRecord?.after != wake.end {
            logTurnRecord()
            turnRecord = HeyLifeTurnRecord(after: wake.end)
        }
        turnRecord?.heard(start: start, levels: frames, duration: duration)
        if turnRecord?.isDone == true { logTurnRecord() }
    }

    private func logTurnRecord() {
        guard let turnRecord else { return }
        appEvent("hey_life.turn_end", turnRecord.fields)
        turnLogged = turnRecord.after
        self.turnRecord = nil
    }

    /// One hearing of a "Hey Life" ask's live words by the paired computer: `held` (it may be his dictation to the
    /// Mac) or a failed request tries again with more; Hey Life or transcription off, no speech service, or a refusal stops.
    private static func hearLiveWords(
        _ sync: SyncStore, _ ogg: Data, from: Date, to: Date, isContinuation: Bool
    ) async -> HeyLifeLiveWords.Heard {
        guard let client = sync.client else { return .held }
        do {
            return .words(try await client.heyLifeWords(ogg, from: from, to: to, isContinuation: isContinuation))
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

    /// The ask whose first live words were logged (`hey_life.live_words`).
    private var liveWordsLogged: UUID?

    private func heardLiveWords(_ preview: HeyLifeLiveWords.Preview) {
        life.thread.heardWords(preview.words, start: preview.audioStart, end: preview.audioEnd, ask: preview.ask)
        guard liveWordsLogged != preview.ask, let shown = life.thread.heyLife.shown, shown.id == preview.ask,
            let wake = shown.wakes.first
        else { return }
        liveWordsLogged = preview.ask
        // Seconds only, never the words: the wake → first words time.
        appEvent("hey_life.live_words", ["sinceWakeS": String(format: "%.1f", Date.now.timeIntervalSince(wake.end))])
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

    private static func isSettled(_ ask: HeyLifeState) -> Bool {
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
        if capture.hasKnownPendant { location.claim() }
    }

    func applicationProtectedDataDidBecomeAvailable(_ application: UIApplication) {
        life.restoreProtectedCachesIfNeeded()
        Task { await appleHealth.sync(sync.client) }
    }

    /// Kept for the runs to send (`PushToken`) until the paired server has it, and uploaded immediately on wake.
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
        PushToken.keep(token)
        sync.uploadPushToken()
    }

    /// The server's silent push (`"voice": "processing"`): words or a summary landed, or blocks are wanted; or Life's
    /// cards that left its inbox, whose notifications go. A push carries its kind and ids, never words: an alert's fixed
    /// words per kind go through the notification center instead.
    func application(
        _ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any]
    ) async -> UIBackgroundFetchResult {
        if case .removed(let gone)? = NotificationRoute(userInfo: userInfo) {
            await LifeStore.removeNotifications(sparingResults: true) { gone.contains($0) }
            // The badge follows the same read: what left the inbox no longer counts.
            await life.refreshItems(sparingResults: true)
            if !sync.feed.pushTokenRegistered { application.registerForRemoteNotifications() }
            return .newData
        }
        guard userInfo["voice"] as? String == "processing" else { return .noData }
        await sync.pushed()
        return .newData
    }
}

extension EnvironmentValues {
    /// The library opened at launch (`AppDelegate.library`); `nil` when it didn't open, and in previews without one.
    @Entry var library: LibraryStore?
    /// The window's horizontal size class, set once at the root: a split view's list column is compact even on the
    /// open iPhone Duo, so a rule about the whole screen's width (`reportsSideColumn`) reads this, never the column's.
    @Entry var windowSizeClass: UserInterfaceSizeClass?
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
            .environment(\.facePictures, (app.life.parties.pictures).images)
    }
}

/// Why the paired computer gave no words for a verified send: a reason code only, never words (`hey_life.auto_send_skipped`).
nonisolated private final class VerdictWhy: Sendable {
    private let why = Mutex<String?>(nil)
    var value: String? { why.withLock { $0 } }
    func set(_ value: String?) { why.withLock { $0 = value } }
}
