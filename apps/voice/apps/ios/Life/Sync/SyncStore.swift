import AudioPipeline
import BackgroundTasks
import FieldDictation
import Foundation
import Library
import MacLink
import Network
import Observation
import ServerAPI
import SourceStore
import Synchronization
import Timeline
import UIKit
import Upload

/// The phone's one run owner (docs/sync.md): it starts the Kit driver's run (`Driver`, whose steps are listed there)
/// after each Bluetooth sync that saved audio, on the server's silent push, on an edit, in a `BGProcessingTask`, when
/// the app comes forward. One task does it, one run at a time: a trigger
/// during a run makes one more. While the app is in front and nothing else is asked, that same task follows the feed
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
        (Bundle.main.object(forInfoDictionaryKey: "BGTaskSchedulerPermittedIdentifiers") as? [String])?.first ?? ""

    /// The phone's network path, shared with Life's store.
    let path: NetworkPath
    /// Bumped whenever the cache, the uploads or the outbox changed while the app is in front, and when it comes
    /// forward: screens read again. Never in the background, where nothing shows them and the reloads cost about a
    /// third of the app's CPU (Oct 20).
    private(set) var generation = 0
    /// Blocks or maps the server doesn't have yet; `nil` before the cutover.
    private(set) var uploads: UploadStatus?
    /// Raw packs and old jobs' audio the bucket doesn't have yet (`Uploader.backUp`).
    private(set) var backup: Uploader.BackupStatus?
    /// The owner's edits not accepted yet, and the refused ones.
    private(set) var pending = PendingEdits([])
    /// The last complete pull: the Mac, the switches, and when it ended (`pulledAt`).
    private(set) var feed = ServerClient.FeedState()
    /// Live conversations waiting, by the feed's reason.
    private(set) var waiting: [WaitingReason: Int] = [:]
    /// What the pulls say about the server's answer (`PullHealth`): shown only once established.
    private(set) var pull = PullHealth()
    /// The server answered 401: it no longer knows this phone's token. Any pull that works clears it.
    private(set) var tokenRefused = false
    /// The server this phone is paired with (`DeviceToken.app.paired`); nil until it is.
    private(set) var server: URL?
    var isPaired: Bool { server != nil }

    @ObservationIgnored private let capture: CaptureStore
    @ObservationIgnored let library: LibraryStore?
    @ObservationIgnored private var driver: Driver?
    /// The capture slot `driver` reads (`CaptureStore.deviceID`).
    @ObservationIgnored private var driverDeviceID: String?
    /// The paired server identity `driver` is pinned to (`PinnedPairing.serverID`).
    @ObservationIgnored private var driverServerID: String?
    /// Whether `driver` was built with a capture half (`capture.sourceStore != nil`).
    @ObservationIgnored private var driverHasCapture = false
    /// Fences every client handed out (`client`, each `Driver`'s) to the pairing it was built under.
    @ObservationIgnored private nonisolated let fence = PairingFence()
    /// Instant dictation's one stream: one microphone at a time.
    @ObservationIgnored let liveWords = LiveWords()
    /// The driver's derived-audio worker, for playback.
    @ObservationIgnored private var worker: DerivedAudioWorker?
    /// The one task that runs and pulls (`loop`).
    @ObservationIgnored private var current: Task<Void, Never>?
    /// A run was asked for since the last one started.
    @ObservationIgnored private var again = false
    /// Only new audio asked for the run waiting, which in the background may wait for `audioGap`.
    @ObservationIgnored private var audioOnly = false
    @ObservationIgnored private var lastRunStart = Date.distantPast
    /// The long poll (or its wait after a failure) going on, which a trigger cancels.
    @ObservationIgnored private var polling: Task<Void, Never>?
    /// The raw backup's round going on, beside the runs (`backUp`).
    @ObservationIgnored private var backingUp: Task<Void, Never>?
    /// Keeps the app running while a run finishes after it went to the background (about 30 s).
    @ObservationIgnored private var awake = UIBackgroundTaskIdentifier.invalid
    @ObservationIgnored private var backgroundRunRequested = false
    /// Read by the uploader off the main actor, to rest between renders in the background.
    private nonisolated static let inBackground = Mutex(false)

    init(
        capture: CaptureStore, library: LibraryStore?, path: NetworkPath = NetworkPath(),
        server: URL? = DeviceToken.app.paired
    ) {
        self.capture = capture
        self.path = path
        self.library = library
        self.server = server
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

    /// The Mac's words for a dictation's audio (`Dictation.words`).
    nonisolated func dictationWords(_ audio: Data) async throws -> String {
        guard let client else { throw ServerClient.ClientError.notPaired }
        return try await client.dictationWords(audio)
    }

    /// Since when the owner has been dictating to the Mac, as the feed last said.
    var macDictatingSince: Date? { feed.mac?.dictatingSince }

    // MARK: Triggers

    /// In the background, a run that only new audio asked for starts at least this long after the previous one started:
    /// cheap runs back to back cost CPU for no gain.
    private static let audioGap: TimeInterval = 15

    /// New audio was saved, the server pushed, the owner edited or came back: run now, or once more after the run going
    /// on. A long poll going on stops for it. `audio`: a Bluetooth sync saved pages; in the background that waits out
    /// `audioGap`, remembered, unless another trigger comes first.
    func run(audio: Bool = false) {
        if UIApplication.shared.applicationState == .background { requestBackgroundRun() }
        audioOnly = audio && (!again || audioOnly)
        again = true
        polling?.cancel()
        guard current == nil else { return }
        stayAwake()
        current = Task {
            await loop()
            current = nil
            if backingUp == nil { endAwake() }
        }
    }

    /// Runs while asked; then, while the app is in front, follows the feed with one long poll after another, so a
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
            guard UIApplication.shared.applicationState == .active, setUp() != nil, isPaired else { return }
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
        if UIApplication.shared.applicationState != .active { await current?.value }
    }

    /// Shortcuts' "Sync Life", which may have just launched the app: the same run as a Bluetooth sync, waited for as
    /// a silent push's is. Says what happened, in a sentence.
    func syncForShortcut() async -> String {
        appEvent("intent.sync")
        let linked = await capture.waitForLink()
        if linked { await capture.syncNow() }
        await runAwake()
        if pull.hasFailed { return "The server did not answer. The audio is safe on the phone." }
        return linked ? "Synced." : "Pendant out of reach. Uploaded and pulled the rest."
    }

    func becameActive() {
        Self.inBackground.withLock { $0 = false }
        backgroundRunRequested = false
        #if DEBUG
            DeviceToken.app.importFromEnvironment()
        #endif
        server = DeviceToken.app.paired
        generation += 1
        if feed.switches == nil {
            Task { await readState(changed: false) }
        } else {
            syncLiveWords()
        }
        run()
    }

    func wentToBackground() {
        Self.inBackground.withLock { $0 = true }
        polling?.cancel()
        Task { await Self.scheduleBackgroundRun() }
    }

    /// The same run as any other, or the one going on, then the backup round it starts.
    func handle(_ task: BGTask) {
        backgroundRunRequested = false
        if current == nil { run() }
        let running = current
        task.expirationHandler = { @Sendable [weak self] in
            running?.cancel()
            Task { @MainActor in self?.backingUp?.cancel() }
        }
        Task {
            await running?.value
            await backingUp?.value
            task.setTaskCompleted(success: running?.isCancelled == false)
            await Self.scheduleBackgroundRun()
        }
    }

    static func scheduleBackgroundRun() async {
        try? await BGTaskScheduler.shared.submitTaskRequest(BGProcessingTaskRequest(identifier: backgroundTaskID))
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

    /// Pairs the phone with a server (a link from its Mac, confirmed): the server must accept the token before the
    /// Keychain keeps it, so a failed pairing leaves the old one working. Throws why it did not.
    func pair(_ pairing: Pairing, onStep: (PairStep) -> Void = { _ in }) async throws {
        let beforeServerID = DeviceToken.app.pinned?.serverID
        onStep(.accepting)
        try await pairing.pair { DeviceToken.app.pair($0) }
        let afterServerID = DeviceToken.app.pinned?.serverID
        // Fence out any in-flight pull, run, or backup started under the old pairing before touching state.
        fence.advance()
        liveWords.dropToken()
        polling?.cancel()
        current?.cancel()
        backingUp?.cancel()
        await current?.value
        await backingUp?.value
        if beforeServerID != afterServerID {
            capture.notifier.pairedAnotherMac()
            try? await library?.resetServerState()
            if let uploader = driver?.uploader {
                try? await uploader.resetServerState()
            } else {
                let uploadDir = URL.applicationSupportDirectory.appending(
                    path: "lifelog/upload", directoryHint: .isDirectory)
                try? Uploader.resetServerState(in: uploadDir)
            }
        }
        driver = nil
        driverDeviceID = nil
        driverServerID = nil
        driverHasCapture = false
        server = DeviceToken.app.paired
        (feed, waiting, pending, uploads, backup) = (
            ServerClient.FeedState(), [:], PendingEdits([]), nil, nil
        )
        (pull, tokenRefused) = (PullHealth(), false)
        generation += 1
        run()
    }

    /// Disconnects without resetting recordings, upload cursors or the Pendant's pairing.
    func forgetPairing() async {
        fence.advance()
        DeviceToken.app.clear()
        liveWords.dropToken()
        polling?.cancel()
        current?.cancel()
        backingUp?.cancel()
        await current?.value
        await backingUp?.value
        driver = nil
        driverDeviceID = nil
        driverServerID = nil
        driverHasCapture = false
        server = nil
        (feed, waiting, pending, uploads, backup) = (ServerClient.FeedState(), [:], PendingEdits([]), nil, nil)
        (pull, tokenRefused) = (PullHealth(), false)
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
        guard let driver = setUp() else { return await readState() }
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
        guard backingUp == nil, mayBackUp, let uploader = driver?.uploader, let library else { return }
        stayAwake()
        backingUp = Task {
            do {
                for item in try await uploader.backUp(library: library) { appEvent("backup.skipped", ["item": item]) }
            } catch {
                noteFailure(error, isPull: false)
            }
            backup = (try? await uploader.backupStatus()) ?? backup
            backingUp = nil
            if current == nil { endAwake() }
        }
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
            syncLiveWords()
        }
    }

    /// A run or pull reached the server.
    private func reached() {
        (pull, tokenRefused) = (PullHealth(), false)
    }

    private func noteFailure(_ error: any Error, isPull: Bool = true, isAsked: Bool = false) {
        if error.isOfflineOrCancelled {
            if isPull { pull.failed(error, isAsked: isAsked) }
            return
        }
        // Not paired: recording and saving go on, and the status says so.
        if error as? ServerClient.ClientError == .notPaired { return }
        if case ServerClient.ClientError.server(401, _, _) = error { tokenRefused = true }
        if isPull { pull.failed(error, isAsked: isAsked) }
        _ = report(error)
    }

    /// What screens read beside the cache: the outbox, the feed's single values, the uploads. Then screens read again,
    /// unless a run says it `changed` nothing they show or the app is in the background (`becameActive` catches up).
    private func readState(changed: Bool = true) async {
        guard let library else { return }
        pending = (try? await library.pendingEdits()) ?? pending
        feed = (try? await library.feed()) ?? feed
        waiting = (try? await library.waiting()) ?? waiting
        if let uploader = driver?.uploader {
            uploads = (try? await uploader.status()) ?? uploads
            backup = (try? await uploader.backupStatus()) ?? backup
        }
        if changed, UIApplication.shared.applicationState != .background { generation += 1 }
        syncLiveWords()
    }

    /// Keeps one pre-minted ElevenLabs token ready in RAM while active with instant dictation on, or drops it when off.
    func syncLiveWords() {
        guard isPaired, feed.switches?.dictationHeard == .instant, feed.switches?.transcription == true else {
            liveWords.dropToken()
            return
        }
        guard !tokenRefused, !pull.hasFailed, UIApplication.shared.applicationState != .background, let client
        else { return }
        liveWords.warm { try await client.liveWordsToken() }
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
        // The Mac refused this phone over the Mac link (`MacLinkDialer`): pair again.
        case let error as URLError where error.code == .userAuthenticationRequired: notPaired
        default: report(error)
        }
    }

    // MARK: Pieces

    /// The driver over the stores capture and the library opened at launch. When Bluetooth was skipped (no source store
    /// yet) or in the simulator with a simulated Pendant it runs without a capture half: edits, push token, and the
    /// feed still sync, and it rebuilds with capture once a source store opens.
    private func setUp() -> Driver? {
        // Pairing another kind of pendant (an Omi), another Voice server, or opening the source store rebuilds the driver.
        let deviceID = CaptureStore.deviceID
        let pinned = DeviceToken.app.pinned
        let serverID = pinned?.serverID
        let source = capture.sourceStore
        let wantsCapture: Bool
        #if DEBUG
            wantsCapture = FakeScenario.selected == nil && source != nil
        #else
            wantsCapture = source != nil
        #endif
        if let driver, driverDeviceID == deviceID, driverServerID == serverID, driverHasCapture == wantsCapture {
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
        guard wantsCapture, let source else {
            driver = Driver(library: library, client: client, capture: nil, event: appEvent)
            driverDeviceID = deviceID
            driverServerID = serverID
            driverHasCapture = false
            return driver
        }
        do {
            let support = URL.applicationSupportDirectory.appending(path: "lifelog", directoryHint: .isDirectory)
            let derived = try DerivedAudioDirectory.standard()
            let scanner = try TimelineScanner(
                source: source, derived: derived, library: library,
                database: support.appending(path: "timeline.sqlite"), deviceID: deviceID)
            let uploader = try Uploader(
                source: source, scanner: scanner, client: client,
                directory: support.appending(path: "upload", directoryHint: .isDirectory),
                inBackground: { Self.inBackground.withLock { $0 } }, event: appEvent)
            let worker = DerivedAudioWorker(
                store: source, output: derived,
                // Low Power Mode doesn't stop decoding the owner's audio; only real thermal pressure does.
                canRunHeavyWork: { ![.serious, .critical].contains(ProcessInfo.processInfo.thermalState) })
            self.worker = worker
            driver = Driver(
                library: library, client: client, capture: .init(worker: worker, uploader: uploader), event: appEvent)
            driverDeviceID = deviceID
            driverServerID = serverID
            driverHasCapture = true
            return driver
        } catch {
            _ = report(error)
            return nil
        }
    }
}

extension SyncStore {
    /// The session `client` sends on: the one for this launch, as each driver makes its own (`makeSession`).
    private nonisolated static let session = makeSession()

    /// A client's session. In DEBUG, `-offline` or `-serverFlaky` fail every request (`OfflineProtocol`).
    private nonisolated static func makeSession() -> URLSession {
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
