import AudioPipeline
import BackgroundTasks
import Capture
import CaptureTypes
import Foundation
import Glance
import Health
import Library
import LifeNavigation
import LifeWire
import MacLink
import Network
import Observation
import PendantProtocol
import ServerAPI
import SourceStore
import Synchronization
import Timeline
import UIKit
import Upload

/// The phone's one run owner (docs/sync.md): it starts the Kit driver's run (`Driver`, whose steps are listed there)
/// after each Bluetooth sync that saved audio, on the server's silent push, on an edit, in a `BGProcessingTask`, when
/// the app comes forward. One task does it, one run at a time: a trigger
/// during a run makes one more. While the app is on screen and nothing else is asked, that same task follows the feed
/// with a long poll, which a trigger cuts short. A cancelled run loses nothing: the next resumes. The raw backup goes in
/// a second task beside it (`backUp`), so new speech never waits behind an item that takes minutes.
///
/// It also owns the pendant server's one status (`ConnectionSummary`), read from the uploader, the outbox and the last
/// pull, nothing else. Screens read again (`generation`) only when a run or a pull
/// changed something, or the outbox did, and only while the app is in front: once more when it comes forward.
@Observable
final class SyncStore {
    /// The one in Info.plist (`$(PHONE_BUNDLE_ID).processing`, project.yml).
    static let backgroundTaskID =
        !PhoneServices.usesBackgroundTasks
        ? ""
        : (Bundle.main.object(forInfoDictionaryKey: "BGTaskSchedulerPermittedIdentifiers") as? [String])?.first ?? ""

    /// The phone's network path, shared with Life's store.
    let path: NetworkPath
    /// Bumped whenever the cache, the uploads or the outbox changed while the app is in front, and when it comes
    /// forward: screens read again. Never in the background, where nothing shows them and the reloads cost about a
    /// third of the app's CPU (Oct 20).
    private(set) var generation = 0
    /// A dictation has this phone's microphone: what the pendant hears meanwhile goes to no ask.
    var isDictating: Bool { dictation != nil }
    /// Non-blocking snapshot of `isDictating` for background live audio paths.
    @ObservationIgnored nonisolated private let activeDictation = Mutex(false)
    nonisolated var isDictatingNow: Bool { activeDictation.withLock { $0 } }
    /// The newest one: an earlier one still closing never clears it.
    var dictation: ObjectIdentifier? {
        didSet { activeDictation.withLock { $0 = dictation != nil } }
    }
    /// Blocks or maps the server doesn't have yet; `nil` before the cutover.
    private(set) var uploads: UploadStatus?
    /// Raw packs the server doesn't have yet, and the newest snapshot the server holds (`Uploader.backUp`).
    private(set) var backup: Uploader.BackupStatus?
    /// The owner's edits not accepted yet, and the refused ones.
    private(set) var pending = PendingEdits([])
    /// The last complete pull: the Mac, the switches, and when it ended (`pulledAt`).
    private(set) var feed = ServerClient.FeedState()
    /// Called whenever `feed.switches?.heyLife`, `heyLifeThreshold`, or `heyLifeModelSha` syncs so the shadow detector
    /// loads, hot-swaps, updates its threshold, or releases its model.
    @ObservationIgnored var onHeyLifeSwitch: ((Bool, Float?, String?, ServerClient?) -> Void)?
    /// Uploads are failing, sent only before this instant, since the second: a "Hey Life" ask whose words are among
    /// those not sent ends once that held a while (`SpokenAsks.uploadsFailing`). Told on every read while they fail.
    @ObservationIgnored var onUploadsFailing: ((Date?, Date) -> Void)?
    /// Told on every read how far the uploads reached the computer (`UploadStatus.sentThrough`).
    @ObservationIgnored var onSentThrough: ((Date) -> Void)?
    /// Since when uploads have failed, read by read (`UploadStatus.failingSince`); nil while they go through.
    private var uploadsFailingSince: Date?
    /// Called on server forget or pairing change so any cached wake model is cleared.
    @ObservationIgnored var onHeyLifePairingReset: (() -> Void)?
    /// Live conversations waiting, by the feed's reason.
    private(set) var waiting: [WaitingReason: Int] = [:]
    /// What the pulls say about the server's answer (`PullHealth`): shown only once established.
    private(set) var pull = PullHealth()
    /// The connector refused the Life access token with 401. A successful pull clears this.
    private(set) var tokenRefused = false
    /// The server this phone is paired with (`DeviceToken.app.paired`); nil until it is.
    private(set) var server: URL?
    /// Cached pinned Voice server identity; refreshed with `server` so SwiftUI views don't re-read defaults or
    /// subscribe to `generation` on every body pass.
    private(set) var pairedServerID: String?
    /// Last time the on-phone wake detector fired for "Hey Life" while enabled.
    private(set) var lastWakeHeardAt: Date?
    var voiceChecks = VoiceProfileChecks()
    var isPaired: Bool { server != nil }

