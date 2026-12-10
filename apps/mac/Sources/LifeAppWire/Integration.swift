import Foundation

/// An integration as the gateway reads it (`apps/server/src/host/integrations.ts`, `/status/integrations`): what he
/// turned on, what it takes of him, and where it stands now. Every screen shows this one list.
public struct Integration: Decodable, Identifiable, Sendable {
    /// The backfill's line for a source: "reading 2019, about 3 hours left", or its paused import's.
    public let backfill: String?
    /// On a messaging integration: whether its bridge holds an active linked session (for WhatsApp, optional sending).
    public let bridgeLinked: Bool?
    /// The group setup's steps walk.
    public let group: Group
    /// What it holds, as one line: "48,000 messages since 2014".
    public let holds: String?
    /// The ranges it offers to read his history from, when it offers any.
    public let howFarBack: HowFarBack?
    /// The app whose own icon it wears, or the design's glyph (`imessage`, `claude`, `voice`…).
    public let icon: String
    public let id: String
    /// Setup never offers it (Gmail, Apple Health, Payments, an export not imported): the server's call.
    public let isHiddenInSetup: Bool?
    public let name: String
    /// On a messaging integration: true only when its bridge needs app keys or signing in on this Mac.
    public let needsSignIn: Bool?
    /// What leaves the Mac for it, in one sentence.
    public let privacy: String
    /// What it takes of his, in the order he meets it.
    public let requirements: [Requirement]
    /// Where it stands.
    public let state: State
    /// What it is good for: his question, and the answer Life gives.
    public let value: Value
    /// What keeps it from working, when it waits on him or is broken.
    public let why: String?

    /// Whether he turned it on: anything but off has a row in the menu.
    public var isSwitchedOn: Bool { state != .off }

    /// The network name for a messaging integration (`network:<name>`), else nil.
    public var network: String? {
        id.hasPrefix("network:") ? String(id.dropFirst("network:".count)) : nil
    }

    /// Its Full Disk Access requirement, which macOS grants by hand in System Settings: none when it needs none.
    public var fullDiskAccessRequirement: Requirement? {
        requirements.first { $0.kind == "permission" && $0.check == "full_disk_access" }
    }

    /// Whether it can't be read without Full Disk Access.
    public var needsFullDiskAccess: Bool { fullDiskAccessRequirement != nil }

    /// Whether its Full Disk Access requirement is still missing.
    public var isMissingFullDiskAccess: Bool { fullDiskAccessRequirement?.done == false }

    /// What it is for, as the gateway groups it (`Integration["group"]` in `integrations.ts`). No unknown case: the app
    /// and the server ship in one bundle. A group it doesn't know would empty the whole list (`Status.read` answers nil),
    /// so the shared fixture carries every group of the server's union and LifeAppWireTests decode each one.
    public enum Group: String, Decodable, Sendable {
        case ai
        case voice
        case sources
        case messaging
    }

    /// Where an integration stands, as the gateway names it: off, waiting on him, connecting, working or broken.
    public enum State: String, Decodable, Sendable {
        case off
        case waitingOnUser = "waiting_on_user"
        case connecting
        case working
        case broken
    }

    /// "How far back" it reads his history from: the ranges, and the one he picked.
    public struct HowFarBack: Decodable, Sendable {
        public let choices: [Choice]
        public let picked: String?

        /// The range "How far back" shows chosen: the one he tapped (`far`), else Life's pick, else the first; nil when
        /// there is none.
        public func choice(for far: String?) -> Choice? {
            choices.first { $0.from == far } ?? choices.first { $0.pick == true } ?? choices.first
        }

        /// One range: its day, what it would cost in time and tokens, whether it is Life's pick, and its own words.
        public struct Choice: Decodable, Identifiable, Sendable {
            public let from: String
            public let hours: Double
            public let label: String
            public let pick: Bool?
            public let tokens: Double
            public let usd: Double?
            public var id: String { from }
        }
    }

    /// What it is good for, in his own question and Life's answer.
    public struct Value: Decodable, Sendable {
        public let answer: String
        public let ask: String
    }

    /// One thing it takes of his, and whether he has given it.
    public struct Requirement: Decodable, Sendable {
        /// The permission it needs, "full_disk_access" among them.
        public let check: String?
        public let done: Bool
        /// "permission", "sign_in", "key", "credits", "install" or "device".
        public let kind: String
        /// The key's name, for a `key` requirement.
        public let name: String?
        /// Where he gets a key or fixes a sign-in.
        public let opens: String?
        /// What to install, or which device it wants ("pendant", "phone").
        public let what: String?
        /// Whose sign-in it wants: "google", "network" or "claude".
        public let with: String?
    }
}
