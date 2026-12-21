import CaptureTypes
import Foundation
import Observation
import PendantProtocol

/// What the updater asks of the drain (`DrainCoordinator`).
public protocol OmiUpdateDrain: AnyObject, Sendable {
    func holdForFirmwareUpdate() async
    /// Returns the drain's `linksUp` once Life is off the link: any later link follows the update.
    func releaseLinkForFirmwareUpdate() async -> Int
    func releaseFirmwareUpdateHold(afterUpdate: Bool) async
    /// The owner's Check again: connects to the known pendant.
    func reconnectAfterFirmwareUpdate() async
}

/// One upload of an image to one Omi.
@preconcurrency
@MainActor
public protocol OmiImageUpload: AnyObject {
    /// Progress, `.uploaded` once the image is on it, and `.uploaderEnded` last.
    func start() -> AsyncStream<OmiUpdateEvent>
    func cancel()
}

/// What an update reports to developer reporting (`pendant_firmware_update`).
public struct OmiUpdateReport: Sendable, Equatable {
    public let outcome: String
    public let from: String
    public let to: String
    public let seconds: Double
    public let reason: String?
}

/// Updates an Omi to the firmware the app carries, over its own Bluetooth link (MCUmgr), as Omi's app does: no
/// download, nothing leaves the phone. The drain is held from the start until the uploader ends, and Life stays off
/// the link meanwhile (`DrainCoordinator.releaseLinkForFirmwareUpdate`); the update counts only when the Omi's version
/// reads as the image's on a link Life opened after that (`OmiUpdateRun`). First setup asks before the first sync
/// (`checkAtSetup`).
@preconcurrency
@MainActor
@Observable
public final class OmiFirmwareUpdater {
    /// What the setup step or the Pendant screen offers now.
    public enum Offer: Equatable, Sendable {
        /// This Omi may take the image.
        case update
        /// A CV1 below 3.0.6, or one that kept LittleFS firmware through two tries: Life can't use it
        /// (`OmiFirmwareUpdate.oldestUpdatable`).
        case unsupported
    }

    public private(set) var state = OmiUpdateState.idle
    /// The version it ran when this update started, as numbers ("3.0.19").
    public private(set) var from: String?
    /// He is asked at first setup, or it runs: pairing waits for it (`holdsPairing`).
    public private(set) var isSetupStep = false
    /// Restarts on the old firmware since launch: Try again is his after the first; after the second, an Omi that
    /// can't sync on its old firmware can't be used, and one that can stops being offered.
    public private(set) var failedInstalls = 0

    /// The image the app carries: its file and header. `nil`: nothing is ever offered.
    @ObservationIgnored public let image: (url: URL, header: MCUbootImage)?
    @ObservationIgnored public var report: ((OmiUpdateReport) -> Void)?
    /// The drain it holds and lets go of.
    @ObservationIgnored public weak var drain: (any OmiUpdateDrain)?
    /// MCUmgr's uploader in the app; a simulated one in Debug's fake scenarios and the tests.
    @ObservationIgnored public var makeUpload: (UUID, URL) throws -> any OmiImageUpload
    @ObservationIgnored private let clock: any Clock<Duration>
    @ObservationIgnored private var run = OmiUpdateRun(imageVersion: [], total: 0)
    /// Time since the update started, counted in its ticks.
    @ObservationIgnored private var elapsed: Duration = .zero
    @ObservationIgnored private var upload: (any OmiImageUpload)?
    @ObservationIgnored private var runTask: Task<Void, Never>?
    /// The drain is held for this update or setup's question, until `endHold`.
    @ObservationIgnored private var isHolding = false
    /// First setup waits for the firmware gate's word on the first link after this (`DrainCoordinator.linksUp`).
    @ObservationIgnored private var setupLinksBefore: Int?
    /// `linksUp` when Life went off the link: only a revision read on a later link says how it ended.
    @ObservationIgnored private var linksBeforeUpdate = Int.max

    public init(
        image: (url: URL, header: MCUbootImage)?, clock: any Clock<Duration> = ContinuousClock(),
        makeUpload: @escaping (UUID, URL) throws -> any OmiImageUpload
    ) {
        self.image = image
        self.clock = clock
        self.makeUpload = makeUpload
    }

    public var imageVersion: String? { image?.header.versionWords }