    @ObservationIgnored private let capture: CaptureStore
    @ObservationIgnored let library: LibraryStore?
    @ObservationIgnored private var driver: Driver?
    /// The capture slot `driver` reads (`CaptureStore.deviceID`).
    @ObservationIgnored private var driverDeviceID: String?
    /// Whether `driver` was built with a paired pendant (`CaptureStore.pairedPeripheral != nil`).
    @ObservationIgnored private var driverHasActivePendant = false
    /// The paired server identity `driver` is pinned to (`PinnedPairing.serverID`).
    @ObservationIgnored private var driverServerID: String?
    /// Whether `driver` was built with a capture half (`capture.sourceStore != nil`).
    @ObservationIgnored private var driverHasCapture = false
    /// Fences every client handed out (`client`, each `Driver`'s) to the pairing it was built under.
    @ObservationIgnored nonisolated private let fence = PairingFence(life: LifeStore.sharedSession)
    /// The driver's derived-audio worker, for playback.
    @ObservationIgnored private var worker: DerivedAudioWorker?
    /// The one task that runs and pulls (`loop`).
    @ObservationIgnored private var current: Task<Void, Never>?
    /// A run was asked for since the last one started.
    @ObservationIgnored private var again = false
    /// Only new audio asked for the run waiting, which in the background may wait for `audioGap`.
    @ObservationIgnored private var audioOnly = false
    @ObservationIgnored private var lastRunStart = Date.distantPast
    /// While a live short press's trailing audio page is sealing, new audio bypasses `audioGap`.
    @ObservationIgnored private var pressWindowUntil: Date = .distantPast
    /// A wake cancelled the run going on (`run(preempting:)`): a new one starts the moment it stops.
    @ObservationIgnored private var preempted = false
    /// The long poll (or its wait after a failure) going on, which a trigger cancels.
    @ObservationIgnored private var polling: Task<Void, Never>?
    /// The raw backup's round going on, beside the runs (`backUp`).
    @ObservationIgnored private var backingUp: Task<Void, Never>?
    /// The cleanup of the old app's imported recordings was tried this launch (`dropImportedAudio`).
    @ObservationIgnored private var importedAudioChecked = false
    /// Keeps the app running while a run finishes after it went to the background (about 30 s).
    @ObservationIgnored private var awake = UIBackgroundTaskIdentifier.invalid
    @ObservationIgnored private var backgroundRunRequested = false

    init(
        capture: CaptureStore, library: LibraryStore?, path: NetworkPath = NetworkPath(),
        server: URL? = DeviceToken.app.paired
    ) {
        self.capture = capture
        self.path = path
        self.library = library
        self.server = server
        self.pairedServerID = server == nil ? nil : DeviceToken.app.pinned?.serverID
    }

    #if DEBUG
        static func preview(capture: CaptureStore = .preview(), library: LibraryStore? = nil) -> SyncStore {
            SyncStore(capture: capture, library: library, server: nil)
        }
    #endif

    // MARK: Status

    /// The paired server's client, pinned to this pairing and refused once it changes; nil until paired. Take one per
    /// piece of work: a client kept past a new pairing refuses.
    nonisolated var client: ServerClient? { fence.client(DeviceToken.app.pinned, session: Self.session) }

    // MARK: Triggers

    /// In the background, a run that only new audio asked for starts at least this long after the previous one started:
    /// cheap runs back to back cost CPU for no gain.
    private static let audioGap: TimeInterval = 15
    /// A wake cancels a run going on this long or more (`run(preempting:)`); a run takes about a second without a backlog.
    private static let preemptAfter: TimeInterval = 3

    /// Live short button press: persists the press for accelerated upload/server notification, opens a short
    /// arrival window so trailing pages bypass `audioGap`, and triggers an immediate run.
    func pressTriggered(_ press: ShortPress, queued: @escaping (Bool) -> Void) {
        capture.notifier.receivedPress()
        pressWindowUntil = max(pressWindowUntil, Date.now.addingTimeInterval(4.5))
        queuePress(press, queued: queued)
    }

    @ObservationIgnored private var changingPairing = false

    func queuePress(_ press: ShortPress, queued: @escaping (Bool) -> Void) {
        if let uploader = setUp()?.uploader {
            Task {
                do {
                    try await uploader.notePress(id: press.id, at: press.at)
                    queued(true)
                    run(preempting: true)
                } catch {
                    queued(false)
                    _ = report(error)
                }
            }
        } else {
            queued(false)
        }
    }

