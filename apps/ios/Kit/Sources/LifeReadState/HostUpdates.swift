import Foundation
import LifeTransport
import LifeWire
import Observation

/// Only a version expectation and last confirmed progress survive launch. There is no stored command to replay.
@preconcurrency @MainActor @Observable
public final class HostUpdates {
    public typealias Exchange = @Sendable (PairingTarget, HostUpdate.Decision?) async throws -> HostUpdate.Response

    public enum DisconnectStage: Sendable, Equatable {
        case connected
        case phoneOffline
        case expectedRestart
        case waiting(elapsedSeconds: Int)
        case takingLonger(elapsedSeconds: Int)
        case prolongedSilence(lastContactAt: Date?)
    }

    public enum ManualCheckState: Sendable, Equatable {
        case idle
        case checking
        case confirmed
        case unconfirmed
    }

    public struct FailureCopy: Sendable, Equatable {
        public let headline: String
        public let detail: String
        public let isProblem: Bool
        public let isDataSafe: Bool
    }

    public struct ActiveFailure: Sendable, Equatable {
        public let key: String
        public let phase: HostUpdate.Phase
        public let platform: HostUpdate.Platform
        public let current: String
        public let target: String?
        public let reason: String?
        public let requiredBytes: Int64?
        public let dataState: String?
        public let isLive: Bool

        public var copy: FailureCopy {
            Self.failureCopy(
                phase: phase, platform: platform, current: current, reason: reason,
                requiredBytes: requiredBytes, dataState: dataState)
        }

        public static func failureCopy(
            phase: HostUpdate.Phase,
            platform: HostUpdate.Platform,
            current: String,
            reason: String?,
            requiredBytes: Int64?,
            dataState: String?
        ) -> FailureCopy {
            let safe = ["restored", "untouched", "verified"].contains(dataState)
            let isDataSafe = safe || dataState == "backupVerified"
            let untouched = dataState == "untouched"
            let isDiskSpace = reason == "disk_space" || reason == "diskSpace"

            if !safe && !isDiskSpace && reason != "download" && reason != "permission" {
                return FailureCopy(
                    headline: "Open Life on your computer",
                    detail: "The update stopped partway. Life needs you there to finish it.",
                    isProblem: !isDataSafe,
                    isDataSafe: isDataSafe)
            }

            let headline: String
            switch phase {
            case .rolledBack:
                headline = "The update didn’t work"
            case .manual:
                headline = "Open Life on your computer"
            case .failed:
                if isDiskSpace {
                    if let bytes = requiredBytes {
                        let gb = max(1, Int(ceil(Double(bytes) / 1_000_000_000.0)))
                        headline = "Your computer needs \(gb) GB more space"
                    } else {
                        headline = "Not enough space on your computer"
                    }
                } else if reason == "download" {
                    headline = "The download stopped"
                } else if reason == "permission" {
                    headline = "Open Life on your computer"
                } else if reason == "restartTimeout" {
                    headline = "The update didn’t restart in time"
                } else if reason == "signature" {
                    headline = "The download wasn’t safe to install"
                } else if reason == "unpack" {
                    headline = "The download was damaged"
                } else if ["still_running", "job_stuck", "watcher", "check_failed"].contains(reason) {
                    headline = "The update couldn’t start"
                } else {
                    headline = "The update stopped"
                }
            default:
                headline = "The update stopped"
            }

            let detail: String
            if isDiskSpace {
                detail =
                    untouched
                    ? "Free some there, then try again. Nothing changed."
                    : "Free some there, then open Life on your computer."
            } else if reason == "download" {
                detail =
                    untouched
                    ? "Your computer lost its connection. Nothing changed, and it still has Life \(current)."
                    : "Your computer lost its connection. Open Life on your computer to check what happened."
            } else if reason == "permission" {
                detail =
                    platform == .windows
                    ? "Open Life from the Windows system tray and approve the update."
                    : "Open Life from the menu bar on your computer and approve the update."
            } else if phase == .rolledBack && safe {
                detail = "Life put version \(current) back. Your data is safe."
            } else if reason == "restartTimeout" {
                detail =
                    untouched
                    ? "Nothing changed, and your computer still has Life \(current)."
                    : "Open Life on your computer to finish updating."
            } else if reason == "busy_timeout" {
                detail =
                    untouched
                    ? "Your computer stayed busy too long. Nothing changed, and it still has Life \(current)."
                    : "Your computer stayed busy too long. Open Life on your computer."
            } else if let cause = Self.untouchedCause(reason), untouched {
                detail = "\(cause) Nothing changed, and it still has Life \(current)."
            } else if safe {
                detail = "It stopped before changing anything. Your computer still has Life \(current)."
            } else {
                detail = "The update stopped partway. Life needs you there to finish it."
            }

            return FailureCopy(headline: headline, detail: detail, isProblem: !isDataSafe, isDataSafe: isDataSafe)
        }

