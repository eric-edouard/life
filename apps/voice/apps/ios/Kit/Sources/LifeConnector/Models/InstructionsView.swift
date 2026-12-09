import Foundation

/// Life's answer to `read_instructions`: how he told Life to behave, in force now, grouped by scope; with `history`,
/// the lines replaced or ended, newest first; and every effect he can pick, with its words.
public struct InstructionsView: Decodable, Sendable, Equatable, ParsedRead, NamesParties {
    public struct Group: Decodable, Hashable, Sendable, Identifiable {
        public var id: String { kind }
        /// `all`, `person`, `project`, `matter` or `channel`.
        public let kind: String
        public let title: String
        public let lines: [Instruction]
    }

    public struct Effect: Decodable, Hashable, Sendable, Identifiable {
        public var id: String { effect }
        public let effect: String
        public let label: String
    }

    public let groups: [Group]
    public let history: [Instruction]?
    public let effects: [Effect]?
    /// His two defaults on Everything, Settings' first rows of their section.
    public let defaults: [DefaultRow]?

    public var parties: [Party] { [] }
    public var count: Int { groups.reduce(0) { $0 + $1.lines.count } }

    public func line(_ id: String) -> Instruction? {
        (groups.flatMap(\.lines) + (history ?? [])).first { $0.id == id }
    }
}

/// One of his two defaults on Everything (`mode`, `loudness`): Life's words, its choices (one `effect` nil, its
/// default: no line) and his pick now, drawn as a settings row of pills and written with `record_instruction`.
public struct DefaultRow: Decodable, Hashable, Sendable, Identifiable {
    public struct Choice: Decodable, Hashable, Sendable {
        public let effect: String?
        public let label: String
    }

    public var id: String { family }
    public let family: String
    public let section: String
    public let label: String
    public let caption: String?
    public let info: Setting.Info
    public let choices: [Choice]
    /// His pick now; nil: the default.
    public let effect: String?
    /// The line holding his pick, replaced or ended by his next.
    public let line: String?

    /// As a settings row of pills: each choice's effect its value, the default's null.
    public var setting: Setting {
        Setting(
            key: "instruction.\(family)", label: label, caption: caption, section: section,
            choices: choices.map { .init(label: $0.label, value: $0.effect.map(SettingValue.string) ?? .null) },
            value: effect.map(SettingValue.string) ?? .null, info: info)
    }

    /// His pick of `value` as `record_instruction` on Everything: an effect replaces the line; the default ends it now
    /// (nil when there is none to end).
    public func pick(_ value: SettingValue, now: Date) -> InstructionRequest? {
        let picked = value.text
        guard let label = choices.first(where: { $0.effect == picked })?.label else { return nil }
        if let picked {
            return .init(scope: "all", text: label, said: label, effect: picked, until: nil, replaces: line)
        }
        guard let line, let effect else { return nil }
        return .init(scope: "all", text: label, said: label, effect: effect, until: now, replaces: line)
    }
}

/// One of his instructions.
public struct Instruction: Decodable, Hashable, Sendable, Identifiable {
    public struct Scope: Decodable, Hashable, Sendable {
        public let scope: String
        public let name: String?
    }

    public let id: String
    /// `all`, or `person:<id>`, `project:<id>`, `matter:<id>`, `channel:<key>`.
    public let scope: String
    /// What the scope reads as; none on `all`.
    public let name: String?
    /// Its effect as he reads it; with no `effect`, "Life follows this".
    public let label: String
    public let effect: String?
    public let text: String
    /// His words that gave it.
    public let said: String
    public let at: Date
    public let until: Date?
    public let via: String?
    public let deciding: Bool?
    public let overriddenFor: [Scope]?
    public let replacedBy: String?

    public var isAll: Bool { scope == "all" }

    public func matches(_ search: String) -> Bool {
        [name ?? "", text, said].contains { $0.localizedCaseInsensitiveContains(search) }
    }
}

/// `record_instruction`'s arguments for his tap: `said` is his typed words (or the line's own), `via` `tap`.
public struct InstructionRequest: Encodable, Sendable {
    public let scope: String
    public let text: String
    public let said: String
    public let effect: String?
    /// ISO 8601, as Life reads instants.
    public let until: String?
    public let replaces: String?
    public let via = "tap"

    public init(scope: String, text: String, said: String, effect: String?, until: Date?, replaces: String?) {
        (self.scope, self.text, self.said, self.effect, self.until, self.replaces) =
            (scope, text, said, effect, until?.ISO8601Format(), replaces)
    }
}
