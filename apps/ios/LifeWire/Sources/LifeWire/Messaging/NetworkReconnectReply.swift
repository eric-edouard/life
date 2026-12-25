import Foundation

/// Server answer to `reconnect_messaging_network`: connected (`done`), next step (`step`), or held wait (`waiting`).
public enum NetworkReconnectReply: Decodable, Equatable, Sendable, ParsedRead {
    /// Bridge finished linking for `network`.
    case done(network: String)
    /// Bridge wants the owner to answer or view `step`.
    case step(BridgeSignInStep)
    /// Bridge wait timed out for this poll; keep polling with the same step.
    case waiting(loginId: String, stepId: String)

    private struct WireReply: Decodable {
        let status: String
        let step: BridgeSignInStep?
        let loginId: String?
        let stepId: String?
        let network: String?
    }

    /// Canonical sign-in reply for `BridgeSignInMachine`.
    public var bridgeReply: BridgeSignInReply {
        switch self {
        case .done: .done
        case .step(let step): .step(step)
        case .waiting: .waiting
        }
    }

    /// Decodes the tagged union wire reply.
    public init(from decoder: any Decoder) throws {
        let wire: WireReply = try WireReply(from: decoder)
        switch (wire.status, wire.step, wire.loginId, wire.stepId, wire.network) {
        case let ("step", step?, _, _, _):
            self = .step(step)
        case let ("waiting", _, loginId?, stepId?, _):
            self = .waiting(loginId: loginId, stepId: stepId)
        case let ("done", _, _, _, network?):
            self = .done(network: network)
        default:
            throw DecodingError.dataCorrupted(
                .init(codingPath: decoder.codingPath, debugDescription: "Unknown reconnect reply: \(wire.status)")
            )
        }
    }
}