        /// What went wrong and what to do, when nothing was changed yet.
        private static func untouchedCause(_ reason: String?) -> String? {
            switch reason {
            case "still_running", "job_stuck":
                "Part of Life wouldn’t stop on your computer. Try again, or restart your computer first."
            case "watcher": "Your computer couldn’t set up a way back first. Try again."
            case "check_failed": "Your computer couldn’t confirm its copy of Life. Try again, or update there."
            case "signature": "It didn’t match what Life published. Try again to download it afresh."
            case "unpack": "Try again to download it afresh."
            default: nil
            }
        }
    }

    struct Attempt: Codable {
        let origin: URL
        let client: String?
        let version: String
        let current: String
        let began: Date
        var attemptId: String?
        var recoveryOfferId: String?
        var answeredFailureId: String?
        var priorLastFailureId: String?
        var lastStage: String?
        var lastProgress: HostUpdate.Progress?
        var coordinatedTwoDevice: Bool?
    }

    struct PersistedSilence: Codable {
        let origin: URL
        let client: String?
        let since: Date
    }

    struct PersistedAcknowledgement: Codable {
        let origin: URL
        let client: String?
        let failureKey: String
    }

    struct PhoneHandoff: Codable {
        let origin: URL
        let client: String?
        let expectedBuild: String?
        let openedAt: Date
    }

    /// What the paired computer runs: it stays true while the computer can't be reached or reports no update.
    struct Known: Codable, Equatable {
        let origin: URL
        let client: String?
        let platform: HostUpdate.Platform
    }

    let defaults: UserDefaults
    let key = "life.hostUpdateAttempt"
    let handoffKey = "life.hostUpdatePhoneHandoff"
    let platformKey = "life.hostPlatform"
    let lostSinceKey = "life.hostUpdateLostSince"
    let acknowledgedFailureDefaultsKey = "life.hostUpdateAcknowledgedFailure"
    var pairing: PairedLife?
    /// The paired computer's, as it last said; nil until it did once.
    public internal(set) var platform: HostUpdate.Platform?
    var attempt: Attempt?
    var handoff: PhoneHandoff?
    var showSuccess = false
    var completedWasCoordinated = false
    /// Version just finished updating to, held briefly for the "Life is updated" capsule.
    public internal(set) var completedCapsuleVersion: String?
    /// Whether the phone has received at least one reply (or outage) since pairing.
    public internal(set) var hasLoaded = false
    /// For how long the computer has not answered (seconds), updated on each silent refresh tick; nil while it answers.
    public internal(set) var silentFor: TimeInterval?
    var lostSince: Date?
    var acknowledgedFailureKey: String?
    var later: (offer: String, until: Date)?
    public internal(set) var lastContactAt: Date?
    public internal(set) var phone: PhoneVersionFit?
    public internal(set) var status: HostUpdate?
    public internal(set) var notice: String?
    public internal(set) var sending = false
    public internal(set) var checkingNow = false
    public internal(set) var lastCheckConfirmed = false
    public internal(set) var manualCheckState: ManualCheckState = .idle
    public internal(set) var revision = 0
    var readSeq = 0
    var appliedSeq = 0
    /// Notified whenever the paired computer responds to `GET /host-update` with its `Life-Host-Moving` header
    /// (non-nil while parked, nil when verified active). Never called on network outages.
    @ObservationIgnored public var onHostMovingStatus: (@MainActor (PairedLife, String?) -> Void)?
    /// Notified when an offered update starts, finishes, or is dismissed so the phone can withdraw delivered
    /// `hostUpdate.available` notifications locally.
    @ObservationIgnored public var onOfferCleared: (@MainActor () -> Void)?

