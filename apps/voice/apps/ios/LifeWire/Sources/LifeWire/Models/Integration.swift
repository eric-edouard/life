import Wire

/// One thing he can turn on and where it stands (`read_integrations`): a source, a messaging network, the AI, a
/// permission, the pendant. The onboarding reads it for what he still has to answer.
public struct Integration: Decodable, Sendable, Equatable, Identifiable {
    public enum Group: String, UnknownTolerant, Sendable {
        case ai, voice, sources, messaging
        case unknown
    }

    public enum State: String, UnknownTolerant, Sendable {
        case off
        case waitingOnUser = "waiting_on_user"
        case connecting, working, broken
        case unknown
    }

    /// One thing it needs from him, and whether it has it now.
    public struct Requirement: Decodable, Sendable, Equatable {
        /// Permission, sign-in, key, credits, install or device.
        public let kind: String
        /// Permission check, key name, repair URL, install/device name and sign-in provider, respectively.
        public let check, name, opens, what, with: String?
        /// Whether it is satisfied; older reads may omit completion.
        public let done: Bool?
    }

    /// The offered history ranges and the selected starting day.
    public struct HowFarBack: Decodable, Sendable, Equatable {
        /// The history ranges the server offers, in display order.
        public let choices: [Choice]
        /// The starting day already selected.
        public let picked: String?

        public struct Choice: Decodable, Sendable, Equatable, Identifiable {
            /// The starting day and the range's shown words.
            public let from, label: String
            /// Estimated processing time in hours.
            public let hours: Double
            /// Whether Life recommends this range.
            public let pick: Bool?
            /// Estimated API cost, absent on a subscription.
            public let usd: Double?
            public var id: String { from }
        }
    }

    public struct Value: Decodable, Sendable, Equatable {
        public let answer, ask: String
    }

    public let backfill, holds, why: String?
    public let bridgeLinked, isHiddenInSetup, needsSignIn: Bool?
    public let howFarBack: HowFarBack?
    public let value: Value?
    public let id, name, icon, privacy: String
    public let group: Group
    public let state: State
    public let requirements: [Requirement]

    /// The network it is, for a messaging one (`network:<name>`); nil for anything else.
    public var network: String? { id.hasPrefix("network:") ? String(id.dropFirst("network:".count)) : nil }

    public var isWorking: Bool { state == .connecting || state == .working }
}

/// Life's answer to `read_integrations`: every integration, the bare array itself.
public struct IntegrationList: Decodable, Sendable, Equatable, ParsedRead, NamesParties {
    public let all: [Integration]

    public init(from decoder: any Decoder) throws {
        all = try decoder.singleValueContainer().decode([Integration].self)
    }

    public var parties: [Party] { [] }

    /// What he can connect for messaging, in Life's order.
    public var messaging: [Integration] { all.filter { $0.group == .messaging } }

    public func integration(_ id: String) -> Integration? { all.first { $0.id == id } }
}