    /// Whether this Omi, as the drain last saw it, may take the bundled image, or can't be used at all.
    public func offer(for status: CaptureStatus) -> Offer? {
        guard let image else { return nil }
        let (kind, model, revision) = (status.deviceKind, status.modelNumber, status.firmwareRevision)
        if OmiFirmwareUpdate.isTooOldToUpdate(kind: kind, model: model, revision: revision) { return .unsupported }
        guard
            OmiFirmwareUpdate.isOffered(
                kind: kind, model: model, revision: revision, imageVersion: image.header.version)
        else { return nil }
        guard failedInstalls >= 2 else { return .update }
        return OmiFirmwareUpdate.losesEarlierRecordings(revision) ? .unsupported : nil
    }

    /// Only a live, newly connected Omi can pause the ordinary pairing timeout.
    public private(set) var isCheckingAtSetup = false
    public var holdsPairing: Bool { isCheckingAtSetup || isSetupStep || state.isRunning }

    /// Keep a failed update visible while it needs a decision. A usable old revision can finish pairing.
    public var isActiveAtSetup: Bool {
        if case .notInstalled = state, !canTryAgain, !isSetupStep { return false }
        return holdsPairing || state != .idle
    }

    /// First setup, before the scan: hold the drain so an Omi below the image updates before anything is read from it.
    /// The firmware gate's admit or let-go on the first link decides (`observe`), and its own wait bounds it.
    public func checkAtSetup(linksUp: Int) async {
        guard image != nil, !state.isRunning else { return }
        isSetupStep = false
        isCheckingAtSetup = false
        state = .idle
        setupLinksBefore = linksUp
        isHolding = true
        await drain?.holdForFirmwareUpdate()
    }

    /// He left first setup's pendant step without it ("Continue without pendant"): the hold ends unless it runs.
    public func leaveSetup() {
        guard !state.isRunning else { return }
        isSetupStep = false
        isCheckingAtSetup = false
        setupLinksBefore = nil
        endHold(afterUpdate: false)
    }

    /// Every status from the drain: decides first setup's question and reads the version after the update.
    public func observe(_ status: CaptureStatus) {
        if let before = setupLinksBefore, status.linksUp > before {
            if case .ready = status.connection {
                isCheckingAtSetup = !Self.isDecidedByGate(status)
            } else {
                isCheckingAtSetup = false
            }
            guard Self.isDecidedByGate(status) else { return }
            setupLinksBefore = nil
            if offer(for: status) == .update { isSetupStep = true } else { endHold(afterUpdate: false) }
        }
        // A model read later can still say it is no CV1: the step goes, and so does the hold.
        if isSetupStep, state == .idle, status.currentLinkRevision != nil, status.modelNumber != nil,
            offer(for: status) != .update
        {
            leaveSetup()
        }
        if run.hasUploaderEnded || state == .unreachable, status.linksUp > linksBeforeUpdate,
            let revision = status.currentLinkRevision
        {
            apply(.revisionRead(revision))
        }
    }

    /// Starts the update on the Omi `status` describes, with enough battery or on its charger.
    public func start(_ status: CaptureStatus, peripheral known: UUID?) {
        let power = status.omiUpdatePower()
        guard !state.isRunning, let image, offer(for: status) == .update,
            OmiFirmwareUpdate.hasPowerToStart(battery: power.battery, isCharging: power.isCharging),
            let peripheral = status.connection.peripheral ?? known
        else { return }
        from = OmiFirmwareUpdate.versionWords(status.firmwareRevision)
        run = OmiUpdateRun(imageVersion: image.header.version, total: image.header.size)
        state = run.state
        elapsed = .zero
        linksBeforeUpdate = .max
        isHolding = true
        send("started")
        runTask?.cancel()
        runTask = Task {
            await drain?.holdForFirmwareUpdate()
            // Life's own link goes first, and the Omi gets a moment before the uploader's (Omi's `prepareDFU`).
            linksBeforeUpdate = await drain?.releaseLinkForFirmwareUpdate() ?? .max
            let ticks: Task<Void, Never> = Task { while await pause(.seconds(1)) { tick() } }
            defer { ticks.cancel() }
            guard !Task.isCancelled, await pause(.seconds(2)), state.isRunning else { return }
            do {
                upload = try makeUpload(peripheral, image.url)
            } catch {
                apply(.uploaderEnded(failed: true))
                return
            }
            guard let upload else { return }
            for await event in upload.start() {
                apply(event)
                if !state.isRunning { break }
            }
            // A stream that ended without its last word: the uploader stopped.
            if !Task.isCancelled, !run.hasUploaderEnded, state.isRunning { apply(.uploaderEnded(failed: true)) }
            // Restarting: the next link reads its version (`observe`); its ticks bound the wait.
            while !Task.isCancelled, state.isRunning, await pause(.seconds(1)) { /* wait for restart */  }
        }
    }

