import Foundation
import Wire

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

    public struct Preference: Decodable, Hashable, Sendable, Identifiable {
        /// Keys eligible for "Reset all preferences" (never touches other instructions or permissions).
        public static let resettableKeys: Set<String> = ["personality", "format"]

        public var id: String { key }
        public let key: String
        public let title: String
        /// Exact server scope string, used verbatim for history matching and writes.
        public let scope: String
        public let defaultText: String
        public let current: String
        /// Active instruction id when customized; nil when using Life's default.
        public let line: String?

        public var isCustomized: Bool { line != nil }
        public var isResettableInBatch: Bool { Self.resettableKeys.contains(key) }

        /// `apply_owner_instruction` via tap for an edited preference; nil when empty or unchanged.
        /// Saving wording equal to `defaultText` resets an active override (`until: .now`).
        public func saveRequest(text rawText: String) -> InstructionRequest? {
            let trimmed = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty, trimmed != current else { return nil }
            if trimmed == defaultText { return resetRequest() }
            return InstructionRequest(
                scope: scope, about: nil, text: trimmed, said: trimmed, effect: nil, until: nil, replaces: line)
        }

        /// Ends the active override on Life's clock (`until: .now`), restoring `defaultText`.
        public func resetRequest() -> InstructionRequest? {
            guard let line else { return nil }
            return InstructionRequest(
                scope: scope, about: nil, text: current, said: current, effect: nil, until: .now, replaces: line)
        }

        /// Copies earlier wording as a new revision replacing the active line if present.
        public func restoreRequest(text priorText: String) -> InstructionRequest? {
            let trimmed = priorText.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty, trimmed != current else { return nil }
            if trimmed == defaultText { return resetRequest() }
            return InstructionRequest(
                scope: scope, about: nil, text: trimmed, said: trimmed, effect: nil, until: nil, replaces: line)
        }

        /// Reverts to a captured prior snapshot: copies prior wording as a new revision, or resets if it was default.
        public func undoRequest(to prior: PreferenceSnapshot) -> InstructionRequest? {
            guard prior.scope == scope else { return nil }
            if prior.wasCustomized {
                return InstructionRequest(
                    scope: scope, about: nil, text: prior.text, said: prior.text, effect: nil, until: nil,
                    replaces: line)
            }
            return resetRequest()
        }
    }

    public enum LearnedSkillStatus: String, UnknownTolerant, Sendable {
        case active
        case disabled
        case removed
        case unknown
    }

    public enum SkillChangeKind: String, Encodable, Sendable {
        case disabled
        case edited
        case enabled
        case removed
    }

    public struct LearnedSkill: Decodable, Equatable, Sendable, Identifiable {
        public let id: String
        public let at: String
        public let description: String
        public let text: String
        public let reason: String
        public let refs: [String]
        public let status: LearnedSkillStatus

        public func request(_ kind: SkillChangeKind, text: String? = nil) -> InstructionRequest? {
            guard status != .unknown, status != .removed || kind == .enabled else { return nil }
            return InstructionRequest(
                scope: id, about: nil, text: description, said: description,
                effect: nil, until: nil, replaces: nil,
                skillChange: SkillChange(id: id, revision: at, kind: kind, text: text)
            )
        }
    }

    public struct SkillChange: Encodable, Sendable {
        public let id: String
        public let revision: String
        public let kind: SkillChangeKind
        public let text: String?
    }

    private enum CodingKeys: String, CodingKey {
        case defaults
        case effects
        case groups
        case history
        case preferences
        case skills
        case version
    }

    public let groups: [Group]
    public let history: [Instruction]?
    public let effects: [Effect]?
    /// His two defaults on Everything, Settings' first rows of their section.
    public let defaults: [DefaultRow]?
    /// Editable preferences (`personality`, `format`, `approvals`), each with exact server scope, default and active text.
    public let preferences: [Preference]
    public let skills: [LearnedSkill]

    public init(from decoder: any Decoder) throws {
        let container: KeyedDecodingContainer<CodingKeys> = try decoder.container(keyedBy: CodingKeys.self)
        version = try container.decodeIfPresent(String.self, forKey: .version)
        groups = try container.decode([Group].self, forKey: .groups)
        history = try container.decodeIfPresent([Instruction].self, forKey: .history)
        effects = try container.decodeIfPresent([Effect].self, forKey: .effects)
        defaults = try container.decodeIfPresent([DefaultRow].self, forKey: .defaults)
        preferences = try container.decode([Preference].self, forKey: .preferences)
        skills = try container.decodeIfPresent([LearnedSkill].self, forKey: .skills) ?? []
    }

    public var parties: [Party] { [] }
    public var count: Int { groups.reduce(0) { $0 + $1.lines.count } }

    /// Exact server scopes owned by structured Preferences, used to filter duplicate generic editing.
    public var preferenceScopes: Set<String> { Set(preferences.map(\.scope)) }

    public func preference(_ key: String) -> Preference? { preferences.first { $0.key == key } }

    /// Only customized `personality` and `format` preferences eligible for Reset all preferences.
    public var resettableCustomizedPreferences: [Preference] {
        preferences.filter { $0.isResettableInBatch && $0.isCustomized }
    }

    /// Active instruction lines excluding exact preference scopes so they aren't edited twice.
    public var genericLines: [Instruction] {
        let scopes = preferenceScopes
        return groups.flatMap(\.lines).filter { !scopes.contains($0.scope) }
    }

    /// Historical instruction lines excluding exact preference scopes.
    public var genericHistory: [Instruction] {
        let scopes = preferenceScopes
        return (history ?? []).filter { !scopes.contains(historyScope($0)) }
    }

    /// Follow the server's revision chain when a general instruction became a preference.
    private func historyScope(_ entry: Instruction) -> String {
        guard let id = entry.restoreTarget ?? entry.replacedBy, let target = line(id) else { return entry.scope }
        return target.scope
    }

    /// Show the current source alongside earlier versions, newest first.
    public func preferenceHistory(for preference: Preference) -> [Instruction] {
        let current = preference.line.flatMap { line($0) }
        return [current].compactMap { $0 } + (history ?? []).filter { historyScope($0) == preference.scope }
    }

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
    /// His words that gave it or last changed it ("remove that part"): never the instruction itself, which is `text`.
    public let said: String
    public let at: Date
    public let until: Date?
    public let via: String?
    public let deciding: Bool?
    public let overriddenFor: [Scope]?
    public let replacedBy: String?
    /// The latest revision as seen when History opened. An ended revision can also be the tip.
    public let restoreTarget: String?

    /// His words where they are not the instruction as it stands.
    public var saidOtherwise: String? { said.isEmpty || said == text ? nil : said }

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
    public let skillChange: InstructionsView.SkillChange?

    /// When a line ends: at a day he picked, or now by Life's clock.
    public enum End: Sendable, Equatable {
        case at(Date)
        case now, never
    }

    public init(
        scope: String, about: String?, text: String, said: String, effect: String?, until: End?,
        replaces: String?, restore: String? = nil, skillChange: InstructionsView.SkillChange? = nil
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
        self.skillChange = skillChange
        self.restore = restore
        self.about = effect == nil || effect == "none" ? nil : about
    }
}

