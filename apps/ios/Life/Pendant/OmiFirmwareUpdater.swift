import CaptureTypes
import Foundation
import LifeTransport
import Observation
import PendantProtocol
import iOSMcuManagerLibrary

/// Updates an Omi to the firmware the app carries (`OmiFirmware/`), over its own Bluetooth link (MCUmgr), as Omi's app
/// does: no download, nothing leaves the phone. The drain is held from the start of the upload until the uploader ends
/// (`DrainCoordinator.holdForFirmwareUpdate`); the update counts only when the Omi's version reads as the image's on the
/// first link after it restarted (`OmiUpdateRun`). First setup asks before the first sync (`checkAtSetup`).
@Observable
final class OmiFirmwareUpdater {
    /// What the setup step or the Pendant screen offers now.
    enum Offer: Equatable {
        /// This Omi may take the image.
        case update
        /// A CV1 below 3.0.6, or one that kept LittleFS firmware through two tries: Life can't use it
        /// (`OmiFirmwareUpdate.oldestUpdatable`).
        case unsupported
    }

    /// The image the app carries, `nil` if its file is missing or unreadable (never offered then).
    static let bundled: (url: URL, image: MCUbootImage)? = {
        guard let url = Bundle.main.url(forResource: "omi-cv1-3.0.26", withExtension: "bin") else { return nil }
        do {
            guard let image = MCUbootImage(try Data(contentsOf: url)) else { return nil }
            return (url, image)
        } catch {
            return nil
        }
    }()

    private(set) var state = OmiUpdateState.idle
    /// The version it ran when this update started, as numbers ("3.0.19").
    private(set) var from: String?
    /// First setup holds the drain until it knows whether this Omi should update first (`checkAtSetup`).
    private(set) var isCheckingAtSetup = false
    /// He chose the update at first setup, or it runs: pairing waits for it (`holdsPairing`).
    private(set) var isSetupStep = false
    /// Restarts on the old firmware since launch: Try again is his after the first; after the second, an Omi that
    /// can't sync on its old firmware can't be used, and one that can stops being offered.
    private(set) var failedInstalls = 0

    @ObservationIgnored var report: ((PhoneReport) -> Void)?
    @ObservationIgnored private var run = OmiUpdateRun(imageVersion: [], total: 0)
    @ObservationIgnored private var startedAt = ContinuousClock.now
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var upload: (any OmiImageUpload)?
    @ObservationIgnored private var setupCheck: Task<Void, Never>?
    /// The capture it holds and lets go of; set once by `CaptureStore`.
    @ObservationIgnored weak var capture: CaptureStore?
    /// MCUmgr's uploader; a simulated one in Debug's fake scenarios.
    @ObservationIgnored var makeUpload: (UUID, URL) throws -> any OmiImageUpload = {
        try McuManagerOmiUpload(peripheral: $0, image: $1)
    }

    /// How long first setup waits for Device Information before it pairs as usual.
    static let setupCheckLimit: Duration = .seconds(20)

    var imageVersion: String? { Self.bundled?.image.versionWords }

    /// Whether this Omi, as the drain last saw it, may take the bundled image, or can't be used at all.
    func offer(for status: CaptureStatus) -> Offer? {
        guard let image = Self.bundled?.image else { return nil }
        let (kind, model, revision) = (status.deviceKind, status.modelNumber, status.firmwareRevision)
        if OmiFirmwareUpdate.isTooOldToUpdate(kind: kind, model: model, revision: revision) { return .unsupported }
        guard OmiFirmwareUpdate.isOffered(kind: kind, model: model, revision: revision, imageVersion: image.version)
        else { return nil }
        guard failedInstalls >= 2 else { return .update }
        return OmiFirmwareUpdate.losesEarlierRecordings(revision) ? .unsupported : nil
    }

    /// Pairing shows the update step instead of moving on.
    var holdsPairing: Bool { isCheckingAtSetup || isSetupStep || state.isRunning }

    /// First setup: hold the drain before the first link so an Omi below the image updates before anything is read
    /// from it. The hold ends at once for an Omi that needn't, and after `setupCheckLimit` at most.
    func checkAtSetup() async {
        guard Self.bundled != nil, !state.isRunning else { return }
        isCheckingAtSetup = true
        await capture?.holdForFirmwareUpdate()
        setupCheck?.cancel()
        setupCheck = Task {
            guard await Self.pause(Self.setupCheckLimit), isCheckingAtSetup else { return }
            await endSetupCheck()
        }
    }

