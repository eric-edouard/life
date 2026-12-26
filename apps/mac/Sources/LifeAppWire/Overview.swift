import Foundation

/// What the overview draws, as the host answers it (`apps/server/src/wire/overview.ts`): this Mac in the middle, what it
/// takes in on the left, what Life does with it on the right. The host decides every word, state and button.
public struct OverviewState: Decodable, Equatable, Sendable {
    /// `unknown`: it could not be read, which is neither well nor broken.
    public enum Health: String, Decodable, Sendable {
        case ok, off, connecting, broken, unknown

        /// A health this app does not know yet is one it cannot read.
        public init(from decoder: any Decoder) throws {
            self = Self(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .unknown
        }
    }

    /// What pressing a node's one button does.
    public enum Action: Decodable, Equatable, Sendable {
        /// A messaging network, or one Google account by its address; no address is a first Google account.
        case signIn(with: String, account: String?)
        case turnOn(integration: String)
        case permission(Permission)
        /// One choice of a control, by the host's own names.
        case choose(control: String, choice: String)
        case importExport(source: String)
        case continueImport(source: String)
        case importRecordings
        case olderChats
        case retry(part: String)
        case activity(ActivityPage.Layer)
        /// One of setup's pages, by its id.
        case page(String)

        /// What macOS asks him to allow.
        public enum Permission: String, Decodable, Sendable {
            case fullDiskAccess = "full_disk_access"
            case screenRecording = "screen_recording"
        }

        private enum Kind: String, Decodable {
            case signIn = "sign_in"
            case turnOn = "turn_on"
            case permission
            case importExport = "import"
            case continueImport = "continue_import"
            case importRecordings = "import_recordings"
            case olderChats = "older_chats"
            case retry, activity, page, choose
        }
        private enum CodingKeys: CodingKey {
            case account, choice, control, integration, kind, layer, page, part, permission, source, with
        }

        public init(from decoder: any Decoder) throws {
            let answer = try decoder.container(keyedBy: CodingKeys.self)
            func word(_ key: CodingKeys) throws -> String { try answer.decode(String.self, forKey: key) }
            self =
                switch try answer.decode(Kind.self, forKey: .kind) {
                case .signIn:
                    .signIn(with: try word(.with), account: try answer.decodeIfPresent(String.self, forKey: .account))
                case .turnOn: .turnOn(integration: try word(.integration))
                case .permission: .permission(try answer.decode(Permission.self, forKey: .permission))
                case .choose: .choose(control: try word(.control), choice: try word(.choice))
                case .importExport: .importExport(source: try word(.source))
                case .continueImport: .continueImport(source: try word(.source))
                case .importRecordings: .importRecordings
                case .olderChats: .olderChats
                case .retry: .retry(part: try word(.part))
                case .activity: .activity(try answer.decode(ActivityPage.Layer.self, forKey: .layer))
                case .page: .page(try word(.page))
                }
        }

        /// It only shows more; the others change something.
        public var isQuiet: Bool {
            switch self {
            case .activity, .page: true
            default: false
            }
        }
    }

    /// A node's one button.
    public struct Press: Decodable, Equatable, Sendable {
        public let does: Action
        public let words: String
    }

    /// One setting on the panel of what it changes, as it is saved now.
    public struct Control: Decodable, Equatable, Sendable, Identifiable {
        /// `switch`: two choices, `on` and `off`. `button`: one choice, pressed by its own words.
        public enum Look: String, Decodable, Sendable { case button, menu, pills, `switch` }

        /// What is asked before a choice is pressed.
        public struct Confirm: Decodable, Equatable, Sendable {
            public let button, title, words: String
        }

        public struct Choice: Decodable, Equatable, Sendable, Identifiable {
            public let id, label: String
            public let confirm: Confirm?
            public let does: Action
        }

        public let id, label: String
        public let look: Look
        /// The present choice; nil when none of these is it.
        public let now: String?
        public let detail: String?
        /// The one thing its present choice still needs.
        public let fix: Press?
        public let choices: [Choice]
    }

    /// The button or control a node came with. One this app does not know yet is left out, and the map still draws.
    private struct Offered<Known: Decodable & Equatable & Sendable>: Decodable, Equatable, Sendable {
        let known: Known?

        init(from decoder: any Decoder) throws {
            do { known = try Known(from: decoder) } catch {
                HelperRead.log(error)
                known = nil
            }
        }
    }

    public struct Fact: Decodable, Equatable, Sendable, Identifiable {
        public let label, value: String
        public init(label: String, value: String) { (self.label, self.value) = (label, value) }
        public var id: String { label }
        /// An address is read whole and copied, on its own row.
        public var isAddress: Bool { value.hasPrefix("https://") }
    }

    /// How much is left of one AI account.
    public struct Account: Decodable, Equatable, Sendable, Identifiable {
        public let name, use, left, words: String
        /// 0 to 1; nil when there is no honest full, and then no bar.
        public let level: Double?
        public let isAgents: Bool
        public var id: String { "\(name) \(use)" }
    }