/// Captured preference state before a change, so Undo can copy prior wording as a new revision or reset back to default.
public struct PreferenceSnapshot: Equatable, Sendable {
    public let key: String
    public let title: String
    public let scope: String
    public let text: String
    public let wasCustomized: Bool

    public init(of preference: InstructionsView.Preference) {
        self.key = preference.key
        self.title = preference.title
        self.scope = preference.scope
        self.text = preference.current
        self.wasCustomized = preference.isCustomized
    }
}

/// Batch reset for ONLY customized `personality` and `format` preferences, tracking partial failures accurately.
public enum PreferenceReset {
    public struct Failure: Equatable, Sendable {
        public let preference: InstructionsView.Preference
        public let reason: String

        public init(preference: InstructionsView.Preference, reason: String) {
            self.preference = preference
            self.reason = reason
        }
    }

    public struct Outcome: Equatable, Sendable {
        public let succeeded: [PreferenceSnapshot]
        public let failed: [Failure]

        public init(succeeded: [PreferenceSnapshot], failed: [Failure]) {
            self.succeeded = succeeded
            self.failed = failed
        }

        public var isPartialFailure: Bool { !succeeded.isEmpty && !failed.isEmpty }
        public var allSucceeded: Bool { failed.isEmpty }

        public var failureMessage: String? {
            guard !failed.isEmpty else { return nil }
            let failedSummary = failed.map { "\($0.preference.title): \($0.reason)" }.joined(separator: " ")
            if succeeded.isEmpty {
                return failed.count == 1
                    ? "Couldn’t reset \(failed[0].preference.title). \(failed[0].reason)"
                    : "Couldn’t reset preferences. \(failedSummary)"
            }
            let resetNames = succeeded.map(\.title).formatted(.list(type: .and))
            return "Reset \(resetNames). Couldn’t reset \(failedSummary)"
        }
    }