    /// Best-effort live wake hint from the on-phone detector: accelerates uploads while the request finishes and posts
    /// `POST /sources/{sourceId}/wakes` so the voice server cuts on a short pause. Fallback transcript still catches misses.
    /// `ended`: no ask comes of this wake, as the voice server says: it turned the mark down (Hey Life is off on the
    /// Mac, `wakeRefused`), or its words wait on something only he can change (`transcriptionOff`).
    /// `ask`: the phone's ask this wake opened or joined; `hasActivity`: its Live Activity shows already, so the Mac
    /// starts none by push. `notPosted`: the post failed.
    func wakeTriggered(
        source: String, start: Date, end: Date, ask: UUID?, hasActivity: Bool,
        notPosted: @escaping @MainActor (any Error) -> Void,
        ended: @escaping @MainActor (HeyLifeEnd) -> Void
    ) {
        guard feed.switches?.heyLife == true else { return }
        lastWakeHeardAt = .now
        // Keep trailing question + post-speech silence pages bypassing the 15 s background audioGap.
        pressWindowUntil = max(pressWindowUntil, Date.now.addingTimeInterval(25.0))
        // The wake's words go first: no background rest between fragments, and a run going on (a backlog's, which took
        // 19 s on 21 Dec 2026) gives way to a new one that indexes and sends them now. Speech before the greeting is
        // cut off it, so it goes while he asks and his ask's fragment stays short (entry 326: one 54 s fragment).
        if let uploader = setUp()?.uploader {
            Task {
                await uploader.noteCut(at: CaptureInstant(start.addingTimeInterval(-Self.wakeLead)))
                await uploader.hurry(until: .now + .seconds(25))
                run(preempting: true)
            }
        } else {
            run(preempting: true)
        }
        // Uploads failing since about the wake are said once that held (`SpokenAsks.uploadsFailing`), with no page to
        // start a run by then, unless iOS suspends the app first.
        Task {
            do {
                try await Task.sleep(for: .seconds(HeyLifeEnd.holds + 5))
            } catch {
                return
            }
            run(audio: false)
        }
        if let client {
            Task {
                let isAccepted: Bool
                do {
                    isAccepted = try await client.postWake(
                        source: source, start: start, end: end, ask: ask, hasActivity: hasActivity)
                } catch {
                    appEvent("wake.post_failed", ["error": "\(error)"])
                    notPosted(error)
                    run(audio: false)
                    return
                }
                run(audio: false)
                guard isAccepted else { return ended(.wakeRefused) }
                do {
                    if let end = try await client.latestTurns().wordless.blockedBy?.heyLifeEnd { ended(end) }
                } catch {
                    appEvent("wake.blocker_read_failed", ["error": "\(error)"])
                }
            }
        } else {
            run(audio: false)
        }
    }

    /// How far before a wake's `start` the speech before the greeting is cut: the detector places `start` 1.5 s before
    /// the end of the page it fired on, so the greeting began at most about a second before it; a page ending at least
    /// 3 s before (pages are at most 1.64 s) ends before the greeting, which stays whole in his ask's fragment.
    private static let wakeLead: TimeInterval = 3

    /// His speech after the wake at `wakeStart` ended at `end` (`HeyLifeSpeechEnd`): his ask's fragment ends at the
    /// first page past its padding, sent now with no heard-through wait, and the voice server closes its block there
    /// (`POST /sources/{sourceId}/wakes/speech-end`) instead of waiting for a pause sent-through proves.
    /// `isClosed`: he turned to something else there, so nothing he says later joins his ask.
    func speechEnded(source: String, wakeStart: Date, at end: Date, isClosed: Bool) {
        guard feed.switches?.heyLife == true else { return }
        appEvent("wake.speech_end", ["sinceEndMs": "\(Int(Date.now.timeIntervalSince(end) * 1000))"])
        pressWindowUntil = max(pressWindowUntil, Date.now.addingTimeInterval(10))
        if let uploader = setUp()?.uploader {
            Task {
                // Past the padding his kept speech has: the fragment holds all of it.
                await uploader.noteCut(at: CaptureInstant(end).advanced(by: SpeechPolicy().paddingMillis))
                await uploader.hurry(until: .now + .seconds(25))
                run(preempting: true)
            }
        }
        guard let client else { return }
        Task {
            do {
                try await client.postWakeSpeechEnd(source: source, start: wakeStart, speechEnd: end, closed: isClosed)
            } catch {
                appEvent("wake.speech_end_failed", ["error": "\(error)"])
            }
        }
    }

