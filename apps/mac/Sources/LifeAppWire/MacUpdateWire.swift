import Foundation

/// Measurable progress reported inside `UpdateStatus` (real bytes or real migration steps only).
public struct UpdateProgress: Codable, Equatable, Sendable {
    public let completed: Int
    public let total: Int?
    public let unit: String

    public init(completed: Int, total: Int? = nil, unit: String) {
        self.completed = completed
        self.total = total
        self.unit = unit
    }
}

/// Status written by Life.app for the gateway and remote update UI.
public struct UpdateStatus: Codable, Sendable {
    public var platform = "mac"
    public var current: String
    public var phase = "current"
    public var target: String?
    public var notes: String?
    public var offerId: String?
    public var deferred: Bool?
    public var attemptId: String?
    public var stage: String?
    public var startedAt: Int64?
    public var stageAt: Int64?
    public var progress: UpdateProgress?
    public var reason: String?
    public var requiredBytes: Int64?
    public var dataState: String?
    public var capabilities: [String]? = ["check"]
    public var recoveryOfferId: String?
    public var lastCheckedAt: Int64?
    /// The offered version is on this Mac already, checked: installing it downloads nothing.
    public var downloaded: Bool?
    public var at: Int64 = 0

    public init(
        platform: String = "mac",
        current: String,
        phase: String = "current",
        target: String? = nil,
        notes: String? = nil,
        offerId: String? = nil,
        deferred: Bool? = nil,
        attemptId: String? = nil,
        stage: String? = nil,
        startedAt: Int64? = nil,
        stageAt: Int64? = nil,
        progress: UpdateProgress? = nil,
        reason: String? = nil,
        requiredBytes: Int64? = nil,
        dataState: String? = nil,
        capabilities: [String]? = ["check"],
        recoveryOfferId: String? = nil,
        lastCheckedAt: Int64? = nil,
        at: Int64 = 0
    ) {
        self.platform = platform
        self.current = current
        self.phase = phase
        self.target = target
        self.notes = notes
        self.offerId = offerId
        self.deferred = deferred
        self.attemptId = attemptId
        self.stage = stage
        self.startedAt = startedAt
        self.stageAt = stageAt
        self.progress = progress
        self.reason = reason
        self.requiredBytes = requiredBytes
        self.dataState = dataState
        self.capabilities = capabilities
        self.recoveryOfferId = recoveryOfferId
        self.lastCheckedAt = lastCheckedAt
        self.at = at
    }
}

/// Remote update offer answer written by the gateway for Life.app.
public struct Decision: Codable, Sendable {
    public enum Action: String, Codable, Sendable { case update, later, skip, retry, cancel }

    public let offerId: String?
    public let recoveryOfferId: String?
    public let attemptId: String?
    public let action: Action
    public let at: Int64

    public init(offerId: String, action: Action, at: Int64) {
        self.offerId = offerId
        self.recoveryOfferId = nil
        self.attemptId = nil
        self.action = action
        self.at = at
    }

    public init(recoveryOfferId: String, action: Action, at: Int64) {
        self.offerId = nil
        self.recoveryOfferId = recoveryOfferId
        self.attemptId = nil
        self.action = action
        self.at = at
    }

    public init(attemptId: String, action: Action = .cancel, at: Int64) {
        self.offerId = nil
        self.recoveryOfferId = nil
        self.attemptId = attemptId
        self.action = action
        self.at = at
    }
}

/// Live worker heartbeat recorded for Mac update recovery validation.
public struct Health: Codable, Equatable, Sendable {
    public let attempt: UUID
    public let version: String
    public let pid: Int32
    public let gateway: Int32
    public let workers: [Int32]
    public let started: Int64
    public var at: Int64

    public init(
        attempt: UUID,
        version: String,
        pid: Int32,
        gateway: Int32,
        workers: [Int32],
        started: Int64,
        at: Int64
    ) {
        self.attempt = attempt
        self.version = version
        self.pid = pid
        self.gateway = gateway
        self.workers = workers
        self.started = started
        self.at = at
    }
}