    public init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    public func reset() {
        revision += 1
        readSeq += 1
        appliedSeq = readSeq
        showSuccess = false
        completedWasCoordinated = false
        completedCapsuleVersion = nil
        hasLoaded = false
        pairing = nil
        phone = nil
        status = nil
        notice = nil
        clearLostSince()
        silentFor = nil
        lastContactAt = nil
        later = nil
        sending = false
        checkingNow = false
        lastCheckConfirmed = false
        manualCheckState = .idle
        platform = nil
        acknowledgedFailureKey = nil
        defaults.removeObject(forKey: platformKey)
        defaults.removeObject(forKey: acknowledgedFailureDefaultsKey)
        clearAttempt()
        clearHandoff()
    }

    func persistLostSince(_ since: Date) {
        lostSince = since
        guard let pairing else { return }
        do {
            let value = PersistedSilence(origin: pairing.origin, client: pairing.clientID, since: since)
            defaults.set(try JSONEncoder().encode(value), forKey: lostSinceKey)
        } catch {
            defaults.removeObject(forKey: lostSinceKey)
        }
    }

    func clearLostSince() {
        lostSince = nil
        defaults.removeObject(forKey: lostSinceKey)
    }

    func persistAcknowledgedFailure(_ failureKey: String) {
        acknowledgedFailureKey = failureKey
        guard let pairing else { return }
        do {
            let value = PersistedAcknowledgement(
                origin: pairing.origin, client: pairing.clientID, failureKey: failureKey)
            defaults.set(try JSONEncoder().encode(value), forKey: acknowledgedFailureDefaultsKey)
        } catch {
            defaults.removeObject(forKey: acknowledgedFailureDefaultsKey)
        }
    }

    func keepPlatform(_ fresh: HostUpdate.Platform, of life: PairedLife) {
        guard fresh != platform else { return }
        platform = fresh
        do {
            let known = Known(origin: life.origin, client: life.clientID, platform: fresh)
            defaults.set(try JSONEncoder().encode(known), forKey: platformKey)
        } catch {
            defaults.removeObject(forKey: platformKey)
        }
    }

    func clearAttempt() {
        attempt = nil
        defaults.removeObject(forKey: key)
    }

    func persistAttempt(_ value: Attempt) {
        attempt = value
        do {
            defaults.set(try JSONEncoder().encode(value), forKey: key)
        } catch {
            defaults.removeObject(forKey: key)
        }
    }

    func clearHandoff() {
        handoff = nil
        defaults.removeObject(forKey: handoffKey)
    }

    func persistHandoff(_ value: PhoneHandoff) {
        handoff = value
        do {
            defaults.set(try JSONEncoder().encode(value), forKey: handoffKey)
        } catch {
            defaults.removeObject(forKey: handoffKey)
        }
    }

    public var expected: String? { attempt?.version }
    public var lastVersion: String? { status?.current ?? attempt?.current }
    public var lastKnownStage: String? {
        if let status {
            return status.phase == .checking ? status.stage : nil
        }
        return attempt?.lastStage
    }
    public var lastKnownProgress: HostUpdate.Progress? {
        if let status {
            return status.progress
        }
        return attempt?.lastProgress
    }
    public var deviceLabel: String { "computer" }
    public var handoffOpenedAt: Date? { handoff?.openedAt }
    public var handoffExpectedBuild: String? { handoff?.expectedBuild }

    private func silenceElapsed(at now: Date?) -> TimeInterval? {
        guard let lostSince else { return nil }
        if let now { return max(0, now.timeIntervalSince(lostSince)) }
        return silentFor ?? max(0, Date().timeIntervalSince(lostSince))
    }