    /// New audio was saved, the server pushed, the owner edited or came back: run now, or once more after the run going
    /// on. A long poll going on stops for it. `audio`: a Bluetooth sync saved pages; in the background that waits out
    /// `audioGap`, remembered, unless another trigger comes first or a short-press window is active. `preempting`: a
    /// "Hey Life" wake cancels the run going on and starts a new one as soon as it stops; a cancelled run loses nothing,
    /// and a fragment sent again answers the same one.
    func run(audio: Bool = false, preempting: Bool = false) {
        if UIApplication.shared.applicationState == .background { requestBackgroundRun() }
        let urgentAudio: Bool = audio && Date.now < pressWindowUntil
        let effectiveAudio: Bool = audio && !urgentAudio
        audioOnly = effectiveAudio && (!again || audioOnly)
        again = true
        polling?.cancel()
        // A run begun in the last few seconds already reads the wake's audio: cancelling it would only start over.
        if preempting, let running = current, Date.now.timeIntervalSince(lastRunStart) > Self.preemptAfter {
            preempted = true
            running.cancel()
            appEvent("sync.preempted")
        }
        guard current == nil else { return }
        stayAwake()
        current = Task {
            await loop()
            current = nil
            if preempted {
                preempted = false
                return run()
            }
            if backingUp == nil { endAwake() }
        }
    }

    private var isOnScreen: Bool {
        let state = UIApplication.shared.applicationState
        return LiveReadVisibility(isActive: state == .active, isInactive: state == .inactive).isOnScreen
    }

    /// Runs while asked; then, while the app is on screen, follows the feed with one long poll after another, so a
    /// word landing on the server shows in seconds.
    private func loop() async {
        while !Task.isCancelled {
            if again {
                // Any other trigger cuts the wait (`polling`, audioOnly false). If iOS suspends the app first, the
                // background task expires, `current` is cancelled and `again` stays set: the next wake's trigger runs it.
                let due = lastRunStart.addingTimeInterval(Self.audioGap)
                if audioOnly, UIApplication.shared.applicationState == .background, due > .now {
                    let wait = Task { _ = try? await Task.sleep(for: .seconds(due.timeIntervalSinceNow)) }
                    polling = wait
                    await wait.value
                    polling = nil
                    continue
                }
                again = false
                audioOnly = false
                await runOnce()
                continue
            }
            guard isOnScreen, setUp() != nil, isPaired else { return }
            endAwake()
            let poll = Task {
                do {
                    try await pull(wait: 25)
                } catch {
                    noteFailure(error)
                    try? await Task.sleep(for: .seconds(15))
                }
            }
            polling = poll
            await poll.value
            polling = nil
        }
    }

    /// The server's silent push: words or a summary landed, or blocks are wanted. In the background it returns once
    /// the run it started (or joined) ends, so iOS keeps the app running for it.
    func pushed() async {
        appEvent("sync.pushed")
        await runAwake()
    }

    /// Starts a run (or joins the one going on); in the background, returns once it ends, so iOS keeps the app running.
    private func runAwake() async {
        run()
        // On screen the same task keeps polling indefinitely.
        if !isOnScreen { await current?.value }
    }

    /// Shortcuts' "Sync Life", which may have just launched the app: the same run as a Bluetooth sync, waited for as
    /// a silent push's is. Says what happened, in a sentence.
    func syncForShortcut() async -> String {
        appEvent("intent.sync")
        let hasPendant = capture.hasKnownPendant
        let linked = hasPendant ? await capture.waitForLink() : false
        if linked { await capture.syncNow() }
        await runAwake()
        if pull.hasFailed { return "The server did not answer. The audio is safe on the phone." }
        if linked || !hasPendant { return "Synced." }
        return "\(capture.phoneSideReason ?? "Pendant out of reach.") Uploaded and pulled the rest."
    }

    func becameActive() {
        Self.inBackground.withLock { $0 = false }
        backgroundRunRequested = false
        DeviceToken.app.retireCredential()
        refreshPairing()
        generation += 1
        if feed.switches == nil {
            Task { await readState(changed: false) }
        }
        run()
    }

    func wentToBackground() {
        Self.inBackground.withLock { $0 = true }
        polling?.cancel()
        Task { await Self.scheduleBackgroundRun() }
    }