/// Gateway serving heartbeat read by MacRecovery to verify the updated app is live.
public struct Serving: Codable, Sendable {
    public let pid: Int32
    public let at: Int64

    public init(pid: Int32, at: Int64) {
        self.pid = pid
        self.at = at
    }
}

/// Migration admission progress written by the host startup coordinator and read by MacRecovery.
public struct MigrationProgress: Codable, Equatable, Sendable {
    public let attempt: UUID
    public let version: String
    public let stage: String
    public let requestWriteBoundary: Bool
    public let step: Int?
    public let total: Int?
    public let at: Int64
    public let error: String?

    public init(
        attempt: UUID,
        version: String,
        stage: String,
        requestWriteBoundary: Bool = false,
        step: Int? = nil,
        total: Int? = nil,
        at: Int64,
        error: String? = nil
    ) {
        self.attempt = attempt
        self.version = version
        self.stage = stage
        self.requestWriteBoundary = requestWriteBoundary
        self.step = step
        self.total = total
        self.at = at
        self.error = error
    }
}

/// The release that failed here, kept once its parked record is cleared (`clearParkedUpdate`, the server's).
public struct RefusedRelease: Codable, Sendable {
    public let old: String
    public let target: String
}

/// Durable record of the last terminal update failure, kept idempotently across restarts and newer offers.
public struct LastFailure: Codable, Equatable, Sendable {
    public let attemptId: String
    public let phase: String
    public let target: String?
    public let reason: String?
    public let dataState: String?
    public let at: Int64
    public var cleared: Bool?

    public init(
        attemptId: String,
        phase: String,
        target: String? = nil,
        reason: String? = nil,
        dataState: String? = nil,
        at: Int64,
        cleared: Bool? = nil
    ) {
        self.attemptId = attemptId
        self.phase = phase
        self.target = target
        self.reason = reason
        self.dataState = dataState
        self.at = at
        self.cleared = cleared
    }
}

/// Persisted Mac update recovery transaction journal shared by LifeApp and LifeRecovery.
public struct Transaction: Codable, Sendable {
    public enum Phase: String, Sendable {
        case prepared, installing, preflight, migrating, validating, restoring, restored, restarting, failed, updated,
            rolledBack, manual, repairNeeded

        public var terminal: Bool { [.failed, .updated, .rolledBack, .manual, .repairNeeded].contains(self) }
    }

    public let id: UUID
    public let old: String
    public let target: String
    public let shape: String
    public let targetShape: String?
    public let recoveryProtocol: Int?
    public let started: Int64
    public var phase: Phase = .prepared
    public var since: Int64
    public var writeBoundaryAt: Int64?
    public var migrationStep: Int?
    public var migrationTotal: Int?
    public var migrationHeartbeatAt: Int64?

    public var effectiveTargetShape: String { targetShape ?? shape }
    public var hasCrossedWriteBoundary: Bool { writeBoundaryAt != nil || phase == .migrating || phase == .repairNeeded }

    public init(
        id: UUID,
        old: String,
        target: String,
        shape: String,
        targetShape: String? = nil,
        recoveryProtocol: Int? = nil,
        started: Int64,
        phase: Phase = .prepared,
        since: Int64,
        writeBoundaryAt: Int64? = nil,
        migrationStep: Int? = nil,
        migrationTotal: Int? = nil,
        migrationHeartbeatAt: Int64? = nil
    ) {
        self.id = id
        self.old = old
        self.target = target
        self.shape = shape
        self.targetShape = targetShape
        self.recoveryProtocol = recoveryProtocol
        self.started = started
        self.phase = phase
        self.since = since
        self.writeBoundaryAt = writeBoundaryAt
        self.migrationStep = migrationStep
        self.migrationTotal = migrationTotal
        self.migrationHeartbeatAt = migrationHeartbeatAt
    }
}

extension Transaction.Phase: Codable {
    public init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        guard let value = Self(rawValue: raw) else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: raw))
        }
        self = value
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}
