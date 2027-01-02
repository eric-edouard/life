import Wire

/// Optional visual metadata for an integration, sent over the wire so clients can render built-in or plugin sources.
public struct IntegrationAppearance: Codable, Equatable, Hashable, Sendable {
    public enum Accent: Codable, Equatable, Hashable, Sendable {
        case solid(String)
        case pair(light: String, dark: String)

        private enum CodingKeys: String, CodingKey { case dark, light }

        public init(from decoder: any Decoder) throws {
            do {
                let single = try decoder.singleValueContainer()
                self = .solid(try single.decode(String.self))
                return
            } catch {
                // Fall through to keyed light/dark accent pair.
            }
            let container = try decoder.container(keyedBy: CodingKeys.self)
            self = .pair(
                light: try container.decode(String.self, forKey: .light),
                dark: try container.decode(String.self, forKey: .dark)
            )
        }

        public func encode(to encoder: any Encoder) throws {
            switch self {
            case .solid(let hex):
                var container = encoder.singleValueContainer()
                try container.encode(hex)
            case .pair(let light, let dark):
                var container = encoder.container(keyedBy: CodingKeys.self)
                try container.encode(light, forKey: .light)
                try container.encode(dark, forKey: .dark)
            }
        }
    }

    public let accent: Accent?
    public let symbol: String?
    public let path: String?
    public let iconPaths: [String]?

    public init(accent: Accent? = nil, symbol: String? = nil, path: String? = nil, iconPaths: [String]? = nil) {
        self.accent = accent
        self.symbol = symbol
        self.path = path
        self.iconPaths = iconPaths
    }
}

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

    /// What setting a messaging app up asks next, worked out on the computer: the phone combines no flags of its own.
    public enum Setup: String, UnknownTolerant, Sendable {
        case connected, finish, off, offered
        case needsKeys = "needs_keys"
        case signInAgain = "sign_in_again"
        case unknown
    }

    public struct Requirement: Decodable, Sendable, Equatable {
        /// Permission, sign-in, key, credits, install or device.
        public let kind: String
        /// Permission check, key name, repair URL, install/device name and sign-in provider, respectively.
        public let check, name, opens, what, with: String?
        /// Whether it is satisfied; older reads may omit completion.
        public let done: Bool?
        /// Life couldn't check it, so `done` proves nothing.
        public let isUnread: Bool?
        /// A key Life works without: missing, it blocks nothing.
        public let optional: Bool?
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
    /// `canAddFromPhone`: a messaging app the computer can add on his tap here, nothing being there yet.
    public let bridgeLinked, canAddFromPhone, canReconnectFromPhone, canRemove, isHiddenInSetup, isHomeserverMissing,
        needsSignIn, storeAbsent: Bool?
    public let howFarBack: HowFarBack?
    public let value: Value?
    public var appearance: IntegrationAppearance? = nil
    public let id, name, icon, privacy: String
    public let group: Group
    public let state: State
    /// Nil for anything but a messaging app, and for one this computer can't offer.
    public let setup: Setup?
    public let requirements: [Requirement]

    /// The network it is, for a messaging one (`network:<name>`); nil for anything else.
    public var network: String? { id.hasPrefix("network:") ? String(id.dropFirst("network:".count)) : nil }

    /// Confirmed missing: a check that couldn't be read proves no refusal.
    public var needsFullDiskAccess: Bool {
        requirements.contains {
            $0.kind == "permission" && $0.check == "full_disk_access" && $0.done == false && $0.isUnread != true
        }
    }

    /// Life couldn't check it, so neither a refusal nor a grant may be claimed.
    public var isFullDiskAccessUnread: Bool {
        requirements.contains { $0.kind == "permission" && $0.check == "full_disk_access" && $0.isUnread == true }
    }

    /// Full Disk Access is what stops it. A library that isn't there can't be read with any permission.
    public var isStoppedByAccess: Bool { needsFullDiskAccess && storeAbsent != true }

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

    /// An added network may have no chats yet. Its sign-in is independent of the chat list.
    public var phoneSignIns: [Integration] {
        messaging.filter {
            $0.canReconnectFromPhone == true && $0.network != nil
        }
    }

    public func integration(_ id: String) -> Integration? { all.first { $0.id == id } }

    /// A messaging network's own, by its source: a bridged one is `network:<name>`, iMessage `source:imessage`.
    public func integration(ofNetwork source: String) -> Integration? {
        integration("network:\(source)") ?? integration("source:\(source)")
    }
}
