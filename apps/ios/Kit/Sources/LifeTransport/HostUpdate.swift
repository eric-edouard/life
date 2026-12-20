import Foundation
import LifeWire

public struct HostUpdate: Decodable, Sendable, Equatable {
    public enum Phase: String, Sendable {
        case current, available, desktop, downloading, waiting, installing, checking, updated, rolledBack, failed,
            manual
    }
    public enum Platform: String, Decodable, Sendable { case mac, windows }
    public let platform: Platform
    public let current: String
    public let phase: Phase
    public let target: String?
    public let notes: String?
    public let deferred: Bool?
    private let offerId: String?

    public var offer: String? {
        guard phase == .available, let target, !target.isEmpty, target != current,
            let offerId,
            offerId.wholeMatch(of: /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/) != nil
        else { return nil }
        return offerId
    }

    public enum Action: String, Encodable, Sendable { case update, later }
    public struct Decision: Encodable, Sendable {
        let offerId: String
        let action: Action

        public init?(status: HostUpdate, action: Action) {
            guard let offer = status.offer else { return nil }
            offerId = offer
            self.action = action
        }
    }

    public enum Response: Sendable {
        case status(HostUpdate, PhoneCompatibility? = nil)
        case inactive(PhoneCompatibility? = nil), unavailable, received, stale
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
