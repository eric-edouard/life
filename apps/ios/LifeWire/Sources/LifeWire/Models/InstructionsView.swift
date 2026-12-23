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

    /// The line in force in `id`'s place: itself, else the latest that replaced it; nil once ended or deleted.
    public func inForce(for id: String) -> Instruction? {
        let lines = groups.flatMap(\.lines)
        let latest = history?.first { $0.id == id }?.restoreTarget
        return lines.first { $0.id == id } ?? lines.first { $0.id == latest }
    }

    /// How Life handles one subject: the lines whose code effect is about `own` (`matter:<id>`, `channel:<key>`), then
    /// the broader ones in force that reach it (`reaching`), each still deciding. The general ones (`isAll`) stay in
    /// Settings: they say nothing about this subject.
    public func handling(own: Set<String>, reaching: Set<String>) -> (own: [Instruction], broader: [Instruction]) {
        let lines = groups.flatMap(\.lines).filter { $0.replacedBy == nil }
        return (
            lines.filter { own.contains($0.subject) },
            lines.filter { reaching.contains($0.subject) && $0.deciding != false }
        )
    }

    /// The effects an opened line can take, "Life follows this" (none) first, and how many show before More: all of
    /// them when its own effect is past the first `shown`, so his pick is never hidden.
    public func effectChoices(selected: String?, shown: Int) -> (labels: [String], shown: Int) {
        let labels = [Instruction.noEffect] + (effects ?? []).map(\.label)
        let index = labels.firstIndex { $0 == selected } ?? 0
        return (labels, index < shown ? min(shown, labels.count) : labels.count)
    }
}

/// His default on Everything (`loudness`): Life's words, its choices (one `effect` nil, its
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
            return .init(
                scope: "all", about: "all", text: label, said: label, effect: picked, until: .never, replaces: line)
        }
        guard let line, let effect else { return nil }
        return .init(scope: "all", about: "all", text: label, said: label, effect: effect, until: .now, replaces: line)
    }

}

/// One of his instructions.
public struct Instruction: Decodable, Hashable, Sendable, Identifiable {
    public struct Scope: Decodable, Hashable, Sendable {
        public let scope: String
        public let name: String?
    }

    public let id: String
    /// Where it holds, in his words.
    public let scope: String
    /// What its code effect holds on: `all`, or `person:<id>`, `project:<id>`, `matter:<id>`, `channel:<key>`; none for
    /// his words alone, which every deciding model reads wherever their scope reaches.
    public let about: String?
    /// What the scope reads as; none on `all`.
    public let name: String?
    /// Its effect as he reads it; with no `effect`, "Life follows this".
    public let label: String
    public let effect: String?
    public let text: String
    /// How Life understood it, what starts and stops it included; none on a tap's line.
    public let understood: String?
    /// His words that gave it.
    public let said: String
    public let at: Date
    public let until: Date?
    public let via: String?
    public let deciding: Bool?
    public let overriddenFor: [Scope]?
    public let replacedBy: String?
    /// The latest revision as seen when History opened. An ended revision can also be the tip.
    public let restoreTarget: String?

    public func restoration(at now: Date) -> InstructionRequest? {
        guard let restoreTarget else { return nil }
        return InstructionRequest(
            scope: scope, about: about, text: text, said: text, effect: effect,
            until: until.flatMap { $0 > now ? .at($0) : nil }, replaces: restoreTarget, restore: id)
    }

    public static func isGlobalScope(_ scope: String) -> Bool {
        ["", "all", "everything"].contains(scope.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
    }

    public var context: String? {
        if effect != nil { return isAll ? label : "\(from) · \(label)" }
        return Self.isGlobalScope(scope) ? nil : from
    }

    /// Whether it holds, said only where Life knows: "Applies now" for a control in force, "Ended 14 Dec" past its end;
    /// else nil, his words being a model's to weigh.
    public func standing(at now: Date) -> String? {
        if let until, until <= now { return "Ended \(until.formatted(.dateTime.day().month()))" }
        return effect != nil && deciding == true ? "Applies now" : nil
    }

    /// The subject a line is held to: its code effect's, else the page it was added on (its scope is that key), else
    /// everything (his words reach where a model judges).
    public var subject: String {
        let isKey = ["person:", "project:", "matter:", "channel:"].contains { scope.hasPrefix($0) }
        return about ?? (isKey ? scope : "all")
    }
    public var isAll: Bool { subject == "all" }
    /// Where a broader line comes from, as he reads it: Everything, its scope's name, a network's, else "that chat".
    public var from: String {
        if isAll { return about == nil ? scope : "Everything" }
        if let name { return name }
        guard subject.hasPrefix("channel:") else { return subject }
        let channel = String(subject.dropFirst("channel:".count))
        return NetworkName.isNetwork(channel) ? NetworkName.name(channel) : "that chat"
    }
    /// A line's effect label when it has none (`NO_EFFECT_LABEL`, `memory/instructions.ts`).
    public static let noEffect = "Life follows this"

    public func matches(_ search: String) -> Bool {
        [name ?? "", scope, text, said, understood ?? ""].contains { $0.localizedCaseInsensitiveContains(search) }
    }
}

/// `apply_owner_instruction`'s arguments for his tap: `said` is his typed words (or the line's own), `via` `tap`.
public struct InstructionRequest: Encodable, Sendable {
    public let scope: String
    /// What a code `effect` holds on, when `scope` is his words; none: `scope` itself.
    public let about: String?
    public let text: String
    public let said: String
    public let effect: String?
    /// ISO 8601, as Life reads instants; "now": ended on Life's clock, never the phone's.
    public let until: String?
    public let replaces: String?
    public let restore: String?
    public let via = "tap"

    /// When a line ends: at a day he picked, or now by Life's clock.
    public enum End: Sendable, Equatable {
        case at(Date)
        case now, never
    }

    public init(
        scope: String, about: String?, text: String, said: String, effect: String?, until: End?,
        replaces: String?, restore: String? = nil
    ) {
        let end: String? =
            switch until {
            case .at(let date): date.ISO8601Format()
            case .now: "now"
            case .never: "never"
            case nil: nil
            }
        (self.scope, self.text, self.said, self.effect, self.until, self.replaces) =
            (scope, text, said, effect, end, replaces)
        self.restore = restore
        self.about = effect == nil || effect == "none" ? nil : about
    }
}
