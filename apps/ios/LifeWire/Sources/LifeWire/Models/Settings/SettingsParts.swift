import Foundation
import Wire

// The parts of `read_settings` beside its settings: the Mac steps of each section and the words their rows share, his
// paired apps, his profile and the repos his agents may post to. Each absent from a read narrowed past it reads as none.

/// One thing he sets up once, from Life's one list in its order (`setupSteps`, `host/status/setup-steps.ts`).
public struct ListedSetupStep: Decodable, Hashable, Sendable, Identifiable {
    public enum State: String, UnknownTolerant, Sendable {
        case needed, waiting, working, done, broken, skipped
        case unknown
    }

    public let id: String
    public let label: String
    public let gain: String
    public let state: State
    public let isSkippable: Bool
    /// The computer step that opens it there; nil: it has its own page here.
    public let macStep: String?
    /// Why a backup step is broken or needed, when Life knows (`BackupProblem`).
    public let problem: String?
    /// Why it is needed or broken, when Life knows.
    public let reason: String?

    public init(
        id: String, label: String, gain: String, state: State = .needed, isSkippable: Bool = true,
        macStep: String? = nil, problem: String? = nil, reason: String? = nil
    ) {
        (self.id, self.label, self.gain, self.state) = (id, label, gain, state)
        (self.isSkippable, self.macStep, self.problem, self.reason) = (isSkippable, macStep, problem, reason)
    }
}

/// A sign-in, key or permission only his Mac takes (`core/mac-step-catalog.ts`), opened there from his tap.
public struct MacStep: Decodable, Hashable, Sendable, Identifiable {
    public static let fullDiskAccessID = "permission:full_disk_access"

    public enum Status: String, UnknownTolerant, Sendable {
        case done, needed, waiting, broken
        case unknown

        /// It needs him: not set up, or stopped working.
        public var needsHim: Bool { self == .needed || self == .broken }
    }

    public let id: String
    public let label: String
    public let caption: String?
    public let section: String
    public let status: Status
    public let canOpen: Bool

    private enum Keys: String, CodingKey { case id, label, caption, section, status, canOpen }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        (id, label, section) = (
            try c.decode(String.self, forKey: .id), try c.decode(String.self, forKey: .label),
            try c.decode(String.self, forKey: .section)
        )
        canOpen = try c.decode(Bool.self, forKey: .canOpen)
        caption = try c.decodeIfPresent(String.self, forKey: .caption)
        // A status Life could not read is left out: shown as no status.
        status = try c.decodeIfPresent(Status.self, forKey: .status) ?? .unknown
    }
}

/// The words every Mac step's row shares, Life's (`mac-step-words.json`).
public struct MacStepWords: Decodable, Hashable, Sendable {
    public let button: String
    public let buttonCaption: String
    public let statuses: [String: String]

    public func word(_ status: MacStep.Status) -> String? { statuses[status.rawValue] }
}

/// An app paired with his Life: `agent` when an agent's pairing.
public struct PairedApp: Decodable, Hashable, Sendable, Identifiable {
    public var id: String { client }
    public let client: String
    public let name: String
    public let agent: String?
    public let isPhone: Bool
    /// When it last asked for its tokens, about hourly while in use; nil when Life can't tell.
    public let lastUsedAt: Date?
}

/// His profile as his directory holds it (`truth/me.md`, his own entry).
public struct ProfileSummary: Decodable, Hashable, Sendable {
    public struct Goal: Decodable, Hashable, Sendable, Identifiable {
        public var id: Int { number }
        public let number: Int
        public let text: String
        public let projects: [String]
    }

    public let about: String?
    public let called: String?
    public let mayKeep: String?
    public let goals: [Goal]
    public let languages: [String]
}

/// `change_directory_entry`'s arguments for his tap in Profile: one change of his own entry, his goals or what Life may
/// keep; `said` the words he typed (a goal's text, his name), or the button's when it carries none.
public struct DirectoryEntryChange: Encodable, Sendable, Equatable {
    public let kind: String
    public let action: String
    public let id: String?
    public let text: String?
    public let called: String?
    public let number: Int?
    public let order: [Int]?
    public let goalsShown: [String]?
    public let languages: [String]?
    public let said: String