    /// Every status from the drain: decides first setup's question and reads the version after a restart.
    func observe(_ status: CaptureStatus) {
        // The model comes with the revision; an Omi whose model can't be read is decided once the drain admitted or
        // let go of it (the firmware gate), as a CV1 when its revision is 3.x.
        if isCheckingAtSetup, status.deviceKind == .omi, status.firmwareRevision != nil,
            status.modelNumber != nil || Self.isDecidedByGate(status.connection)
        {
            setupCheck?.cancel()
            isCheckingAtSetup = false
            if offer(for: status) == .update {
                isSetupStep = true
            } else {
                Task { await capture?.releaseFirmwareUpdateHold(afterUpdate: false) }
            }
        }
        if run.hasUploaderEnded || state == .unreachable, let revision = status.firmwareRevision {
            apply(.revisionRead(revision))
        }
    }

    /// He went on without updating at first setup: pairing carries on as usual.
    func skipAtSetup() {
        isSetupStep = false
        Task { await endSetupCheck() }
    }

    /// Starts the update on the Omi `status` describes. Battery and charger are checked by the caller's control.
    func start(_ status: CaptureStatus) {
        guard !state.isRunning, let bundled = Self.bundled, offer(for: status) == .update,
            let peripheral = status.connection.peripheral ?? capture?.knownPeripheral
        else { return }
        from = OmiFirmwareUpdate.versionWords(status.firmwareRevision)
        run = OmiUpdateRun(imageVersion: bundled.image.version, total: bundled.image.size)
        state = run.state
        startedAt = .now
        send("started")
        task = Task {
            await capture?.holdForFirmwareUpdate()
            // Life's own link goes first, and the Omi gets a moment before the uploader's (Omi's `prepareDFU`).
            await capture?.releaseLinkForFirmwareUpdate()
            guard await Self.pause(.seconds(2)) else { return }
            let upload: any OmiImageUpload
            do {
                upload = try makeUpload(peripheral, bundled.url)
            } catch {
                apply(.uploaderEnded(failed: true))
                await capture?.releaseFirmwareUpdateHold(afterUpdate: false)
                return
            }
            self.upload = upload
            let ticks = Task { while await Self.pause(.seconds(1)) { tick() } }
            defer { ticks.cancel() }
            for await event in upload.start() {
                apply(event)
                if !state.isRunning { break }
            }
            // A stream that ended without its last word: the uploader stopped.
            if !run.hasUploaderEnded, state.isRunning { apply(.uploaderEnded(failed: true)) }
            if case .uploadFailed = state {
                upload.cancel()
                await capture?.releaseFirmwareUpdateHold(afterUpdate: false)
            }
            // Restarting: the hold ended with the uploader (`apply`); the next link reads its version (`observe`).
            while state.isRunning, await Self.pause(.seconds(1)) {}
            self.upload = nil
        }
    }

    /// Unreachable after its restart: look again. Nothing is sent to it but the usual sync's reads.
    func checkAgain() { Task { await capture?.reconnect() } }

    /// Back to the offer on his Try again: after an upload that failed, or a first restart on the old firmware. Both
    /// leave the old firmware running.
    func reset() {
        guard canTryAgain else { return }
        state = .idle
    }

    var canTryAgain: Bool {
        switch state {
        case .uploadFailed: true
        case .notInstalled: failedInstalls < 2
        default: false
        }
    }

    private static func isDecidedByGate(_ connection: ConnectionState) -> Bool {
        switch connection {
        case .ready, .busyElsewhere: true
        default: false
        }
    }

    /// Sleeps `duration`; `false` once cancelled.
    private static func pause(_ duration: Duration) async -> Bool {
        do {
            try await Task.sleep(for: duration)
            return true
        } catch {
            return false
        }
    }

    private func endSetupCheck() async {
        isCheckingAtSetup = false
        await capture?.releaseFirmwareUpdateHold(afterUpdate: false)
    }