    /// The same run as any other, or the one going on, then the backup round it starts.
    func handle(_ task: BGTask, onComplete: ((String, TimeInterval) -> Void)? = nil) {
        let startedAt = Date.now
        backgroundRunRequested = false
        if !feed.pushTokenRegistered { requestPushTokenRefresh() }
        if current == nil { run() }
        let running = current
        task.expirationHandler = { @Sendable [weak self] in
            running?.cancel()
            Task { @MainActor in self?.backingUp?.cancel() }
        }
        Task {
            await running?.value
            await backingUp?.value
            let cancelled = running?.isCancelled != false
            let outcome = cancelled ? "retry" : (pull.hasFailed ? "failed" : "ok")
            onComplete?(outcome, Date.now.timeIntervalSince(startedAt))
            task.setTaskCompleted(success: !cancelled)
            await Self.scheduleBackgroundRun()
        }
    }

    static func scheduleBackgroundRun() async {
        guard !backgroundTaskID.isEmpty else { return }
        try? BGTaskScheduler.shared.submit(BGProcessingTaskRequest(identifier: backgroundTaskID))
    }

    private func requestBackgroundRun() {
        guard !backgroundRunRequested else { return }
        backgroundRunRequested = true
        Task { await Self.scheduleBackgroundRun() }
    }

    private func stayAwake() {
        guard awake == .invalid else { return }
        awake = UIApplication.shared.beginBackgroundTask(withName: "sync") { [weak self] in
            MainActor.assumeIsolated {
                self?.preempted = false
                self?.current?.cancel()
                self?.backingUp?.cancel()
                self?.endAwake()
            }
        }
    }

    private func endAwake() {
        guard awake != .invalid else { return }
        UIApplication.shared.endBackgroundTask(awake)
        awake = .invalid
    }

    // MARK: Intents

    /// The owner's edit: kept in the outbox at once (under `id`), shown as waiting, sent by the run it starts. Returns
    /// why it couldn't be kept, `nil` when it was.
    @discardableResult
    func perform(_ intent: OwnerIntent, id: UUID = UUID()) async -> String? {
        guard let library else { return LibraryStore.notOpen }
        do {
            try await library.enqueue(intent, id: id)
        } catch {
            return report(error)
        }
        await readState()
        run()
        return nil
    }

    /// The owner read a refused edit, or took back one still waiting: it goes. Returns whether it was still there.
    @discardableResult
    func dismiss(_ id: UUID) async -> Bool {
        let gone = (try? await library?.dismiss(id)) ?? false
        await readState()
        return gone
    }

    /// Save the voice address and link only after a successful probe with the shared Life session.
    func pair(_ pairing: Pairing, onStep: (PairStep) -> Void = { _ in }) async throws {
        let beforeServerID = DeviceToken.app.lastServerID
        onStep(.accepting)
        try await pairing.pair(life: LifeStore.sharedSession) { DeviceToken.app.pair($0) }
        let afterServerID = DeviceToken.app.pinned?.serverID
        await stopPairingWork()
        if beforeServerID != afterServerID {
            capture.notifier.pairedAnotherMac()
            do { try capture.wakePresses.clear() } catch { _ = report(error) }
            try? await library?.resetServerState()
            if let uploader = driver?.uploader {
                try? await uploader.resetServerState()
            } else {
                let uploadDir = URL.applicationSupportDirectory.appending(
                    path: "lifelog/upload", directoryHint: .isDirectory)
                do { try await Uploader.resetServerState(in: uploadDir) } catch { _ = report(error) }
            }
        }
        resetPairingRead()
        run()
        capture.reportHealthNow()
    }

    /// Disconnects without resetting recordings, upload cursors or the Pendant's pairing.
    func forgetPairing() async {
        await stopPairingWork()
        DeviceToken.app.clear()
        resetPairingRead()
    }

    private func stopPairingWork() async {
        changingPairing = true
        fence.advance()
        polling?.cancel()
        preempted = false
        current?.cancel()
        backingUp?.cancel()
        await current?.value
        await backingUp?.value
    }

    private func resetPairingRead() {
        changingPairing = false
        voiceChecks.reset()
        lastWakeHeardAt = nil
        driver = nil
        driverDeviceID = nil
        driverHasActivePendant = false
        driverServerID = nil
        driverHasCapture = false
        refreshPairing()
        (feed, waiting, pending, uploads, backup) = (
            ServerClient.FeedState(), [:], PendingEdits([]), nil, nil
        )
        (pull, tokenRefused) = (PullHealth(), false)
        onHeyLifePairingReset?()
        generation += 1
    }

    /// "Check now": one feed pull, with the long poll going on cut short. A failure shows as the state it makes.
    func checkNow() async {
        // ponytail: the loop starts a new long poll from the same cursor while this pulls (benign: upserts by key, the
        // rewind is idempotent); checkNow reusing the loop is the upgrade.
        polling?.cancel()
        do {
            try await pull(wait: 0)
        } catch {
            noteFailure(error, isAsked: true)
        }
    }

