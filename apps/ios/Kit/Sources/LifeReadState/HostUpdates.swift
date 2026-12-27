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

    private struct Attempt: Codable {
        let origin: URL
        let client: String?
        let version: String
        let current: String
        let began: Date
        var attemptId: String?
        var recoveryOfferId: String?
        var lastStage: String?
        var lastProgress: HostUpdate.Progress?
        var coordinatedTwoDevice: Bool?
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
    /// Notified whenever the paired computer responds to `GET /host-update` with its `Life-Host-Moving` header
    /// (non-nil while parked, nil when verified active). Never called on network outages.
    @ObservationIgnored public var onHostMovingStatus: (@MainActor (PairedLife, String?) -> Void)?
    /// Notified when an offered update starts, finishes, or is dismissed so the phone can withdraw delivered
    /// `hostUpdate.available` notifications locally.
    @ObservationIgnored public var onOfferCleared: (@MainActor () -> Void)?

    public init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    public func reset() {
        revision += 1
        showSuccess = false
        completedWasCoordinated = false
        completedCapsuleVersion = nil
        hasLoaded = false
        pairing = nil
        phone = nil
        status = nil
        notice = nil
        lostSince = nil
        silentFor = nil
        lastContactAt = nil
        later = nil
        sending = false
        checkingNow = false
        lastCheckConfirmed = false
        manualCheckState = .idle
        platform = nil
        defaults.removeObject(forKey: platformKey)
        clearAttempt()
        clearHandoff()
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
    }

    public func threadRowState(for target: String) -> ThreadRowState {
        if status?.current == target { return .settled }
        if isInProgress, expected == target || status?.target == target { return .running }
        if hasLoaded, status != nil || lostSince == nil {
            guard status?.target == target, !isPuttingOff, status?.deferred != true,
                status?.phase == .available || status?.phase == .desktop
            else { return .hidden }
            return .ready(canStart: canChoose)
        }
        return .ready(canStart: canChoose && status?.target == target)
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
        guard let status else { return false }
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
        let reply = await send(nil, to: life.target, via: exchange)
        guard !Task.isCancelled, began == revision, pairing == life else { return 60 }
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
            lostSince = nil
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
            if fresh.phase == .updated || fresh.deferred == true
                || [.downloading, .waiting, .installing, .checking].contains(fresh.phase)
            {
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
            // A lost receipt must not permanently hide a later, fresh offer. A new explicit tap is required.
            if let attempt, fresh.offer != nil, now.timeIntervalSince(attempt.began) >= 600 {
                clearAttempt()
            }
            if var currentAttempt = attempt {
                let matches =
                    fresh.target == currentAttempt.version
                    || (fresh.attemptId != nil && fresh.attemptId == currentAttempt.attemptId)
                // The Windows updater takes his Try again on its next heartbeat and keeps publishing the same failure until then.
                let isAnsweredRecovery =
                    currentAttempt.recoveryOfferId != nil && fresh.recoveryOffer == currentAttempt.recoveryOfferId
                if matches {
                    if fresh.attemptId != nil { currentAttempt.attemptId = fresh.attemptId }
                    currentAttempt.lastStage = fresh.phase == .checking ? fresh.stage : nil
                    currentAttempt.lastProgress = fresh.progress
                    persistAttempt(currentAttempt)
                }
                switch fresh.phase {
                case .updated where fresh.current == currentAttempt.version && (fresh.target == nil || matches):
                    clearAttempt()
                case .rolledBack where !isAnsweredRecovery && matches && fresh.current == currentAttempt.current,
                    .failed where !isAnsweredRecovery && matches,
                    .manual where !isAnsweredRecovery && matches:
                    clearAttempt()
                case .rolledBack where isAnsweredRecovery && now.timeIntervalSince(currentAttempt.began) < 30,
                    .failed where isAnsweredRecovery && now.timeIntervalSince(currentAttempt.began) < 30,
                    .manual where isAnsweredRecovery && now.timeIntervalSince(currentAttempt.began) < 30,
                    .available where matches && now.timeIntervalSince(currentAttempt.began) < 30:
                    notice = "Waiting for confirmation…"
                case .downloading, .waiting, .installing, .checking:
                    if !matches { notice = unconfirmed }
                default:
                    notice = unconfirmed
                }
            }
        case .unavailable where attempt == nil, .inactive where attempt == nil:
            hasLoaded = true
            lastContactAt = now
            status = nil
            lostSince = nil
            silentFor = nil
            notice = nil
            if case .unavailable = reply { notice = "Check for updates in Life on your computer." }
        default:
            hasLoaded = true
            if lostSince == nil { lostSince = now }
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
        return isInProgress ? 5 : 60
    }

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

    public func choose(_ action: HostUpdate.Action, status shown: HostUpdate, for life: PairedLife, exchange: Exchange)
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
        let began = revision
        if (action == .update || action == .retry), let version = shown.target {
            let pending = Attempt(
                origin: life.origin, client: life.clientID, version: version, current: shown.current, began: Date(),
                attemptId: shown.attemptId, recoveryOfferId: action == .retry ? shown.recoveryOffer : nil,
                coordinatedTwoDevice: isTwoDevice)
            persistAttempt(pending)
        }
        let reply = await send(decision, to: life.target, via: exchange)
        guard revision == began, pairing == life else { return }
        sending = false
        revision += 1
        switch reply {
        case .received:
            if action == .cancel {
                clearAttempt()
                notice = "Stopping the update…"
            } else if (action == .later || action == .skip), let offer = shown.offer ?? shown.recoveryOffer {
                later = (offer, Date().addingTimeInterval(30))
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
            lostSince = Date()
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
