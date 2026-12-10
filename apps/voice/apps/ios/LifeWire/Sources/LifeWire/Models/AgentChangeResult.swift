import Foundation
import Wire

/// What `change_registered_agent` returns (`host/change-registered-agent.ts`): a start's stages and how it ended,
/// another change's `done` / `unconfirmed`.
public struct AgentChangeResult: Decodable, Sendable, Equatable {
    public enum State: String, UnknownTolerant, Sendable {
        case started, done, unconfirmed, asked
        case notStarted = "not_started"
        case unknown
    }

    public struct Stage: Decodable, Sendable, Equatable {
        public let stage: String
        public let at: Date?
        public let session: String?
        public let link: String?
    }

    public struct Failure: Decodable, Sendable, Equatable {
        public let stage: String
        public let reason: String
    }

    public let action: String
    public let state: State
    public let agent: String?
    /// The `hand_over` ask id returned when `state == .asked`, matched against `RegisteredAgent.runtimeSwitch?.ask`.
    public let move: String?
    /// The runtime the desk took for a start: the one he picked, else its default.
    public let runtime: String?
    public let stages: [Stage]?
    public let failed: Failure?
    /// A start that did not happen left nothing running.
    public let nothingRunning: Bool?
    public init(action: String, state: State, agent: String?, move: String? = nil) {
        (self.action, self.state, self.agent, self.move) = (action, state, agent, move)
        (runtime, stages, failed, nothingRunning) = (nil, nil, nil, nil)
    }

    public static func parsed(_ text: String) -> Self? {
        try? JSONDecoder.wire.decode(Self.self, from: Data(text.utf8))
    }
}