    /// Shared app-wide signal: true while a computer update is actively running and has not crossed the 10-minute
    /// silence timeout (persisted across phone relaunch via `attempt`).
    public func isUpdatingComputer(at now: Date? = nil) -> Bool {
        guard isInProgress else { return false }
        if let elapsed = silenceElapsed(at: now), elapsed >= 600 { return false }
        return true
    }

    /// Convenience property for SwiftUI views observing the shared updating state.
    public var isUpdatingComputer: Bool { isUpdatingComputer(at: nil) }

    /// When the running update began (or when contact dropped), for the "since HH:MM" capsule.
    public var updatingSince: Date? {
        if let lostSince { return lostSince }
        if let ms = status?.startedAt, ms > 0 { return Date(timeIntervalSince1970: Double(ms) / 1000.0) }
        return attempt?.began
    }

    /// When the current waiting stage began (`stageAt`), for the 5-minute `Not now` cancel pill.
    public var waitingSince: Date? {
        guard status?.phase == .waiting else { return nil }
        if let ms = status?.stageAt, ms > 0 { return Date(timeIntervalSince1970: Double(ms) / 1000.0) }
        return nil
    }

    /// What the waiting computer is busy with, on the Updates page. It waits twice: before the download (`preparing`)
    /// and before the restart.
    public func waitingLine(at now: Date = Date()) -> String {
        let reason = status?.reason
        switch reason {
        case "ownerStep": return "Your computer has a step waiting for you."
        case "recoveryKey": return "Save your recovery key on your computer first."
        default: break
        }
        let activity =
            switch reason {
            case "nightly": "updating your memory"
            case "import": "bringing in your older messages"
            case "voice": "finishing with a recording"
            default: "finishing its current work"
            }
        if let since = waitingSince, now.timeIntervalSince(since) >= 300 {
            let minutes = Int(now.timeIntervalSince(since) / 60)
            return "It is \(activity). The update has waited \(minutes) minutes and goes in right after."
        }
        if status?.stage == "preparing" {
            return reason == nil ? "Getting ready." : "Life is \(activity) first, then the update starts."
        }
        return "Downloaded. Life is \(activity) first, then it restarts by itself."
    }

    /// True when the host supports canceling the active wait/download (`Not now`).
    public var canCancel: Bool {
        guard let status, !sending else { return false }
        return HostUpdate.Decision(status: status, action: .cancel) != nil
    }

    /// Silent for at least 3 minutes (180s) but under 10 minutes (600s) during an active update.
    public func isSilentThreeMinutes(at now: Date? = nil) -> Bool {
        guard isInProgress, let elapsed = silenceElapsed(at: now) else { return false }
        return elapsed >= 180 && elapsed < 600
    }

    /// Silent for 10+ minutes (600s) during an active update.
    public func isSilentTenMinutes(at now: Date? = nil) -> Bool {
        guard isInProgress, let elapsed = silenceElapsed(at: now) else { return false }
        return elapsed >= 600
    }

    /// Render state for an in-chat `host_update:<target>` row, kept identical to Android's `HostUpdates.threadRowState`.
    public enum ThreadRowState: Sendable, Equatable {
        case hidden
        case settled
        case running
        case ready(canStart: Bool)
        case failed(canRetry: Bool)
    }

    public func threadRowState(for target: String) -> ThreadRowState {
        if needsRecoveryAttention, status?.target == target {
            return .failed(canRetry: canRecover && status?.supports("retry") == true)
        }
        if isInProgress, expected == target || status?.target == target { return .running }
        if status?.current == target, !isInProgress, !needsRecoveryAttention,
            let phase = status?.phase, ![.checking, .manual, .failed, .rolledBack].contains(phase)
        {
            return .settled
        }
        if hasLoaded, status?.target == target, !isPuttingOff, status?.deferred != true,
            status?.phase == .available || status?.phase == .desktop
        {
            return .ready(canStart: canChoose)
        }
        return .hidden
    }