    nonisolated static let notPaired =
        "Not paired with a server yet. Scan the pairing code on your computer with the Camera."

    // MARK: Running

    private func runOnce() async {
        lastRunStart = .now
        guard let driver = setUp() else { await readState(); return }
        // A run that failed may have changed something before it stopped.
        var changed = true
        do {
            changed = try await driver.run(capture.status)
            reached()
            backUp()
        } catch {
            noteFailure(error)
        }
        await readState(changed: changed)
    }

    /// The raw backup, one round at a time in its own lane after a run that reached the server, on Wi-Fi or power: an
    /// item can take minutes, and the runs go on meanwhile. It keeps the app awake as a run does.
    private func backUp() {
        guard backingUp == nil, mayBackUp, let uploader = driver?.uploader else { return }
        stayAwake()
        var cleanup: (LibraryStore, ServerClient)?
        if !importedAudioChecked, let library, let client {
            (cleanup, importedAudioChecked) = ((library, client), true)
        }
        backingUp = Task {
            do {
                for item in try await uploader.backUp() { appEvent("backup.skipped", ["item": item]) }
            } catch {
                noteFailure(error, isPull: false)
            }
            if let cleanup { await Self.dropImportedAudio(cleanup.0, cleanup.1) }
            backup = (try? await uploader.backupStatus()) ?? backup
            backingUp = nil
            if current == nil { endAwake() }
        }
    }

    /// His "Back up now": a run, then the backup round it starts. Nil when nothing waits any more, else why.
    func backUpNow() async -> String? {
        guard isPaired else { return Self.notPaired }
        guard mayBackUp else { return "Connect to Wi-Fi or a charger, then try again." }
        run()
        await current?.value
        await backingUp?.value
        if pull.hasFailed { return "Your computer didn’t answer. The recordings are safe on this phone." }
        let packs = backup?.packs ?? 0
        return packs == 0 ? nil : "Some recordings still wait on this phone. Life keeps trying."
    }

    private static let importedAudioCheckedBuild = "importedAudioCheckedBuild"

    /// Drops the old app's recordings the server holds, after the backup round, once per build: a build asks again
    /// only when the server didn't answer for one (the owner's approval, 19 Dec 2026; docs/voice/formats.md, "Old app").
    private static func dropImportedAudio(_ library: LibraryStore, _ client: ServerClient) async {
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"
        guard UserDefaults.standard.string(forKey: importedAudioCheckedBuild) != build else { return }
        let done: LibraryStore.ImportedAudioCleanup
        do {
            done = try await library.dropImportedAudioTheServerHolds { try await client.importedRecordingAudio($0) }
        } catch {
            appEvent("importedAudio.cleanup", ["error": "\(error)"])
            return
        }
        if done.unanswered == 0 { UserDefaults.standard.set(build, forKey: importedAudioCheckedBuild) }
        guard done != LibraryStore.ImportedAudioCleanup() else { return }
        appEvent(
            "importedAudio.cleanup",
            ["deleted": "\(done.deleted)", "notHeld": "\(done.notHeld)", "unanswered": "\(done.unanswered)"])
    }

    /// The feed from the cursor. Screens read again only if it brought something.
    private func pull(wait: Int) async throws {
        guard let driver = setUp() else { return }
        let changed = try await driver.pull(wait: wait)
        reached()
        if changed {
            await readState()
        } else {
            feed = (try? await library?.feed()) ?? feed
            onHeyLifeSwitch?(
                feed.switches?.heyLife ?? false, feed.switches?.heyLifeThreshold, feed.switches?.heyLifeModelSha, client
            )
        }
    }

    /// A run or pull reached the server.
    private func reached() {
        // Only on a change: every pull lands here, and the thread redraws on each write.
        if pull != PullHealth() { pull = PullHealth() }
        if tokenRefused { tokenRefused = false }
    }

    private func noteFailure(_ error: any Error, isPull: Bool = true, isAsked: Bool = false) {
        if error.isOfflineOrCancelled {
            if isPull { pull.failed(error, isAsked: isAsked) }
            return
        }
        // Not paired: recording and saving go on, and the status says so.
        if error as? ServerClient.ClientError == .notPaired { return }
        if case ServerClient.ClientError.server(401, _, _) = error {
            tokenRefused = true
        } else if MCPError.of(error) == .unknownPhone {
            tokenRefused = true
        }
        if isPull { pull.failed(error, isAsked: isAsked) }
        _ = report(error)
    }