    /// Resets only resettable customized preferences sequentially, reporting both succeeded and failed writes.
    public static func run(
        isolation: isolated (any Actor)? = #isolation,
        targets: [InstructionsView.Preference],
        apply: (InstructionRequest) async -> String?
    ) async -> Outcome {
        var succeeded: [PreferenceSnapshot] = []
        var failed: [Failure] = []
        for pref in targets where pref.isResettableInBatch {
            guard let request = pref.resetRequest() else { continue }
            let snapshot = PreferenceSnapshot(of: pref)
            if let reason = await apply(request) {
                failed.append(Failure(preference: pref, reason: reason))
            } else {
                succeeded.append(snapshot)
            }
        }
        return Outcome(succeeded: succeeded, failed: failed)
    }
}

/// Sentence-level comparison between a preference's current wording and its default wording.
/// Concatenating `segments.map(\.text)` always reproduces `current` verbatim.
public struct PreferenceDiff: Equatable, Sendable {
    public struct Segment: Equatable, Sendable {
        public let text: String
        public let isChanged: Bool

        public init(text: String, isChanged: Bool) {
            self.text = text
            self.isChanged = isChanged
        }
    }

    public let segments: [Segment]
    public let removedFromDefault: [String]

    /// True when some sentences were added/edited alongside retained default sentences.
    public var hasPartialHighlights: Bool {
        segments.contains(where: \.isChanged) && segments.contains { !$0.isChanged }
    }

    public init(current: String, defaultText: String) {
        let currentParts = Self.splitPreservingWhitespace(current)
        let defaultSentences = Self.trimmedSentences(defaultText)
        let currentTrimmed = Set(
            currentParts.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty })

        self.segments = currentParts.map { part in
            let core = part.trimmingCharacters(in: .whitespacesAndNewlines)
            let isChanged = !core.isEmpty && !defaultText.contains(core)
            return Segment(text: part, isChanged: isChanged)
        }
        self.removedFromDefault = defaultSentences.filter { sentence in
            !currentTrimmed.contains(sentence) && !current.contains(sentence)
        }
    }

    private static func trimmedSentences(_ text: String) -> [String] {
        splitPreservingWhitespace(text)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
    }

    /// Splits text after sentence-ending punctuation followed by space, or at newlines, keeping every character intact.
    private static func splitPreservingWhitespace(_ text: String) -> [String] {
        guard !text.isEmpty else { return [] }
        var result: [String] = []
        var start = text.startIndex
        var i = text.startIndex
        while i < text.endIndex {
            let ch = text[i]
            let next = text.index(after: i)
            if ch == "\n" {
                result.append(String(text[start..<next]))
                start = next
            } else if ".!?".contains(ch), next < text.endIndex, text[next] == " " {
                result.append(String(text[start..<next]))
                start = next
            }
            i = next
        }
        if start < text.endIndex {
            result.append(String(text[start..<text.endIndex]))
        }
        return result
    }
}