    private init(
        kind: String, action: String = "edit", id: String? = nil, text: String? = nil, called: String? = nil,
        number: Int? = nil, order: [Int]? = nil, goalsShown: [String]? = nil, languages: [String]? = nil, said: String
    ) {
        (self.kind, self.action, self.id, self.text, self.called) = (kind, action, id, text, called)
        (self.number, self.order, self.goalsShown, self.languages, self.said) = (
            number, order, goalsShown, languages, said
        )
    }

    public static func called(_ name: String) -> Self { .init(kind: "me", called: name, said: name) }
    public static func about(_ text: String) -> Self { .init(kind: "me", text: text, said: text) }
    public static func mayKeep(_ text: String) -> Self { .init(kind: "may_keep", text: text, said: text) }
    public static func addGoal(_ text: String) -> Self { .init(kind: "goal", action: "add", text: text, said: text) }
    public static func editGoal(_ goal: ProfileSummary.Goal, text: String) -> Self {
        .init(kind: "goal", text: text, number: goal.number, goalsShown: [goal.text], said: text)
    }
    public static func removeGoal(_ goal: ProfileSummary.Goal) -> Self {
        .init(kind: "goal", action: "remove", number: goal.number, goalsShown: [goal.text], said: goal.text)
    }
    /// His goals in a new order: every goal's number once, first his first.
    public static func reorderGoals(_ order: [Int], goalsShown: [String], said: String) -> Self {
        .init(kind: "goal", action: "reorder", order: order, goalsShown: goalsShown, said: said)
    }
    /// The languages he reads, in order: on his own entry, what is never translated for him.
    public static func languages(_ codes: [String]) -> Self {
        .init(kind: "person", id: "me", languages: codes, said: codes.joined(separator: ", "))
    }
}

/// `change_design`'s arguments: one thread basic set, or the last change undone.
public struct DesignChange: Encodable, Sendable, Equatable {
    public let kind: String
    public let name: String?
    public let value: String?

    public static func set(_ name: String, to value: String) -> Self { .init(kind: "set", name: name, value: value) }
    public static let resetAll = Self(kind: "resetAll", name: nil, value: nil)
    public static let undo = Self(kind: "undo", name: nil, value: nil)
}

/// `change_registered_agent`'s arguments for his tap on an agent's page: `stop`, `resume`, `change_model` or
/// `hand_over` (the whole agent to another runtime); `said` the words of the tap.
public struct AgentSettingChange: Encodable, Sendable, Equatable {
    public let action: String
    public let agent: String
    public let runtime: String?
    public let model: String?
    /// The T3 options it runs with, as T3 names them; nil keeps its own.
    public let options: [SelectionOption]?
    public let said: String

    public static func status(_ isActive: Bool, agent: String, said: String) -> Self {
        .init(action: isActive ? "resume" : "stop", agent: agent, runtime: nil, model: nil, options: nil, said: said)
    }
    /// The whole agent to T3 instance `choice` (`read_registered_agents`' `choices`).
    public static func runtime(_ choice: AgentChoice, agent: String) -> Self {
        .init(
            action: "hand_over", agent: agent, runtime: choice.instanceId, model: nil, options: nil, said: choice.label)
    }
    public static func model(_ model: String?, options: [SelectionOption]?, agent: String, said: String) -> Self {
        .init(action: "change_model", agent: agent, runtime: nil, model: model, options: options, said: said)
    }
}

extension SettingsView {
    /// The Mac steps of `section`, in Life's order.
    public func macSteps(in section: String) -> [MacStep] { macSteps.filter { $0.section == section } }

    /// Optional network setup belongs on that network's row, never on Messaging as a whole.
    public func needsMac(_ section: String) -> Bool {
        section != "messaging" && macSteps(in: section).contains { $0.status.needsHim }
    }
}

/// `change_todo_item`'s arguments for a to-do he adds: `said`, the words he confirmed.
public struct TodoItemAdded: Encodable, Sendable, Equatable {
    public let kind = "add"
    public let title: String
    public let due: String?
    public let said: String

    public init(title: String, due: String?, said: String) { (self.title, self.due, self.said) = (title, due, said) }
}

/// `change_todo_item`'s reply: `result` is `duplicate` when an open to-do already had that title, its day included.
public struct TodoItemChanged: Decodable, Sendable {
    public let result: String

    public static func parse(_ text: String) throws -> Self {
        try JSONDecoder().decode(Self.self, from: Data(text.utf8))
    }
}