    /// Unreachable after its restart: look again. Nothing is sent to it but the usual sync's reads.
    public func checkAgain() { Task { await drain?.reconnectAfterFirmwareUpdate() } }

    /// Back to the offer on his Try again: after an upload that failed, or a first restart on the old firmware. Both
    /// leave the old firmware running.
    public func reset() {
        guard canTryAgain else { return }
        state = .idle
    }

    public var canTryAgain: Bool {
        switch state {
        case .uploadFailed: true
        case .notInstalled: failedInstalls < 2
        default: false
        }
    }

    /// Admitted with this link's revision, or let go of by the firmware gate (its revision or none read).
    private static func isDecidedByGate(_ status: CaptureStatus) -> Bool {
        switch status.connection {
        case .ready:
            status.deviceKind == .limitless
                || (status.deviceKind == .omi && !OmiFirmware.isTooOld(status.currentLinkRevision))
        case .busyElsewhere: true
        default: false
        }
    }

    /// Sleeps `duration`; `false` once cancelled.
    private func pause(_ duration: Duration) async -> Bool {
        do {
            try await clock.sleep(for: duration)
            return true
        } catch {
            return false
        }
    }

    /// Ends this updater's hold once, whichever way it ends. `afterUpdate`: the image may be on it.
    private func endHold(afterUpdate: Bool) {
        guard isHolding else { return }
        isHolding = false
        Task { await drain?.releaseFirmwareUpdateHold(afterUpdate: afterUpdate) }
    }

    private func tick() {
        elapsed += .seconds(1)
        run.tick(at: elapsed)
        settle()
    }

    private func apply(_ event: OmiUpdateEvent) {
        run.apply(event, at: elapsed)
        settle()
        // The uploader let go of its link: Life's next one reads the version (`observe`).
        if run.hasUploaderEnded { endHold(afterUpdate: true) }
    }

    private func settle() {
        guard run.state != state else { return }
        let wasRunning = state.isRunning
        state = run.state
        guard !state.isRunning else { return }
        // Every end lets go: of the uploader still running, and of the drain.
        upload?.cancel()
        upload = nil
        runTask?.cancel()
        runTask = nil
        endHold(afterUpdate: state != .uploadFailed(timedOut: false) && state != .uploadFailed(timedOut: true))
        switch state {
        case .installed:
            send("succeeded")
            isSetupStep = false
        case .notInstalled, .uploadFailed, .unreachable:
            if case .notInstalled(let revision) = state {
                failedInstalls += 1
                // The restart proved the old version. Keep its recordings flowing if that version can sync.
                if !canTryAgain, !OmiFirmware.isTooOld(revision) { isSetupStep = false }
            }
            if wasRunning { send("failed", reason: state.failureReason) }
        case .idle, .uploading, .restarting: break
        }
    }

    private func send(_ outcome: String, reason: String? = nil) {
        guard let from, let to = imageVersion else { return }
        let (seconds, attoseconds) = elapsed.components
        report?(
            OmiUpdateReport(
                outcome: outcome, from: from, to: to, seconds: Double(seconds) + Double(attoseconds) / 1e18,
                reason: reason))
    }
}

extension CaptureStatus {
    /// How long a battery reading counts for an update's start: an older one reads as none, so an Omi let go at 31 %
    /// hours ago is read again (Check again) before an overwrite-only update may start.
    public static let omiUpdatePowerMaxAge: TimeInterval = 600

    /// The battery and charger readings an update may start on: battery must be recent, and charging counts only on a
    /// live `.ready` connection within `CaptureConfiguration.stallTimeout` (same freshness window as the UI) so an
    /// unplugged or stale charger reading can never authorize an overwrite-only low-battery update.
    public func omiUpdatePower(now: Date = .now) -> (battery: Int?, isCharging: Bool) {
        func recent<V>(_ observed: Observed<V>?, maxAge: TimeInterval) -> V? {
            observed.flatMap { now.timeIntervalSince($0.at) <= maxAge ? $0.value : nil }
        }
        let isConnected = if case .ready = connection { true } else { false }
        let chargingMaxAge = Double(CaptureConfiguration.stallTimeout.components.seconds)
        return (
            recent(batteryPercent, maxAge: Self.omiUpdatePowerMaxAge),
            isConnected && recent(charging, maxAge: chargingMaxAge) == .charging
        )
    }
}