    private func tick() {
        run.tick(at: .now - startedAt)
        settle()
    }

    private func apply(_ event: OmiUpdateEvent) {
        let wasEnded = run.hasUploaderEnded
        run.apply(event, at: .now - startedAt)
        settle()
        if !wasEnded, run.hasUploaderEnded { Task { await capture?.releaseFirmwareUpdateHold(afterUpdate: true) } }
    }

    private func settle() {
        guard run.state != state else { return }
        let wasRunning = state.isRunning
        state = run.state
        switch state {
        case .installed:
            send("succeeded")
            isSetupStep = false
        case .notInstalled, .uploadFailed, .unreachable:
            if case .notInstalled = state { failedInstalls += 1 }
            if wasRunning { send("failed", reason: state.failureReason) }
            if case .uploadFailed = state { upload?.cancel() }
        case .idle, .uploading, .restarting: break
        }
    }

    private func send(_ outcome: String, reason: String? = nil) {
        guard let from, let to = imageVersion else { return }
        let seconds = (ContinuousClock.now - startedAt).seconds
        report?(.firmwareUpdate(outcome, from: from, to: to, seconds: seconds, reason: reason))
    }
}

/// One upload of an image to one Omi.
@MainActor
protocol OmiImageUpload: AnyObject {
    /// Progress, `.uploaded` once the image is on it, and `.uploaderEnded` last.
    func start() -> AsyncStream<OmiUpdateEvent>
    func cancel()
}

/// MCUmgr's firmware upgrade over its own Bluetooth link, configured as Omi's app (`firmware_mixin.dart`): the image
/// confirmed, its app settings erased (Life sets the clock on every sync), then the Omi reset. Its MCUboot overwrites
/// the old image, so testing first would mean nothing and add a reconnect that can fail after a good install.
final class McuManagerOmiUpload: OmiImageUpload {
    private let transport: McuMgrBleTransport
    private let manager: FirmwareUpgradeManager
    private let package: McuMgrPackage
    private let relay: Relay

    init(peripheral: UUID, image: URL) throws {
        package = try McuMgrPackage(from: image)
        transport = McuMgrBleTransport(peripheral)
        relay = Relay()
        manager = FirmwareUpgradeManager(transport: transport, delegate: relay)
    }

    func start() -> AsyncStream<OmiUpdateEvent> {
        let configuration = FirmwareUpgradeConfiguration(
            estimatedSwapTime: 0, eraseAppSettings: true, upgradeMode: .confirmOnly)
        manager.start(package: package, using: configuration)
        return relay.events
    }

    func cancel() {
        manager.cancel()
        transport.close()
    }

    /// The manager's delegate, apart so it exists before the manager holds it weakly.
    private final class Relay: FirmwareUpgradeDelegate {
        let events: AsyncStream<OmiUpdateEvent>
        nonisolated private let continuation: AsyncStream<OmiUpdateEvent>.Continuation

        init() { (events, continuation) = AsyncStream.makeStream() }

        nonisolated func upgradeDidStart(controller: any FirmwareUpgradeController) {}

        nonisolated func upgradeStateDidChange(
            from previousState: FirmwareUpgradeState, to newState: FirmwareUpgradeState
        ) {
            switch newState {
            case .confirm, .eraseAppSettings, .reset: continuation.yield(.uploaded)
            default: break
            }
        }

        nonisolated func upgradeDidComplete() {
            continuation.yield(.uploaderEnded(failed: false))
            continuation.finish()
        }

        nonisolated func upgradeDidFail(inState state: FirmwareUpgradeState, with error: any Error) {
            continuation.yield(.uploaderEnded(failed: true))
            continuation.finish()
        }

        nonisolated func upgradeDidCancel(state: FirmwareUpgradeState) {
            continuation.yield(.uploaderEnded(failed: true))
            continuation.finish()
        }

        nonisolated func uploadProgressDidChange(bytesSent: Int, imageSize: Int, timestamp: Date) {
            continuation.yield(.sent(bytes: bytesSent, of: imageSize))
        }
    }
}

extension Duration {
    fileprivate var seconds: TimeInterval {
        let (seconds, attoseconds) = components
        return TimeInterval(seconds) + TimeInterval(attoseconds) / 1e18
    }
}
