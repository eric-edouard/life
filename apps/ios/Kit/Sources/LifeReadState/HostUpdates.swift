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

    private struct Attempt: Codable {
        let origin: URL
        let client: String?
        let version: String
        let current: String
        let began: Date
        var attemptId: String?
        var lastStage: String?
        var lastProgress: HostUpdate.Progress?
    }

    private let defaults: UserDefaults
    private let key = "life.hostUpdateAttempt"
    private var pairing: PairedLife?
    private var attempt: Attempt?
    private var showSuccess = false
    private var visitedCompletedVersion: String?
    private var lostSince: Date?
    private var later: (offer: String, until: Date)?
    public private(set) var lastContactAt: Date?
    public private(set) var handoffOpenedAt: Date?
    public private(set) var handoffExpectedBuild: String?
    public private(set) var phone: PhoneVersionFit?
    public private(set) var status: HostUpdate?
    public private(set) var notice: String?
    public private(set) var sending = false
    public private(set) var checkingNow = false
    public private(set) var revision = 0

    public init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    public func reset() {
        revision += 1
        showSuccess = false
        visitedCompletedVersion = nil
        pairing = nil
        phone = nil
        status = nil
        notice = nil
        lostSince = nil
        lastContactAt = nil
        handoffOpenedAt = nil
        handoffExpectedBuild = nil
        later = nil
        sending = false
        checkingNow = false
        clearAttempt()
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

    public var expected: String? { attempt?.version }
    public var lastVersion: String? { status?.current ?? attempt?.current }
    public var lastKnownStage: String? { status?.stage ?? attempt?.lastStage }
    public var lastKnownProgress: HostUpdate.Progress? { status?.progress ?? attempt?.lastProgress }
    public var deviceLabel: String { status?.platform == .windows ? "PC" : "Mac" }

    public var canChoose: Bool {
        status?.offer != nil && later == nil && !sending && lostSince == nil && attempt == nil
    }

    public var isInProgress: Bool {
        if attempt != nil || sending { return true }
        guard let status else { return false }
        return [.downloading, .waiting, .installing, .checking].contains(status.phase)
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

    public var coordination: UpdateCoordination {
        UpdateCoordination.resolve(
            phone: phone,
            hostStatus: status,
            hasComputerUpdate: hasComputerUpdateAvailable || canChoose
        )
    }

    /// Badge discipline: 1 when any decision or genuine recovery action is required (even if both devices need updating),
    /// 0 while active progress is running (downloading, restarting, migrating, verifying, waiting).
    public var inboxWaitingCount: Int {
        if isInProgress { return 0 }
        let computerNeedsAction =
            lostSince == nil && ((showsComputerInInbox && canChoose) || needsRecoveryAttention)
        let phoneNeedsAction = phone?.advice != nil
        return (computerNeedsAction || phoneNeedsAction) ? 1 : 0
    }

    public var showsInInbox: Bool { phone?.advice != nil || showsComputerInInbox }

    public var showsComputerInInbox: Bool {
        if attempt != nil || sending { return true }
        guard let status else { return false }
        switch status.phase {
        case .current: return false
        case .updated: return showSuccess && visitedCompletedVersion != status.current
        case .available, .desktop: return status.deferred != true && (later == nil || status.offer != later?.offer)
        default: return true
        }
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
        if status?.phase == .updated || status?.phase == .current || phone?.isKnown == true {
            return "Up to date"
        }
        return "Check"
    }

    /// Quietly clears the Inbox completion notice after the owner visits the confirmation screen.
    public func markCompletedVisited() {
        if let current = status?.current, status?.phase == .updated {
            visitedCompletedVersion = current
            showSuccess = false
        }
    }

    /// Records handoff to TestFlight / App Store (never claiming completion until return verifies the installed build).
    public func markPhoneHandoffOpened(expectedBuild: String?, at now: Date = Date()) {
        handoffOpenedAt = now
        handoffExpectedBuild = expectedBuild
    }

    public func phoneHandoffUnfinished(installedBuild: String?) -> Bool {
        guard handoffOpenedAt != nil else { return false }
        if let expected = handoffExpectedBuild, let installedBuild {
            return installedBuild.compare(expected, options: .numeric) == .orderedAscending
        }
        return phone?.advice == .updatePhone || phone?.advice != nil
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

    @discardableResult
    public func refresh(_ life: PairedLife, at now: Date = Date(), exchange: Exchange) async -> Int {
        guard !Task.isCancelled, !sending else { return 60 }
        if pairing != life {
            if pairing != nil { reset() }
            pairing = life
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
        }
        let began = revision
        let reply = await send(nil, to: life.target, via: exchange)
        guard !Task.isCancelled, began == revision, pairing == life else { return 60 }
        switch reply {
        case .status(_, let check), .inactive(let check): phone = check
        default: phone = nil
        }
        switch reply {
        case .status(let fresh, _):
            lastContactAt = now
            lostSince = nil
            notice = nil
            checkingNow = false
            showSuccess = fresh.phase == .updated && attempt?.version == fresh.current
            status = fresh
            if let later {
                if fresh.deferred != true, fresh.offer == later.offer, now < later.until {
                    notice = "Checking reminder…"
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
                if matches {
                    if fresh.attemptId != nil { currentAttempt.attemptId = fresh.attemptId }
                    if fresh.stage != nil { currentAttempt.lastStage = fresh.stage }
                    if fresh.progress != nil { currentAttempt.lastProgress = fresh.progress }
                    persistAttempt(currentAttempt)
                }
                switch fresh.phase {
                case .updated where fresh.current == currentAttempt.version && (fresh.target == nil || matches),
                    .rolledBack where matches && fresh.current == currentAttempt.current,
                    .failed where matches, .manual where matches:
                    clearAttempt()
                case .available where matches && now.timeIntervalSince(currentAttempt.began) < 30:
                    notice = "Waiting for confirmation…"
                case .downloading, .waiting, .installing, .checking:
                    if !matches { notice = unconfirmed }
                default:
                    notice = unconfirmed
                }
            }
        case .unavailable where attempt == nil, .inactive where attempt == nil:
            lastContactAt = now
            status = nil
            lostSince = nil
            notice = nil
            checkingNow = false
            if case .unavailable = reply { notice = "Check for updates in Life on your computer." }
        default:
            checkingNow = false
            if lostSince == nil { lostSince = now }
            let elapsed = now.timeIntervalSince(lostSince ?? now)
            if elapsed < 15 {
                notice = "Restarting Life…"
                return 5
            }
            if elapsed < 90 {
                notice = "Waiting for Life to reconnect…"
                return 5
            }
            if elapsed < 600 {
                notice = "This is taking a little longer"
                return 15
            }
            notice = "We haven’t heard from your \(deviceLabel) yet"
            return 60
        }
        if let attempt {
            if (0..<600).contains(now.timeIntervalSince(attempt.began)) { return 5 }
            notice = unconfirmed
        }
        return 60
    }

    private var unconfirmed: String { "We can’t confirm the update yet. We’ll keep checking." }

    public func checkNow(for life: PairedLife, exchange: Exchange) async {
        guard pairing == life, !sending else { return }
        checkingNow = true
        if let shown = status, let decision = HostUpdate.Decision(status: shown, action: .check) {
            _ = await send(decision, to: life.target, via: exchange)
        }
        _ = await refresh(life, exchange: exchange)
        checkingNow = false
    }

    public func choose(_ action: HostUpdate.Action, status shown: HostUpdate, for life: PairedLife, exchange: Exchange)
        async
    {
        let allowed: Bool
        switch action {
        case .update, .later: allowed = canChoose
        case .skip: allowed = canChoose || (shown.recoveryOffer != nil && !sending && attempt == nil)
        case .retry: allowed = shown.recoveryOffer != nil && !sending && attempt == nil
        case .check: allowed = !sending
        }
        guard pairing == life, status == shown, allowed,
            let decision = HostUpdate.Decision(status: shown, action: action)
        else { return }
        sending = true
        revision += 1
        let began = revision
        if (action == .update || action == .retry), let version = shown.target {
            let pending = Attempt(
                origin: life.origin, client: life.clientID, version: version, current: shown.current, began: Date(),
                attemptId: shown.attemptId)
            persistAttempt(pending)
        }
        let reply = await send(decision, to: life.target, via: exchange)
        guard revision == began, pairing == life else { return }
        sending = false
        revision += 1
        switch reply {
        case .received:
            if (action == .later || action == .skip), let offer = shown.offer {
                later = (offer, Date().addingTimeInterval(30))
            }
            notice = action == .update || action == .retry ? "Starting the update…" : "Request received. Checking Life…"
        case .stale, .unavailable:
            clearAttempt()
            status = nil
            notice = "Offer unavailable. Checking Life…"
        default:
            lostSince = Date()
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
