import Foundation
import Library

/// One thing he can turn on and where it stands (`read_integrations`): a source, a messaging network, the AI, a
/// permission, the pendant. The onboarding reads it for what he still has to answer.
public struct Integration: Decodable, Sendable, Equatable, Identifiable {
    /// What it is for, as Life groups it.
    public enum Group: String, UnknownTolerant, Sendable {
        case ai, voice, sources, messaging, phone
        case unknown
    }

    /// Where it stands now; `why` says in plain words when it waits on him or is broken.
    public enum State: String, UnknownTolerant, Sendable {
        case off
        case waitingOnUser = "waiting_on_user"
        case connecting, working, broken
        case unknown
    }

    /// One thing it needs from him, and whether it has it now.
    public struct Requirement: Decodable, Sendable, Equatable {
        public let kind: String
        public let with: String?
        public let done: Bool?
    }

    public let id: String
    public let group: Group
    public let name: String
    public let icon: String
    public let privacy: String
    public let state: State
    public let why: String?
    public let requirements: [Requirement]

    /// The network it is, for a messaging one (`network:<name>`); nil for anything else.
    public var network: String? { id.hasPrefix("network:") ? String(id.dropFirst("network:".count)) : nil }

    /// Whether he signs in to it from the phone, not on his Mac.
    public var isSignedInFromPhone: Bool {
        requirements.contains { $0.kind == "sign_in" && $0.with == "network" }
    }

    /// Whether it is up, or coming up.
    public var isOn: Bool { state == .connecting || state == .working }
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