    /// What screens read beside the cache: the outbox, the feed's single values, the uploads. Then screens read again,
    /// unless a run says it `changed` nothing they show or the app is in the background (`becameActive` catches up).
    private func readState(changed: Bool = true) async {
        guard let library else { return }
        pending = (try? await library.pendingEdits()) ?? pending
        feed = (try? await library.feed()) ?? feed
        onHeyLifeSwitch?(
            feed.switches?.heyLife ?? false, feed.switches?.heyLifeThreshold, feed.switches?.heyLifeModelSha, client)
        waiting = (try? await library.waiting()) ?? waiting
        if let uploader = driver?.uploader {
            uploads = (try? await uploader.status()) ?? uploads
            uploadsFailingSince = uploads?.failingSince(was: uploadsFailingSince, now: .now)
            if let since = uploadsFailingSince { onUploadsFailing?(uploads?.sentThrough, since) }
            if let through = uploads?.sentThrough { onSentThrough?(through) }
            backup = (try? await uploader.backupStatus()) ?? backup
            if let uploads {
                var failedJobs = 0
                do { failedJobs = try await capture.sourceStore?.failedJobCount() ?? 0 } catch { _ = report(error) }
                HealthReporter.uploads.withLock {
                    $0 = Heartbeat.Uploads(
                        unsentSeconds: uploads.unsent / .seconds(1), failing: uploads.lastError != nil,
                        lastErrorStatus: uploads.lastErrorStatus, heardThrough: uploads.heardThrough,
                        storedThrough: uploads.storedThrough, failedJobs: failedJobs,
                        heavyWorkAllowed: DerivedAudioWorker.allowsSpeech())
                }
            }
        }
        if changed, UIApplication.shared.applicationState != .background { generation += 1 }
    }

    /// The raw backup sends up to 64 MB at a time: only on Wi-Fi or a wire, or while charging.
    private var mayBackUp: Bool {
        UIDevice.current.isBatteryMonitoringEnabled = true
        return [.wifi, .wired].contains(path.network) || [.charging, .full].contains(UIDevice.current.batteryState)
    }

    /// The server's message for a failure, in words the owner reads.
    static func sentence(_ error: any Error) -> String {
        switch error {
        case ServerClient.ClientError.server(_, _, let message): message
        case ServerClient.ClientError.notPaired: notPaired
        case let error as URLError where error.isTransient: "No connection to the server. Try again once online."
        // The Mac refused this phone over the Mac link or refresh (`MacLinkDialer` / `LifeSession`).
        case MCPError.unknownPhone: MCPError.unknownPhone.reason
        case let error as URLError where error.code == .userAuthenticationRequired: MCPError.unknownPhone.reason
        default: report(error)
        }
    }

    // MARK: Pieces

    /// The driver over the stores capture and the library opened at launch. When Bluetooth was skipped (no source store
    /// yet) or in the simulator with a simulated Pendant it runs without a capture half: edits, push token, and the
    /// feed still sync, and it rebuilds with capture once a source store opens.
    private func setUp() -> Driver? {
        guard !changingPairing else { return nil }
        // Pairing another kind of pendant (an Omi), another Voice server, forgetting a pendant, or opening the source
        // store rebuilds the driver.
        let deviceID = CaptureStore.deviceID
        let hasActivePendant = CaptureStore.pairedPeripheral != nil
        let pinned = DeviceToken.app.pinned
        let serverID = pinned?.serverID
        let source = capture.sourceStore
        let wantsCapture: Bool
        #if DEBUG
            wantsCapture = FakeScenario.selected == nil && source != nil
        #else
            wantsCapture = source != nil
        #endif
        if let driver, driverDeviceID == deviceID, driverHasActivePendant == hasActivePendant,
            driverServerID == serverID, driverHasCapture == wantsCapture
        {
            return driver
        }
        guard let library else { return nil }
        let client =
            fence.client(
                pinned, session: Self.makeSession(),
                heard: { [weak self] error, at in
                    Task { @MainActor in
                        guard let self else { return }
                        self.capture.notifier.heard(error, hasPath: self.path.network != .none, at: at)
                    }
                }) ?? .unpaired
        let refreshPushToken: @Sendable () -> Void = { [weak self] in
            Task { @MainActor in self?.requestPushTokenRefresh() }
        }
        guard wantsCapture, let source else {
            driver = Driver(
                library: library, client: client, capture: nil, event: appEvent,
                onPushTokenNeeded: refreshPushToken)
            driverDeviceID = deviceID
            driverHasActivePendant = hasActivePendant
            driverServerID = serverID
            driverHasCapture = false
            return driver
        }
        do {
            let support = URL.applicationSupportDirectory.appending(path: "lifelog", directoryHint: .isDirectory)
            let derived = try DerivedAudioDirectory.standard()
            derived.migrateDeviceID(from: CaptureStore.pairedKind.deviceID, to: deviceID)
            let scanner = try TimelineScanner(
                source: source, derived: derived, library: library,
                database: support.appending(path: "timeline.sqlite"), deviceID: deviceID)
            let uploader = try Uploader(
                source: source, scanner: scanner, client: client,
                directory: support.appending(path: "upload", directoryHint: .isDirectory),
                isActive: hasActivePendant, backupDeviceID: CaptureStore.lastDeviceID,
                inBackground: { Self.inBackground.withLock { $0 } }, event: appEvent)
            let worker = DerivedAudioWorker(
                store: source, output: derived,
                // Low Power Mode doesn't stop decoding the owner's audio; only real thermal pressure does.
                canRunHeavyWork: DerivedAudioWorker.allowsSpeech,
                event: appEvent)
            self.worker = worker
            driver = Driver(
                library: library, client: client, capture: .init(worker: worker, uploader: uploader), event: appEvent,
                onPushTokenNeeded: refreshPushToken)
            driverDeviceID = deviceID
            driverHasActivePendant = hasActivePendant
            driverServerID = serverID
            driverHasCapture = true
            return driver
        } catch {
            _ = report(error)
            return nil
        }
    }

