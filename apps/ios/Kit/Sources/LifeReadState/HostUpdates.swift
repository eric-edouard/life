import Foundation
import LifeTransport
import LifeWire
import Observation

/// Only a version expectation survives launch. There is no stored command to replay.
@preconcurrency @MainActor @Observable
public final class HostUpdates {
    public typealias Exchange = @Sendable (PairingTarget, HostUpdate.Decision?) async throws -> HostUpdate.Response
    private struct Attempt: Codable {
        let origin: URL
        let client: String?
        let version: String
        let current: String
        let began: Date
    }

    private let defaults: UserDefaults
    private let key = "life.hostUpdateAttempt"
    private var pairing: PairedLife?
    private var attempt: Attempt?
    private var showSuccess = false
    private var lostSince: Date?
    private var later: (offer: String, until: Date)?
    public private(set) var phone: PhoneCompatibility?
    public private(set) var status: HostUpdate?
    public private(set) var notice: String?
    public private(set) var sending = false
    public private(set) var revision = 0

    public init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    public func reset() {
        revision += 1
        showSuccess = false
        pairing = nil
        phone = nil
        status = nil
        notice = nil
        lostSince = nil
        later = nil
        sending = false
        clearAttempt()
    }

    private func clearAttempt() {
        attempt = nil
        defaults.removeObject(forKey: key)
    }

    public var expected: String? { attempt?.version }
    public var lastVersion: String? { status?.current ?? attempt?.current }
    public var canChoose: Bool {
        status?.offer != nil && later == nil && !sending && lostSince == nil && attempt == nil
    }
    public var inboxWaitingCount: Int {
        let computer = showsComputerInInbox && canChoose ? 1 : 0
        switch phone?.advice {
        case .updateComputer: return 1
        case .updatePhone, .newerBuild: return computer + 1
        case nil: return computer
        }
    }

    public var showsInInbox: Bool { phone?.advice != nil || showsComputerInInbox }
    public var showsComputerInInbox: Bool {
        if attempt != nil || sending { return true }
        guard let status else { return false }
        switch status.phase {
        case .current: return false
        case .updated: return showSuccess
        case .available, .desktop: return status.deferred != true && (later == nil || status.offer != later?.offer)
        default: return true
        }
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

    func refresh(_ life: PairedLife, at now: Date = Date(), exchange: Exchange) async -> Int {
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
            lostSince = nil
            notice = nil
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
            if let attempt {
                let matches = fresh.target == attempt.version
                switch fresh.phase {
                case .updated where fresh.current == attempt.version && (fresh.target == nil || matches),
                    .rolledBack where matches && fresh.current == attempt.current,
                    .failed where matches, .manual where matches:
                    clearAttempt()
                case .available where matches && now.timeIntervalSince(attempt.began) < 30:
                    notice = "Waiting for confirmation…"
                case .downloading, .waiting, .installing, .checking:
                    if !matches { notice = unconfirmed }
                default:
                    notice = unconfirmed
                }
            }
        case .unavailable where attempt == nil, .inactive where attempt == nil:
            status = nil
            lostSince = nil
            notice = nil
            if case .unavailable = reply { notice = "Check for updates in Life on your computer." }
        default:
            if lostSince == nil { lostSince = now }
            let elapsed = now.timeIntervalSince(lostSince ?? now)
            notice = elapsed < 90 ? "Reconnecting to Life…" : "Open Life on your computer and check its version."
            return elapsed < 90 ? 5 : 60
        }
        if let attempt {
            if (0..<600).contains(now.timeIntervalSince(attempt.began)) { return 5 }
            notice = unconfirmed
        }
        return 60
    }

    private var unconfirmed: String { "Update unconfirmed. Check Life on your computer." }

    public func choose(_ action: HostUpdate.Action, status shown: HostUpdate, for life: PairedLife, exchange: Exchange)
        async
    {
        guard pairing == life, status == shown, canChoose, let version = shown.target,
            let decision = HostUpdate.Decision(status: shown, action: action)
        else { return }
        sending = true
        revision += 1
        let began = revision
        if action == .update {
            let pending = Attempt(
                origin: life.origin, client: life.clientID, version: version, current: shown.current, began: Date())
            attempt = pending
            do {
                defaults.set(try JSONEncoder().encode(pending), forKey: key)
            } catch {
                defaults.removeObject(forKey: key)
            }
        }
        let reply = await send(decision, to: life.target, via: exchange)
        guard revision == began, pairing == life else { return }
        sending = false
        revision += 1
        switch reply {
        case .received:
            if action == .later, let offer = shown.offer { later = (offer, Date().addingTimeInterval(30)) }
            notice = "Request received. Checking Life…"
        case .stale, .unavailable:
            clearAttempt()
            status = nil
            notice = "Offer unavailable. Checking Life…"
        default:
            lostSince = Date()
            notice = "Reconnecting to Life…"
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
