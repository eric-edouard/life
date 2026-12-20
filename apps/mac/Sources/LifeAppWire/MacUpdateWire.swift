import Foundation

/// Status written by Life.app for the gateway and remote update UI.
public struct UpdateStatus: Codable, Sendable {
    public var platform = "mac"
    public var current: String
    public var phase = "current"
    public var target: String?
    public var notes: String?
    public var offerId: String?
    public var deferred: Bool?
    public var at: Int64 = 0

    public init(
        platform: String = "mac",
        current: String,
        phase: String = "current",
        target: String? = nil,
        notes: String? = nil,
        offerId: String? = nil,
        deferred: Bool? = nil,
        at: Int64 = 0
    ) {
        self.platform = platform
        self.current = current
        self.phase = phase
        self.target = target
        self.notes = notes
        self.offerId = offerId
        self.deferred = deferred
        self.at = at
    }
}

/// Remote update offer answer written by the gateway for Life.app.
public struct Decision: Codable, Sendable {
    public enum Action: String, Codable, Sendable { case update, later }

    public let offerId: String
    public let action: Action
    public let at: Int64

    public init(offerId: String, action: Action, at: Int64) {
        self.offerId = offerId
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

/// Persisted Mac update recovery transaction journal shared by LifeApp and LifeRecovery.
public struct Transaction: Codable, Sendable {
    public enum Phase: String, Sendable {
        case prepared, installing, validating, restoring, restored, restarting, failed, updated, rolledBack, manual

        public var terminal: Bool { [.failed, .updated, .rolledBack, .manual].contains(self) }
    }

    public let id: UUID
    public let old: String
    public let target: String
    public let shape: String
    public let started: Int64
    public var phase: Phase = .prepared
    public var since: Int64

    public init(
        id: UUID,
        old: String,
        target: String,
        shape: String,
        started: Int64,
        phase: Phase = .prepared,
        since: Int64
    ) {
        self.id = id
        self.old = old
        self.target = target
        self.shape = shape
        self.started = started
        self.phase = phase
        self.since = since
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
