import Foundation

/// Life's answer to `read_instructions`: how he told Life to behave, in force now, grouped by scope; with `history`,
/// the lines replaced or ended, newest first; and every effect he can pick, with its words.
public struct InstructionsView: Decodable, Sendable, Equatable, ParsedRead, NamesParties, VersionedRead {
    public let version: String?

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

    /// How Life handles one subject: the lines on `own` (its scope first: `matter:<id>`, `channel:<key>`), then the
    /// broader ones in force that reach it (`reaching`, `all` always), each still deciding.
    public func handling(own: Set<String>, reaching: Set<String>) -> (own: [Instruction], broader: [Instruction]) {
        let lines = groups.flatMap(\.lines).filter { $0.replacedBy == nil }
        return (
            lines.filter { own.contains($0.scope) },
            lines.filter { ($0.isAll || reaching.contains($0.scope)) && $0.deciding != false }
        )
    }

    /// The effects an opened line can take, "Life follows this" (none) first, and how many show before More: all of
    /// them when its own effect is past the first `shown`, so his pick is never hidden.
    public func effectChoices(selected: String?, shown: Int) -> (labels: [String], shown: Int) {
        let labels = [Instruction.noEffect] + (effects ?? []).map(\.label)
        let index = labels.firstIndex { $0 == selected } ?? 0
        return (labels, index < shown ? min(shown, labels.count) : labels.count)
    }

    /// The `mode` row's choices (`DefaultRow`), the pills a matter's "How much Life does" shows.
    public var modes: DefaultRow? { defaults?.first { $0.family == "mode" } }
}

/// One of his two defaults on Everything (`mode`, `loudness`): Life's words, its choices (one `effect` nil, its
/// default: no line) and his pick now, drawn as a settings row of pills and written with `apply_owner_instruction`.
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

    /// His pick of `value` as `apply_owner_instruction` on Everything: an effect replaces the line; the default ends it on
    /// Life's clock (nil when there is none to end).
    public func pick(_ value: SettingValue) -> InstructionRequest? {
        let picked = value.text
        guard let label = choices.first(where: { $0.effect == picked })?.label else { return nil }
        if let picked {
            return .init(scope: "all", text: label, said: label, effect: picked, until: nil, replaces: line)
        }
        guard let line, let effect else { return nil }
        return .init(scope: "all", text: label, said: label, effect: effect, until: .now, replaces: line)
    }

    /// A choice's effect written out on a narrower scope: the default's (`effect` nil on Everything, where no line is
    /// the default) is the family's own word there, `handle` for a mode.
    private func effectOn(_ choice: Choice) -> String? { choice.effect ?? (family == "mode" ? "handle" : nil) }

    /// His pick on a narrower scope (a matter's): the line holding it there, the newest with one of this row's effects,
    /// and the pill that shows: `effective` (Life's mode there now, which a later broader line can hold over his own),
    /// else that line's, else his pick on Everything.
    public func pick(on own: [Instruction], effective: String? = nil) -> (line: Instruction?, label: String) {
        let line = own.last { line in choices.contains { effectOn($0) == line.effect } }
        let shown = effective ?? line?.effect ?? self.effect
        let label = choices.first { $0.effect == shown || effectOn($0) == shown }?.label
        return (line, label ?? "")
    }

    /// His pick of `label` on `scope`: always a line with its effect written out (a matter has no default of its own),
    /// replacing the line holding his pick there.
    public func pick(_ label: String, on scope: String, replacing line: Instruction?) -> InstructionRequest? {
        guard let effect = choices.first(where: { $0.label == label }).flatMap(effectOn) else { return nil }
        return .init(scope: scope, text: label, said: label, effect: effect, until: nil, replaces: line?.id)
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
    /// Where a broader line comes from, as he reads it: Everything, its scope's name, a network's, else "that chat".
    public var from: String {
        if isAll { return "Everything" }
        if let name { return name }
        guard scope.hasPrefix("channel:") else { return scope }
        let channel = String(scope.dropFirst("channel:".count))
        return NetworkName.isNetwork(channel) ? NetworkName.name(channel) : "that chat"
    }
    /// A line's effect label when it has none (`NO_EFFECT_LABEL`, `memory/instructions.ts`).
    public static let noEffect = "Life follows this"

    public func matches(_ search: String) -> Bool {
        [name ?? "", text, said].contains { $0.localizedCaseInsensitiveContains(search) }
    }
}

/// `apply_owner_instruction`'s arguments for his tap: `said` is his typed words (or the line's own), `via` `tap`.
public struct InstructionRequest: Encodable, Sendable {
    public let scope: String
    public let text: String
    public let said: String
    public let effect: String?
    /// ISO 8601, as Life reads instants; "now": ended on Life's clock, never the phone's.
    public let until: String?
    public let replaces: String?
    public let via = "tap"

    /// These effects close matching open matters as soon as the rule is recorded. Ending a rule closes nothing.
    public var closesOpenMatters: Bool { until != "now" && (effect == "out" || effect == "suppress") }

    /// When a line ends: at a day he picked, or now by Life's clock.
    public enum End: Sendable, Equatable {
        case at(Date)
        case now
    }

    public init(scope: String, text: String, said: String, effect: String?, until: End?, replaces: String?) {
        let end: String? =
            switch until {
            case .at(let date): date.ISO8601Format()
            case .now: "now"
            case nil: nil
            }
        (self.scope, self.text, self.said, self.effect, self.until, self.replaces) =
            (scope, text, said, effect, end, replaces)
    }
}
