import AudioPipeline
import Foundation
import Glance
import Health
import Library
import LifeNavigation
import LifeWire
import MacLink
import PendantProtocol
import ServerAPI
import Synchronization
import Timeline
import UIKit
import Upload

extension SyncStore {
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
    func pull(wait: Int) async throws {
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

    func noteFailure(_ error: any Error, isPull: Bool = true, isAsked: Bool = false) {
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
    func readState(changed: Bool = true) async {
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
    func setUp() -> Driver? {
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

    func requestPushTokenRefresh() {
        guard Date.now.timeIntervalSince(Self.lastPushTokenRequest) >= 60 else { return }
        Self.lastPushTokenRequest = .now
        PhoneServices.registerForPush(.shared)
    }
}

extension SyncStore {
    /// Throttles background push-token re-registration requests to at most once a minute.
    private static var lastPushTokenRequest: Date = .distantPast
    /// Read by the uploader off the main actor, to rest between renders in the background.
    nonisolated static let inBackground = Mutex(false)
    /// The session `client` sends on: the one for this launch, as each driver makes its own (`makeSession`).
    nonisolated static let session = makeSession()

    func refreshPairing() {
        let nextServer = DeviceToken.app.paired
        if server != nextServer { server = nextServer }
        let nextServerID = nextServer == nil ? nil : DeviceToken.app.pinned?.serverID
        if pairedServerID != nextServerID { pairedServerID = nextServerID }
    }

    /// A client's session. In DEBUG, `-offline` or `-serverFlaky` fail every request (`OfflineProtocol`).
    nonisolated static func makeSession() -> URLSession {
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
