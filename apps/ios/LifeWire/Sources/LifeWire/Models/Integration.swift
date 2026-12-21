import Wire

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

    public struct Requirement: Decodable, Sendable, Equatable {
        /// Permission, sign-in, key, credits, install or device.
        public let kind: String
        /// Permission check, key name, repair URL, install/device name and sign-in provider, respectively.
        public let check, name, opens, what, with: String?
        /// Whether it is satisfied; older reads may omit completion.
        public let done: Bool?
    }

    public struct HowFarBack: Decodable, Sendable, Equatable {
        public struct Choice: Decodable, Sendable, Equatable, Identifiable {
            /// The starting day and the range's shown words.
            public let from, label: String
            public let hours: Double
            /// Whether Life recommends this range.
            public let pick: Bool?
            /// Estimated API cost, absent on a subscription.
            public let usd: Double?
            public var id: String { from }
        }

        /// The history ranges the server offers, in display order.
        public let choices: [Choice]
        public let picked: String?
    }

    public struct Value: Decodable, Sendable, Equatable {
        public let answer, ask: String
    }

    public let backfill, holds, why: String?
    /// The source it reads, Life's name for it (`memory.hiddenSources` names it); nil for the AI and payments.
    public let source: String?
    public let bridgeLinked, canReconnectFromPhone, isHiddenInSetup, isHomeserverMissing, needsSignIn,
        storeAbsent: Bool?
    public let howFarBack: HowFarBack?
    public let value: Value?
    public let id, name, icon, privacy: String
    public let group: Group
    public let state: State
    public let requirements: [Requirement]

    /// The network it is, for a messaging one (`network:<name>`); nil for anything else.
    public var network: String? { id.hasPrefix("network:") ? String(id.dropFirst("network:".count)) : nil }

    /// Reading the native store is independent of signing in for sending.
    public var needsFullDiskAccess: Bool {
        requirements.contains { $0.kind == "permission" && $0.check == "full_disk_access" && $0.done == false }
    }

    public var isWorkingOrConnecting: Bool { state == .connecting || state == .working }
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

    /// An added network may have no chats yet. Its sign-in is independent of the chat list, except when WhatsApp's local Mac store is broken or absent.
    public var phoneSignIns: [Integration] {
        messaging.filter {
            $0.canReconnectFromPhone == true && $0.network != nil
                && !($0.id == "network:whatsapp" && ($0.storeAbsent == true || $0.state == .broken))
        }
    }

    public func integration(_ id: String) -> Integration? { all.first { $0.id == id } }
}