    /// Something Life did lately, by its own name.
    public struct Recent: Decodable, Equatable, Sendable, Identifiable {
        public let id, words, when: String
        public let isFailure: Bool
    }

    public struct Node: Decodable, Equatable, Sendable, Identifiable {
        public let id, name: String
        public let icon: String
        public let group: Int
        public let health: Health
        /// Where this source is collected when a helper computer is paired ("primary" or "satellite").
        public let collectedOn: String?
        /// The short words beside the name.
        public let line: String
        /// How many arrived today; the line it draws is a touch heavier for more.
        public let arrived: Int
        public let status: String
        /// What this is, in one plain sentence.
        public let about: String
        public var facts: [Fact]
        public let accounts: [Account]
        public let recentTitle: String?
        public let recent: [Recent]
        public let privacy: String?
        private let offered: Offered<Press>?
        public var action: Press? { offered?.known }
        private let offeredControls: [Offered<Control>]
        public var controls: [Control] { offeredControls.compactMap(\.known) }

        private enum CodingKeys: String, CodingKey {
            case id, name, icon, group, health, collectedOn, line, arrived, status, about, facts, accounts, recentTitle,
                recent, privacy
            case offered = "action"
            case offeredControls = "controls"
        }

        /// This Mac before the host has answered.
        fileprivate static let thisMac = Self(
            id: "computer", name: "This Mac", icon: "computer", group: 0, health: .unknown, collectedOn: nil, line: "",
            arrived: 0, status: "", about: "", facts: [], accounts: [], recentTitle: nil, recent: [], privacy: nil,
            offered: nil, offeredControls: [])
    }

    /// Paired helper computer summary, when present.
    public struct Satellite: Decodable, Equatable, Sendable {
        public let clientId: String
        public let collects: [String]
        public let health: String
        public let isSleeping: Bool
        public let lastSynced: String?
        public let line: String
        public let missingPermissions: [String]
        public let name: String
        public let paused: Bool
        public let status: String
    }

    public let headline: String
    public let detail: String
    /// The node its headline is about, when something needs him.
    public let needsHim: String?
    /// This Mac itself, in the middle.
    public let computer: Node
    public let sources: [Node]
    public var life: [Node]
    public let satellite: Satellite?

    /// This Mac alone: what is drawn while there is no answer yet.
    public static let empty = OverviewState(
        headline: "", detail: "", needsHim: nil, computer: .thisMac, sources: [], life: [], satellite: nil)

    public func node(_ id: String?) -> Node? { ([computer] + sources + life).first { $0.id == id } }
    public func isSource(_ id: String?) -> Bool { sources.contains { $0.id == id } }
    /// Whether its panel stands over Life's parts: a source's and this Mac's do, a part's stands over the sources.
    public func opensOverLife(_ id: String?) -> Bool { id == computer.id || isSource(id) }
}

/// One page of Activity, newest first.
public struct ActivityPage: Decodable, Sendable {
    /// `all` is every line in plain words; `full` every line of the log.
    public enum Layer: String, CaseIterable, Decodable, Identifiable, Sendable {
        case all, capture, memory, agents, full
        public var id: Self { self }
    }

    /// One line in plain words (`ActivityWords`, `apps/server/src/wire/overview.ts`).
    public struct Line: Decodable, Identifiable, Equatable, Sendable {
        public let id: String
        public let at: Date
        public let words: String
        public let detail: String?
        public let isFailure: Bool
        /// The units whose words it opens.
        public let opens: [String]
        /// The log's own line.
        public let raw: JSONValue
        /// How many times in a row it did the same; the row shows the newest.
        public let times: Int
    }

    public let cursor: String?
    public let lines: [Line]

    public init(cursor: String?, lines: [Line]) { (self.cursor, self.lines) = (cursor, lines) }
}

/// The words of one saved conversation an Activity line opens. `more`: read on from there; nil at its end.
public struct ActivityText: Decodable, Identifiable, Equatable, Sendable {
    public let id: String
    public let more: Int?
    public let text: String
    public let title: String?

    /// This and the part after it, as one.
    public func followed(by next: Self) -> Self {
        Self(id: id, more: next.more, text: "\(text)\n\(next.text)", title: title)
    }
}

/// What an export holds before anything is read (`life import <path> --dry`, `ImportPreview` in `wire/overview.ts`).
public enum ImportPreview: Decodable, Equatable, Sendable {
    public struct Found: Decodable, Equatable, Sendable {
        public let file: String
        public let known, new: Int
        public let source, usage: String
    }

    case found(Found)
    case refused(String)

    private enum Can: String, Decodable { case `import`, not }
    private enum CodingKeys: CodingKey { case can, refused }

    public init(from decoder: any Decoder) throws {
        let answer = try decoder.container(keyedBy: CodingKeys.self)
        self =
            switch try answer.decode(Can.self, forKey: .can) {
            case .import: .found(try Found(from: decoder))
            case .not: .refused(try answer.decode(String.self, forKey: .refused))
            }
    }
}

/// What a finished import says (`life import <path>`, `life import --continue <source>`): a note when it left something out.
public struct ImportResult: Decodable, Sendable {
    public let note: String?
}