    /// The failure actually rendered on `UpdatesPage` right now; nil while checking, sending, or updating.
    public func renderedFailure(hasNetwork: Bool) -> ActiveFailure? {
        if checkingNow || (!hasLoaded && hasNetwork) { return nil }
        if sending || isInProgress { return nil }
        guard let failure = activeFailure else { return nil }
        return failure.isLive ? (needsRecoveryAttention ? failure : nil) : failure
    }

    /// Visibility-gated failure key for `UpdatesPage` acknowledgement: non-nil ONLY when active, in front, and rendering failure copy.
    public func displayedFailureKey(hasNetwork: Bool, isActiveScene: Bool, isInFront: Bool) -> String? {
        guard isActiveScene, isInFront else { return nil }
        return renderedFailure(hasNetwork: hasNetwork)?.key
    }

    /// The failure to surface to the user: prefers live failed `status`, else non-nil `status.lastFailure` when not updating.
    public var activeFailure: ActiveFailure? {
        if needsRecoveryAttention, let status, let key = status.failureIdentityKey {
            return ActiveFailure(
                key: key, phase: status.phase, platform: status.platform, current: status.current,
                target: status.target, reason: status.reason, requiredBytes: status.requiredBytes,
                dataState: status.dataState, isLive: true)
        }
        if !isInProgress, !isPuttingOff, let status, let last = status.lastFailure, let key = last.failureIdentityKey {
            return ActiveFailure(
                key: key, phase: last.phase, platform: status.platform, current: status.current,
                target: last.target, reason: last.reason, requiredBytes: nil,
                dataState: last.dataState, isLive: false)
        }
        return nil
    }

    /// Stable identity key of the currently active failure if the user has not acknowledged it yet.
    public var unseenFailureKey: String? {
        guard let failure = activeFailure, failure.key != acknowledgedFailureKey else { return nil }
        return failure.key
    }

    /// Calm headline for the currently unseen failure, shared with `UpdatesPage` and `HostUpdateThreadRow`.
    public var unseenFailureTitle: String? {
        guard let failure = activeFailure, failure.key != acknowledgedFailureKey else { return nil }
        return failure.copy.headline
    }

    /// Marks ONLY the exact `key` as seen (never acknowledging a newer failure that replaced it).
    public func markFailureSeen(_ key: String) {
        let trimmed = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        if let current = activeFailure?.key, current != trimmed { return }
        persistAcknowledgedFailure(trimmed)
    }

    /// Clears the one-shot "Life is updated" capsule flag once shown.
    public func consumeCompletedCapsule() {
        completedCapsuleVersion = nil
    }

    /// True ONLY when this iPhone itself needs an update (never `.updateComputer`).
    public var needsPhoneUpdate: Bool {
        switch phone?.advice {
        case .updatePhone, .newerBuild: return true
        default: return false
        }
    }

    /// True when the current flow is Step 2 of 2 after a coordinated computer update completed.
    public var isTwoDeviceStepTwo: Bool {
        status?.phase == .updated && needsPhoneUpdate && (completedWasCoordinated || showSuccess)
    }

    public var canChoose: Bool {
        status?.offer != nil && later == nil && !sending && lostSince == nil && attempt == nil
    }

    public var isPuttingOff: Bool { later != nil }

    public var canRecover: Bool {
        status?.recoveryOffer != nil && later == nil && !sending && lostSince == nil && attempt == nil
    }

    public var isInProgress: Bool {
        if attempt != nil || sending { return true }
        guard let status else { return false }
        return [.downloading, .waiting, .installing, .checking].contains(status.phase)
    }

    /// The steps a computer update goes through, in order, as the Updates page lists them.
    public enum Step: Int, CaseIterable, Sendable {
        case download, install, data, check
    }