    /// Uploads a newly registered APNs device token right away (even during a short background wake).
    internal func uploadPushToken(onResult: ((Bool) -> Void)? = nil) {
        guard let client else { return }
        let taskID = Awake()
        taskID.id = UIApplication.shared.beginBackgroundTask(withName: "push-token") { taskID.end() }
        Task {
            defer { taskID.end() }
            if let fields = await PushToken.send(with: client) {
                appEvent("push.device_token", fields)
                onResult?(fields["outcome"] == "sent")
            }
        }
    }

    private func requestPushTokenRefresh() {
        guard Date.now.timeIntervalSince(Self.lastPushTokenRequest) >= 60 else { return }
        Self.lastPushTokenRequest = .now
        PhoneServices.registerForPush(.shared)
    }
}

extension SyncStore {
    /// Throttles background push-token re-registration requests to at most once a minute.
    private static var lastPushTokenRequest: Date = .distantPast
    /// Read by the uploader off the main actor, to rest between renders in the background.
    nonisolated private static let inBackground = Mutex(false)
    /// The session `client` sends on: the one for this launch, as each driver makes its own (`makeSession`).
    nonisolated private static let session = makeSession()

    private func refreshPairing() {
        let nextServer = DeviceToken.app.paired
        if server != nextServer { server = nextServer }
        let nextServerID = nextServer == nil ? nil : DeviceToken.app.pinned?.serverID
        if pairedServerID != nextServerID { pairedServerID = nextServerID }
    }

    /// A client's session. In DEBUG, `-offline` or `-serverFlaky` fail every request (`OfflineProtocol`).
    nonisolated private static func makeSession() -> URLSession {
        #if DEBUG
            if OfflineProtocol.isRequested || OfflineProtocol.isFlaky {
                let configuration = URLSessionConfiguration.ephemeral
                configuration.protocolClasses = [OfflineProtocol.self]
                return URLSession(configuration: configuration)
            }
        #endif
        return MacLinkURLProtocol.makeURLSession()
    }
}

#if DEBUG
    /// `-offline`: every server request fails as it does with no network, so the simulator shows what the owner sees
    /// offline without cutting the Mac's network. Screens must still show the library (docs/architecture.md).
    nonisolated final class OfflineProtocol: URLProtocol {
        /// `-serverFlaky`: the server times out, and every other request is called off, as a trigger cuts a long poll.
        static let isFlaky = ProcessInfo.processInfo.arguments.contains("-serverFlaky")
        static let isRequested = ProcessInfo.processInfo.arguments.contains("-offline")
        private static let count = Atomic(0)

        override class func canInit(with request: URLRequest) -> Bool { true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func startLoading() {
            let isCalledOff = Self.isFlaky && Self.count.add(1, ordering: .relaxed).newValue % 2 == 0
            let code: URLError.Code = isCalledOff ? .cancelled : Self.isFlaky ? .timedOut : .notConnectedToInternet
            client?.urlProtocol(self, didFailWithError: URLError(code))
        }
        override func stopLoading() {}
    }
#endif

#if DEBUG
    import SwiftUI

    extension View {
        /// Previews: the driver over `library`, nothing live.
        func previewSync(capture: CaptureStore = .preview(), library: LibraryStore? = nil) -> some View {
            environment(SyncStore.preview(capture: capture, library: library))
                .environment(AppleHealthReader())
        }
    }
#endif
