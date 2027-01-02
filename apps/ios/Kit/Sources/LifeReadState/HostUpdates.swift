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

    private struct Attempt: Codable {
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

    private struct PersistedSilence: Codable {
        let origin: URL
        let client: String?
        let since: Date
    }

    private struct PersistedAcknowledgement: Codable {
        let origin: URL
        let client: String?
        let failureKey: String
    }

    private struct PhoneHandoff: Codable {
        let origin: URL
        let client: String?
        let expectedBuild: String?
        let openedAt: Date
    }

    /// What the paired computer runs: it stays true while the computer can't be reached or reports no update.
    private struct Known: Codable, Equatable {
        let origin: URL
        let client: String?
        let platform: HostUpdate.Platform
    }

    private let defaults: UserDefaults
    private let key = "life.hostUpdateAttempt"
    private let handoffKey = "life.hostUpdatePhoneHandoff"
    private let platformKey = "life.hostPlatform"
    private let lostSinceKey = "life.hostUpdateLostSince"
    private let acknowledgedFailureDefaultsKey = "life.hostUpdateAcknowledgedFailure"
    private var pairing: PairedLife?
    /// The paired computer's, as it last said; nil until it did once.
    public private(set) var platform: HostUpdate.Platform?
    private var attempt: Attempt?
    private var handoff: PhoneHandoff?
    private var showSuccess = false
    private var completedWasCoordinated = false
    /// Version just finished updating to, held briefly for the "Life is updated" capsule.
    public private(set) var completedCapsuleVersion: String?
    /// Whether the phone has received at least one reply (or outage) since pairing.
    public private(set) var hasLoaded = false
    /// For how long the computer has not answered (seconds), updated on each silent refresh tick; nil while it answers.
    public private(set) var silentFor: TimeInterval?
    private var lostSince: Date?
    private var acknowledgedFailureKey: String?
    private var later: (offer: String, until: Date)?
    public private(set) var lastContactAt: Date?
    public private(set) var phone: PhoneVersionFit?
    public private(set) var status: HostUpdate?
    public private(set) var notice: String?
    public private(set) var sending = false
    public private(set) var checkingNow = false
    public private(set) var lastCheckConfirmed = false
    public private(set) var manualCheckState: ManualCheckState = .idle
    public private(set) var revision = 0
    private var readSeq = 0
    private var appliedSeq = 0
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

    private func persistLostSince(_ since: Date) {
        lostSince = since
        guard let pairing else { return }
        do {
            let value = PersistedSilence(origin: pairing.origin, client: pairing.clientID, since: since)
            defaults.set(try JSONEncoder().encode(value), forKey: lostSinceKey)
        } catch {
            defaults.removeObject(forKey: lostSinceKey)
        }
    }

    private func clearLostSince() {
        lostSince = nil
        defaults.removeObject(forKey: lostSinceKey)
    }

    private func persistAcknowledgedFailure(_ failureKey: String) {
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

    private func keepPlatform(_ fresh: HostUpdate.Platform, of life: PairedLife) {
        guard fresh != platform else { return }
        platform = fresh
        do {
            let known = Known(origin: life.origin, client: life.clientID, platform: fresh)
            defaults.set(try JSONEncoder().encode(known), forKey: platformKey)
        } catch {
            defaults.removeObject(forKey: platformKey)
        }
    }

    private func clearAttempt() {
        attempt = nil
        defaults.removeObject(forKey: key)
    }

    private func persistAttempt(_ value: Attempt) {
        attempt = value
        do {
            defaults.set(try JSONEncoder().encode(value), forKey: key)
        } catch {
            defaults.removeObject(forKey: key)
        }
    }

    private func clearHandoff() {
        handoff = nil
        defaults.removeObject(forKey: handoffKey)
    }

    private func persistHandoff(_ value: PhoneHandoff) {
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

    public func follow(_ life: PairedLife, exchange: Exchange) async {
        var first = true
        while !Task.isCancelled && !sending {
            var delay = await refresh(life, exchange: exchange)
            // The first GET can start a five-second background check on the computer.
            if first, phone?.isKnown == true, phone?.pilotBuild == nil { delay = min(delay, 6) }
            first = false
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
        }
    }

    private func loadPersisted(for life: PairedLife) {
        if let data = defaults.data(forKey: platformKey) {
            do {
                let known: Known = try JSONDecoder().decode(Known.self, from: data)
                if known.origin == life.origin, known.client == life.clientID { platform = known.platform }
            } catch {
                defaults.removeObject(forKey: platformKey)
            }
        }
        if let data = defaults.data(forKey: key) {
            do {
                let saved: Attempt = try JSONDecoder().decode(Attempt.self, from: data)
                if saved.origin == life.origin, saved.client == life.clientID {
                    attempt = saved
                }
            } catch {
                clearAttempt()
            }
        }
        if let data = defaults.data(forKey: handoffKey) {
            do {
                let saved: PhoneHandoff = try JSONDecoder().decode(PhoneHandoff.self, from: data)
                if saved.origin == life.origin, saved.client == life.clientID {
                    handoff = saved
                }
            } catch {
                clearHandoff()
            }
        }
        if let data = defaults.data(forKey: lostSinceKey) {
            do {
                let saved: PersistedSilence = try JSONDecoder().decode(PersistedSilence.self, from: data)
                if saved.origin == life.origin, saved.client == life.clientID {
                    lostSince = saved.since
                }
            } catch {
                clearLostSince()
            }
        }
        if let data = defaults.data(forKey: acknowledgedFailureDefaultsKey) {
            do {
                let saved: PersistedAcknowledgement = try JSONDecoder().decode(
                    PersistedAcknowledgement.self, from: data)
                if saved.origin == life.origin, saved.client == life.clientID {
                    acknowledgedFailureKey = saved.failureKey
                }
            } catch {
                acknowledgedFailureKey = nil
                defaults.removeObject(forKey: acknowledgedFailureDefaultsKey)
            }
        }
    }

    private func isAttemptExpired(_ attempt: Attempt, at now: Date) -> Bool {
        let elapsed = now.timeIntervalSince(attempt.began)
        return elapsed < 0 || elapsed >= 600
    }

    @discardableResult
    public func refresh(_ life: PairedLife, at now: Date = Date(), exchange: Exchange) async -> Int {
        guard !Task.isCancelled, !sending else { return 60 }
        if pairing != life {
            if pairing != nil { reset() }
            pairing = life
            loadPersisted(for: life)
        }
        let began = revision
        readSeq += 1
        let seq = readSeq
        let reply = await send(nil, to: life.target, via: exchange)
        guard !Task.isCancelled, began == revision, pairing == life, seq > appliedSeq else { return 60 }
        appliedSeq = seq
        switch reply {
        case .status(_, let check, let hostMovingSince), .inactive(let check, let hostMovingSince):
            phone = check
            onHostMovingStatus?(life, hostMovingSince)
        default: phone = nil
        }
        switch reply {
        case .status(let fresh, _, _):
            hasLoaded = true
            lastContactAt = now
            clearLostSince()
            silentFor = nil
            notice = nil
            showSuccess = fresh.phase == .updated && attempt?.version == fresh.current
            if showSuccess {
                completedCapsuleVersion = fresh.current
                if attempt?.coordinatedTwoDevice == true {
                    completedWasCoordinated = true
                }
            }
            let priorCheckedAt = status?.lastCheckedAt
            let priorOffer = status?.offer
            status = fresh
            keepPlatform(fresh.platform, of: life)
            let freshIsRunning = [.downloading, .waiting, .installing, .checking].contains(fresh.phase)
            if fresh.phase == .updated || fresh.deferred == true || freshIsRunning {
                onOfferCleared?()
            }
            if manualCheckState == .unconfirmed,
                (fresh.lastCheckedAt != nil && fresh.lastCheckedAt != priorCheckedAt) || fresh.offer != priorOffer
            {
                manualCheckState = .idle
            }
            if let later {
                let answerable = fresh.offer ?? fresh.recoveryOffer
                if fresh.deferred != true, answerable == later.offer, now < later.until {
                    notice = "Saving your choice…"
                    return 5
                }
                self.later = nil
            }
            if var currentAttempt = attempt {
                let matches =
                    fresh.target == currentAttempt.version
                    || (fresh.attemptId != nil && fresh.attemptId == currentAttempt.attemptId)
                let withinConfirmationWindow: Bool = {
                    let elapsed = now.timeIntervalSince(currentAttempt.began)
                    return elapsed >= 0 && elapsed < 30
                }()
                // Retry confirmation uses exact attemptId when both sides know it, falling back to
                // recoveryOfferId only for legacy hosts without attemptId, and ONLY during the 30s window.
                let freshAttemptId = fresh.attemptId?.trimmingCharacters(in: .whitespacesAndNewlines)
                let matchesAnsweredFailure: Bool
                if let answered = currentAttempt.answeredFailureId, let freshAttemptId, !freshAttemptId.isEmpty {
                    matchesAnsweredFailure = (freshAttemptId == answered)
                } else {
                    matchesAnsweredFailure =
                        currentAttempt.recoveryOfferId != nil && fresh.recoveryOffer == currentAttempt.recoveryOfferId
                }
                let isAnsweredRecovery = matchesAnsweredFailure && withinConfirmationWindow
                let lastFailureEndedAttempt: Bool = {
                    guard !freshIsRunning, let last = fresh.lastFailure else { return false }
                    let lastId = last.attemptId.trimmingCharacters(in: .whitespacesAndNewlines)
                    if let prior = currentAttempt.priorLastFailureId, !lastId.isEmpty, lastId == prior {
                        return false
                    }
                    if let answered = currentAttempt.answeredFailureId, !lastId.isEmpty, lastId == answered {
                        return !withinConfirmationWindow && last.target == currentAttempt.version
                    }
                    if let attemptId = currentAttempt.attemptId?.trimmingCharacters(in: .whitespacesAndNewlines),
                        !attemptId.isEmpty
                    {
                        return lastId == attemptId
                    }
                    return last.target == currentAttempt.version
                }()
                let hasEnded: Bool =
                    lastFailureEndedAttempt
                    || (!isAnsweredRecovery
                        && {
                            switch fresh.phase {
                            case .updated:
                                return fresh.current == currentAttempt.version && (fresh.target == nil || matches)
                            case .rolledBack:
                                return matches && fresh.current == currentAttempt.current
                            case .failed, .manual:
                                return matches
                            default:
                                return false
                            }
                        }())
                if hasEnded || (!freshIsRunning && isAttemptExpired(currentAttempt, at: now)) {
                    clearAttempt()
                } else {
                    if matches {
                        if !isAnsweredRecovery, let freshAttemptId = fresh.attemptId {
                            currentAttempt.attemptId = freshAttemptId
                        }
                        currentAttempt.lastStage = fresh.phase == .checking ? fresh.stage : nil
                        currentAttempt.lastProgress = fresh.progress
                        persistAttempt(currentAttempt)
                    }
                    if matches && freshIsRunning {
                        notice = nil
                    } else if matches && (isAnsweredRecovery || fresh.phase == .available)
                        && withinConfirmationWindow
                    {
                        notice = "Waiting for confirmation…"
                    } else {
                        notice = unconfirmed
                    }
                }
            }
            if unseenFailureKey != nil {
                completedCapsuleVersion = nil
            }
        case .unavailable where attempt.map { isAttemptExpired($0, at: now) } ?? true,
            .inactive where attempt.map { isAttemptExpired($0, at: now) } ?? true:
            hasLoaded = true
            lastContactAt = now
            clearAttempt()
            status = nil
            clearLostSince()
            silentFor = nil
            notice = nil
            if case .unavailable = reply { notice = "Check for updates in Life on your computer." }
        default:
            hasLoaded = true
            if let existing = lostSince {
                if now < existing { persistLostSince(now) }
            } else {
                persistLostSince(now)
            }
            let elapsed = max(0, now.timeIntervalSince(lostSince ?? now))
            silentFor = elapsed
            if elapsed < 15 {
                notice = "Restarting Life…"
                return 5
            }
            if elapsed < 90 {
                notice = "Waiting for Life to reconnect…"
                return 5
            }
            if elapsed < 600 {
                notice = "This is taking longer than usual"
                return 15
            }
            notice = "Your \(deviceLabel) isn’t answering"
            return 60
        }
        if let attempt {
            if (0..<600).contains(now.timeIntervalSince(attempt.began)) { return 5 }
            notice = unconfirmed
        }
        // One accepted on the computer has no attempt here; the computer rewrites its progress every five seconds.
        return isInProgress || isSettling ? 5 : 60
    }

    /// Updated and working, while the computer still watches it and could put the old version back.
    public var isSettling: Bool { status?.phase == .updated && status?.capabilities == [] }

    private var unconfirmed: String { "The update isn’t confirmed yet. Life keeps checking." }

    /// Passive status refresh (GET only, never queues a new feed check).
    public func refreshNow(for life: PairedLife, exchange: Exchange) async {
        guard !sending else { return }
        _ = await refresh(life, exchange: exchange)
    }

    /// Explicit owner-triggered check: posts `{ action: "check" }` when supported and waits up to 12s
    /// (covering Windows 5s pickup + feed lookup + publish) for a newer `lastCheckedAt` or offer change.
    public func checkNow(
        for life: PairedLife,
        pollAttempts: Int = 13,
        pollDelayNanoseconds: UInt64 = 1_000_000_000,
        exchange: Exchange
    ) async {
        guard !sending else { return }
        if pairing != life {
            _ = await refresh(life, exchange: exchange)
        }
        checkingNow = true
        lastCheckConfirmed = false
        manualCheckState = .checking
        defer { checkingNow = false }
        let beforeCheckedAt = status?.lastCheckedAt
        let beforeOffer = status?.offer
        var postedCheck = false
        if let shown = status, let decision = HostUpdate.Decision(status: shown, action: .check) {
            let reply = await send(decision, to: life.target, via: exchange)
            if case .received = reply { postedCheck = true }
        }
        if !postedCheck {
            _ = await refresh(life, exchange: exchange)
            manualCheckState = .unconfirmed
            return
        }
        for attemptIndex in 0..<max(1, pollAttempts) {
            if attemptIndex > 0, pollDelayNanoseconds > 0 {
                do { try await Task.sleep(nanoseconds: pollDelayNanoseconds) } catch {
                    manualCheckState = .unconfirmed
                    return
                }
            }
            _ = await refresh(life, exchange: exchange)
            let updatedCheckedAt = status?.lastCheckedAt
            if (updatedCheckedAt != nil && updatedCheckedAt != beforeCheckedAt) || status?.offer != beforeOffer {
                lastCheckConfirmed = true
                manualCheckState = .confirmed
                return
            }
        }
        manualCheckState = .unconfirmed
    }

    public func choose(
        _ action: HostUpdate.Action, status shown: HostUpdate, for life: PairedLife, at now: Date = Date(),
        exchange: Exchange
    )
        async
    {
        let allowed: Bool
        switch action {
        case .update, .later: allowed = canChoose
        case .skip: allowed = canChoose || (shown.recoveryOffer != nil && later == nil && !sending && attempt == nil)
        case .retry: allowed = shown.recoveryOffer != nil && later == nil && !sending && attempt == nil
        case .check: allowed = !sending
        case .cancel: allowed = !sending && HostUpdate.Decision(status: shown, action: .cancel) != nil
        }
        guard pairing == life, status == shown, allowed,
            let decision = HostUpdate.Decision(status: shown, action: action)
        else { return }
        let isTwoDevice: Bool
        if coordination == .computerFirst {
            isTwoDevice = true
        } else {
            isTwoDevice = false
        }
        sending = true
        revision += 1
        readSeq += 1
        appliedSeq = readSeq
        let began = revision
        if (action == .update || action == .retry), let version = shown.target {
            let trimmedAttemptId = shown.attemptId?.trimmingCharacters(in: .whitespacesAndNewlines)
            let answeredAttemptId =
                (action == .retry && trimmedAttemptId?.isEmpty == false) ? trimmedAttemptId : nil
            let trimmedPriorLastFailureId = shown.lastFailure?.attemptId.trimmingCharacters(in: .whitespacesAndNewlines)
            let priorLastFailureId =
                (action == .update && trimmedPriorLastFailureId?.isEmpty == false) ? trimmedPriorLastFailureId : nil
            let pending = Attempt(
                origin: life.origin, client: life.clientID, version: version, current: shown.current, began: now,
                attemptId: action == .retry ? nil : shown.attemptId,
                recoveryOfferId: action == .retry ? shown.recoveryOffer : nil,
                answeredFailureId: answeredAttemptId,
                priorLastFailureId: priorLastFailureId,
                coordinatedTwoDevice: isTwoDevice)
            persistAttempt(pending)
        }
        let reply = await send(decision, to: life.target, via: exchange)
        guard revision == began, pairing == life else { return }
        sending = false
        revision += 1
        readSeq += 1
        appliedSeq = readSeq
        switch reply {
        case .received:
            if action == .cancel {
                clearAttempt()
                notice = "Stopping the update…"
            } else if (action == .later || action == .skip), let offer = shown.offer ?? shown.recoveryOffer {
                later = (offer, now.addingTimeInterval(30))
                onOfferCleared?()
                notice = "Saving your choice…"
            } else {
                onOfferCleared?()
                notice = action == .update || action == .retry ? "Starting the update…" : "Saving your choice…"
            }
        case .stale, .unavailable:
            clearAttempt()
            status = nil
            notice = "This update is no longer available. Checking again…"
        default:
            persistLostSince(now)
            silentFor = 0
            notice = "Waiting for Life to reconnect…"
        }
    }

    private func send(_ decision: HostUpdate.Decision?, to target: PairingTarget, via exchange: Exchange) async
        -> HostUpdate.Response?
    {
        do {
            return try await exchange(target, decision)
        } catch {
            return nil
        }
    }
}