    /// The step under way, from the phase and stage the computer last reported. None when that says nothing sure: an
    /// update not confirmed as started, a recovery, or a restart the phone only infers.
    public var currentStep: Step? {
        guard isInProgress, let status else { return nil }
        switch status.phase {
        case .downloading: return .download
        // Before the download the computer readies its recovery (`preparing`); after it, it waits to restart.
        case .waiting: return status.stage == "preparing" ? .download : .install
        case .installing: return .install
        case .checking:
            switch status.stage {
            case "preparing", "backingUp", "migrating": return .data
            case "restarting", "recovering": return nil
            default: return .check
            }
        default: return nil
        }
    }

    /// An update accepted on the Mac itself is downloaded and waits there for "Install and Relaunch". One accepted here
    /// carries its attempt and restarts by itself.
    public var isWaitingForClickOnMac: Bool {
        guard let status else { return false }
        return status.phase == .waiting && status.platform == .mac && status.attemptId == nil && attempt == nil
    }

    /// The offer can only be accepted on the computer: no id for this phone to answer.
    public var isAcceptedOnComputerOnly: Bool {
        guard let status, status.target != nil, !isInProgress else { return false }
        return status.phase == .desktop
    }

    public var hasComputerUpdateAvailable: Bool {
        guard let status else { return false }
        return [.available, .desktop].contains(status.phase) && status.deferred != true
            && (later == nil || status.offer != later?.offer)
    }

    public var needsRecoveryAttention: Bool {
        guard !isInProgress, !isPuttingOff, let status else { return false }
        return [.rolledBack, .failed, .manual].contains(status.phase)
    }

    public var isConfirmedUpToDate: Bool {
        guard !isInProgress, !needsRecoveryAttention, manualCheckState != .unconfirmed, phone?.advice == nil else {
            return false
        }
        return status?.phase == .current || status?.phase == .updated
    }

    public var coordination: UpdateCoordination {
        UpdateCoordination.resolve(
            phone: phone,
            hostStatus: status,
            hasComputerUpdate: hasComputerUpdateAvailable || canChoose
        )
    }

    /// His switch is off and no update is known, so no answer is coming. Nil is a switch not read, never one off.
    public func isStoppedBySwitch(areChecksOn: Bool?) -> Bool {
        areChecksOn == false && [.checking, .upToDate].contains(coordination)
    }

    public func disconnectStage(at now: Date = Date(), isPhoneOffline: Bool = false) -> DisconnectStage {
        if isPhoneOffline { return .phoneOffline }
        guard let lostSince else { return .connected }
        let elapsed = max(0, Int(now.timeIntervalSince(lostSince)))
        if elapsed < 15 { return .expectedRestart }
        if elapsed < 90 { return .waiting(elapsedSeconds: elapsed) }
        if elapsed < 600 { return .takingLonger(elapsedSeconds: elapsed) }
        return .prolongedSilence(lastContactAt: lastContactAt)
    }

    /// Quiet trailing label for the single Settings -> Updates row.
    public var trailingSettingsSummary: String {
        if isInProgress { return "Updating…" }
        if needsRecoveryAttention { return "Needs attention" }
        if hasComputerUpdateAvailable || phone?.advice != nil { return "Update available" }
        if isConfirmedUpToDate { return "Up to date" }
        return "Not checked"
    }

    /// Clears the completion notice once the owner saw the confirmation screen.
    public func markCompletedVisited() {
        if status?.phase == .updated { showSuccess = false }
    }

    /// Persists handoff to TestFlight / App Store across app relaunch so return verifies the installed build honestly.
    public func markPhoneHandoffOpened(expectedBuild: String?, at now: Date = Date()) {
        guard let pairing else { return }
        persistHandoff(
            PhoneHandoff(
                origin: pairing.origin, client: pairing.clientID, expectedBuild: expectedBuild, openedAt: now))
    }

    public func phoneHandoffUnfinished(installedBuild: String?) -> Bool {
        guard let handoff else { return false }
        if let expected = handoff.expectedBuild, let installedBuild {
            let unfinished = installedBuild.compare(expected, options: .numeric) == .orderedAscending
            if !unfinished { clearHandoff() }
            return unfinished
        }
        if !needsPhoneUpdate {
            clearHandoff()
            return false
        }
        return true
    }

}
