import Foundation
import LifeWire
import Observation
import Wire

/// Persisted phone-side state while the paired computer is moving to a new computer.
/// Never inferred from a brief outage or timer: entered only on an explicit `hostMove.started` push
/// or an authenticated `Life-Host-Moving` signal from the parked host, and cleared once a replacement
/// host verifies through pairing or the original host verifies active again.
@preconcurrency @MainActor @Observable
public final class HostMoveState {
    public struct Record: Codable, Equatable, Sendable {
        public let origin: URL
        public let clientID: String?
        public let startedAt: Date
        public let lastConfirmedAt: Date?

        public init(origin: URL, clientID: String?, startedAt: Date, lastConfirmedAt: Date?) {
            self.origin = origin
            self.clientID = clientID
            self.startedAt = startedAt
            self.lastConfirmedAt = lastConfirmedAt
        }
    }

    private enum ActivePairing {
        case unpaired
        case paired(PairingTarget)
    }

    private let defaults: UserDefaults
    private let key = "life.hostMoveState"
    private var activePairing: ActivePairing = .unpaired
    public private(set) var record: Record?

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    public var isMoving: Bool { record != nil }
    public var startedAt: Date? { record?.startedAt }
    public var lastConfirmedAt: Date? { record?.lastConfirmedAt }

    /// Aligns persisted moving state with the currently active pairing.
    /// - Same pairing: restores persisted state across force-quit/relaunch/offline.
    /// - Different pairing (verified replacement) or nil (unpaired): clears moving state.
    public func syncPairing(origin: URL?, clientID: String?) {
        guard let origin else {
            activePairing = .unpaired
            clear()
            return
        }
        let target = PairingTarget(origin: origin, clientID: clientID)
        activePairing = .paired(target)
        if let saved = load() {
            if saved.origin == target.origin, saved.clientID == target.clientID {
                record = saved
            } else {
                clear()
            }
        } else {
            record = nil
        }
    }

    /// Marks the active pairing as moving (from `hostMove.started` push or `Life-Host-Moving` header).
    public func markMoving(
        for target: PairingTarget,
        parkedAt: Date? = nil,
        at now: Date = Date()
    ) {
        if case .paired(let activeTarget) = activePairing, activeTarget != target { return }
        activePairing = .paired(target)
        let existing =
            record ?? load().flatMap { $0.origin == target.origin && $0.clientID == target.clientID ? $0 : nil }
        let updated = Record(
            origin: target.origin,
            clientID: target.clientID,
            startedAt: existing?.startedAt ?? parkedAt ?? now,
            lastConfirmedAt: parkedAt ?? now
        )
        persist(updated)
    }

    /// Parses an ISO-8601 `Life-Host-Moving` header value when present, or clears moving state when the
    /// original host verified active again without the parked header.
    public func applyHostHeader(_ movingSince: String?, for target: PairingTarget, at now: Date = Date()) {
        if let movingSince, !movingSince.isEmpty {
            let parsed = Date(wire: movingSince)
            markMoving(for: target, parkedAt: parsed, at: now)
        } else {
            noteHostActive(for: target)
        }
    }

    /// Clears moving state when the original host verifies active again (move cancelled and resumed).
    public func noteHostActive(for target: PairingTarget) {
        guard let current = record ?? load(),
            current.origin == target.origin, current.clientID == target.clientID
        else { return }
        clear()
    }

    /// Persists moving state when a `hostMove.started` push arrives (background delivery or untapped foreground arrival).
    /// Returns `true` when the notification was a host-move push.
    @discardableResult
    public func handleNotification(
        userInfo: [AnyHashable: Any],
        for target: PairingTarget,
        at now: Date = Date()
    ) -> Bool {
        guard NotificationRoute(userInfo: userInfo) == .hostMove else { return false }
        markMoving(for: target, at: now)
        return true
    }

    /// Brief or prolonged outages never enter or clear moving state.
    public func noteOutage() {}

    public func clear() {
        record = nil
        defaults.removeObject(forKey: key)
    }

    public static let pausedMessage = "Ask Life is paused until you connect your new computer."

    public static let connectActionTitle = "Connect new computer"

    private func persist(_ value: Record) {
        record = value
        do {
            defaults.set(try JSONEncoder().encode(value), forKey: key)
        } catch {
            defaults.removeObject(forKey: key)
        }
    }

    private func load() -> Record? {
        guard let data = defaults.data(forKey: key) else { return nil }
        do {
            return try JSONDecoder().decode(Record.self, from: data)
        } catch {
            defaults.removeObject(forKey: key)
            return nil
        }
    }
}
