import Foundation
import LifeWire

public struct HostUpdate: Decodable, Sendable, Equatable {
    public enum Phase: String, Sendable {
        case current, available, desktop, downloading, waiting, installing, checking, updated, rolledBack, failed,
            manual
    }
    public enum Platform: String, Codable, Sendable { case mac, windows }

    public struct Progress: Codable, Sendable, Equatable {
        public enum Unit: String, Codable, Sendable { case bytes, steps }
        public let completed: Int
        public let total: Int?
        public let unit: Unit

        public init(completed: Int, total: Int? = nil, unit: Unit) {
            self.completed = completed
            self.total = total
            self.unit = unit
        }

        /// How far along, only when the computer said out of how much: never an invented measure.
        public var fraction: Double? {
            guard let total, total > 0 else { return nil }
            return min(max(Double(completed) / Double(total), 0), 1)
        }
    }

    public struct SatelliteHostComputer: Decodable, Sendable, Equatable {
        public let shape: String
        public let hasScreen: Bool?

        public init(shape: String, hasScreen: Bool? = nil) {
            self.shape = shape
            self.hasScreen = hasScreen
        }
    }

    public struct Satellite: Decodable, Sendable, Equatable {
        public let name: String
        public let hostComputer: SatelliteHostComputer?
        public let shape: String?
        public let state: String?
        public let version: String?
        public let updateState: String?
        public let availableVersion: String?

        public init(
            name: String,
            hostComputer: SatelliteHostComputer? = nil,
            shape: String? = nil,
            state: String? = nil,
            version: String? = nil,
            updateState: String? = nil,
            availableVersion: String? = nil
        ) {
            self.name = name
            self.hostComputer = hostComputer
            self.shape = shape
            self.state = state
            self.version = version
            self.updateState = updateState
            self.availableVersion = availableVersion
        }
    }

    public struct LastFailure: Decodable, Sendable, Equatable {
        public let attemptId: String
        public let phase: Phase
        public let target: String?
        public let reason: String?
        public let dataState: String?
        public let at: Int64

        public init(
            attemptId: String,
            phase: Phase,
            target: String? = nil,
            reason: String? = nil,
            dataState: String? = nil,
            at: Int64
        ) {
            self.attemptId = attemptId
            self.phase = phase
            self.target = target
            self.reason = reason
            self.dataState = dataState
            self.at = at
        }

        /// Stable failure identity: `attemptId` when non-empty, falling back to `phase|target` only when absent.
        public var failureIdentityKey: String? {
            guard [.failed, .rolledBack, .manual].contains(phase) else { return nil }
            let trimmed = attemptId.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty { return trimmed }
            return "\(phase.rawValue)|\(target ?? "")"
        }
    }

    public let platform: Platform
    public let current: String
    public let phase: Phase
    public let target: String?
    public let notes: String?
    public let deferred: Bool?
    public let attemptId: String?
    public let stage: String?
    public let startedAt: Int64?
    public let stageAt: Int64?
    public let progress: Progress?
    public let reason: String?
    public let requiredBytes: Int64?
    public let dataState: String?
    public let capabilities: [String]?
    public let lastCheckedAt: Int64?
    /// The offered version is on the computer already: installing it downloads nothing.
    public let downloaded: Bool?
    public let satellite: Satellite?
    public let lastFailure: LastFailure?
    private let offerId: String?
    private let recoveryOfferId: String?

    /// Stable failure identity for a terminal failure status: `attemptId` when non-empty, else `phase|target`.
    /// Never includes `recoveryOfferId` or `reason`.
    public var failureIdentityKey: String? {
        guard [.failed, .rolledBack, .manual].contains(phase) else { return nil }
        if let attemptId {
            let trimmed = attemptId.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty { return trimmed }
        }
        return "\(phase.rawValue)|\(target ?? "")"
    }

    private static func validUUID(_ raw: String?) -> String? {
        guard let raw,
            raw.wholeMatch(of: /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/) != nil
        else { return nil }
        return raw
    }

    public var offer: String? {
        guard phase == .available, let target, !target.isEmpty, target != current else { return nil }
        return Self.validUUID(offerId)
    }

    public var recoveryOffer: String? {
        guard [.failed, .rolledBack, .manual].contains(phase) else { return nil }
        return Self.validUUID(recoveryOfferId)
    }

    public func supports(_ capability: String) -> Bool {
        capabilities?.contains(capability) == true
    }

    public enum Action: String, Encodable, Sendable { case update, later, skip, retry, check, cancel }

    public struct Decision: Encodable, Sendable {
        let action: Action
        let offerId: String?
        let recoveryOfferId: String?
        let attemptId: String?

        public init?(status: HostUpdate, action: Action) {
            switch action {
            case .update, .later:
                guard let offer = status.offer else { return nil }
                self.action = action
                self.offerId = offer
                self.recoveryOfferId = nil
                self.attemptId = nil
            case .skip:
                guard status.supports("skip") else { return nil }
                if let offer = status.offer {
                    self.action = .skip
                    self.offerId = offer
                    self.recoveryOfferId = nil
                    self.attemptId = nil
                } else if let recovery = status.recoveryOffer {
                    self.action = .skip
                    self.offerId = nil
                    self.recoveryOfferId = recovery
                    self.attemptId = nil
                } else {
                    return nil
                }
            case .retry:
                guard status.supports("retry"), let recovery = status.recoveryOffer else { return nil }
                self.action = .retry
                self.offerId = nil
                self.recoveryOfferId = recovery
                self.attemptId = nil
            case .check:
                guard status.supports("check") else { return nil }
                self.action = .check
                self.offerId = nil
                self.recoveryOfferId = nil
                self.attemptId = nil
            case .cancel:
                guard status.supports("cancel"), [.waiting, .downloading].contains(status.phase),
                    let attemptId = HostUpdate.validUUID(status.attemptId)
                else { return nil }
                self.action = .cancel
                self.offerId = nil
                self.recoveryOfferId = nil
                self.attemptId = attemptId
            }
        }
    }

    public enum Response: Sendable {
        case status(HostUpdate, PhoneVersionFit? = nil, hostMovingSince: String? = nil)
        case inactive(PhoneVersionFit? = nil, hostMovingSince: String? = nil), unavailable, received, stale
    }
}

extension HostUpdate.Phase: Decodable {}

extension MCPLifeAPI {
    public func hostUpdate(for target: PairingTarget, decision: HostUpdate.Decision?) async throws
        -> HostUpdate.Response
    {
        try await client.hostUpdate(for: target, decision: decision)
    }
}
