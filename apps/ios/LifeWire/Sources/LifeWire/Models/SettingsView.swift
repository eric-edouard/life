import Foundation
import Wire

/// A setting's value as Life stores it: any JSON. The screen reads it through its `SettingControl`, never by key.
public enum SettingValue: Codable, Hashable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case list([SettingValue])
    case record([String: SettingValue])

    public init(from decoder: any Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() {
            self = .null
        } else if let b = try? c.decode(Bool.self) {
            self = .bool(b)
        } else if let n = try? c.decode(Double.self) {
            self = .number(n)
        } else if let s = try? c.decode(String.self) {
            self = .string(s)
        } else if let l = try? c.decode([SettingValue].self) {
            self = .list(l)
        } else {
            self = .record(try c.decode([String: SettingValue].self))
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .bool(let b): try c.encode(b)
        case .number(let n):
            if n == n.rounded(), abs(n) < 1e15 { try c.encode(Int(n)) } else { try c.encode(n) }
        case .string(let s): try c.encode(s)
        case .list(let l): try c.encode(l)
        case .record(let r): try c.encode(r)
        }
    }

    public var isOn: Bool { self == .bool(true) }
    public var number: Int? { if case .number(let n) = self { Int(n) } else { nil } }
    public var amount: Double? { if case .number(let n) = self { n } else { nil } }
    public var text: String? { if case .string(let s) = self { s } else { nil } }
    public var items: [SettingValue] { if case .list(let l) = self { l } else { [] } }

    /// The list with `item` in it or not, everything else as it is.
    public func with(_ item: SettingValue, isIn: Bool) -> SettingValue {
        .list(items.filter { $0 != item } + (isIn ? [item] : []))
    }

    /// The record with `part` set, or gone when nil, every other part as it is.
    public func with(part: String, _ value: SettingValue?) -> SettingValue {
        var parts = if case .record(let parts) = self { parts } else { [String: SettingValue]() }
        parts[part] = value
        return .record(parts)
    }

    /// Applies only the fields changed between `baseline` and `draft` onto `self`, preserving concurrent edits to
    /// untouched fields on `self` (and recursing into nested records).
    public func applyingEdits(from baseline: SettingValue, to draft: SettingValue) -> SettingValue {
        if draft == baseline { return self }
        guard case .record(let draftParts) = draft else { return draft }
        let baseParts: [String: SettingValue] = if case .record(let parts) = baseline { parts } else { [:] }
        var heldParts: [String: SettingValue] = if case .record(let parts) = self { parts } else { [:] }
        for key in Set(baseParts.keys).union(draftParts.keys) {
            let oldValue = baseParts[key]
            let newValue = draftParts[key]
            guard oldValue != newValue else { continue }
            if let newValue {
                if let heldValue = heldParts[key] {
                    heldParts[key] = heldValue.applyingEdits(from: oldValue ?? .null, to: newValue)
                } else {
                    heldParts[key] = newValue
                }
            } else {
                heldParts.removeValue(forKey: key)
            }
        }
        return .record(heldParts)
    }
}

/// How the screen draws a setting (`controlOf` on Life's side): decided there from its definition, so a new setting
/// needs no app release.
public enum SettingControl: Decodable, Hashable, Sendable {
    case pills
    case `switch`
    /// Whole numbers, within bounds.
    case stepper(min: Int?, max: Int?)
    /// Any number, within bounds (typed).
    case number(min: Double?, max: Double?)
    case text
    case date
    /// Free values, added and removed one by one.
    case list
    /// Some of `options`, in order.
    case multi(options: [String])
    /// A value with parts, shown on its own page.
    case page
    /// The live voice picker (opens a list of voices with samples).
    case voice
    case unknown

    private enum Keys: String, CodingKey { case kind, min, max, options }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        switch try c.decode(String.self, forKey: .kind) {
        case "pills": self = .pills
        case "switch": self = .switch
        case "stepper":
            self = .stepper(
                min: try c.decodeIfPresent(Int.self, forKey: .min), max: try c.decodeIfPresent(Int.self, forKey: .max))
        case "number":
            self = .number(
                min: try c.decodeIfPresent(Double.self, forKey: .min),
                max: try c.decodeIfPresent(Double.self, forKey: .max))
        case "text": self = .text
        case "date": self = .date
        case "list": self = .list
        case "multi": self = .multi(options: try c.decode([String].self, forKey: .options))
        case "page": self = .page
        case "voice": self = .voice
        default: self = .unknown
        }
    }
}

/// One setting as `read_settings` gives it: its words, how it is drawn, its value now and its default.
public struct Setting: Decodable, Hashable, Sendable, Identifiable {
    /// What its "i" says, and Ask Life with it.
    public struct Info: Decodable, Hashable, Sendable, Identifiable {
        public var id: String { title }
        public let title: String
        public let what: String
        public let effect: String
        public let `default`: String
        public let note: String?
    }

    public struct Choice: Decodable, Hashable, Sendable {
        public let label: String
        public let value: SettingValue
        public let agent: AgentOption?

        init(label: String, value: SettingValue, agent: AgentOption? = nil) {
            (self.label, self.value, self.agent) = (label, value, agent)
        }
    }

    public struct AgentOption: Decodable, Hashable, Sendable {
        public let account: String
        public let instanceId: String
        public let model: String
        public let modelId: String
        public let effort: String?
        /// The model id in `openRouterModels` when this option runs on OpenRouter (`pi`).
        public let openRouterModel: String?
        public let retention: OpenRouterRetention
        public let isAccepted: Bool

        private enum CodingKeys: String, CodingKey {
            case account, instanceId, model, modelId, effort, openRouterModel, retention, isAccepted
        }

        public init(
            account: String, instanceId: String, model: String, modelId: String, effort: String? = nil,
            openRouterModel: String? = nil, retention: OpenRouterRetention = .unknown, isAccepted: Bool = false
        ) {
            (self.account, self.instanceId, self.model, self.modelId, self.effort) =
                (account, instanceId, model, modelId, effort)
            (self.openRouterModel, self.retention, self.isAccepted) = (openRouterModel, retention, isAccepted)
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            account = try c.decode(String.self, forKey: .account)
            instanceId = try c.decode(String.self, forKey: .instanceId)
            model = try c.decode(String.self, forKey: .model)
            modelId = try c.decode(String.self, forKey: .modelId)
            effort = try c.decodeIfPresent(String.self, forKey: .effort)
            openRouterModel = try c.decodeIfPresent(String.self, forKey: .openRouterModel)
            retention = try c.decodeIfPresent(OpenRouterRetention.self, forKey: .retention) ?? .unknown
            isAccepted = try c.decodeIfPresent(Bool.self, forKey: .isAccepted) ?? false
        }
    }

    /// A number's word ("days", "$"), Life's: before the number when `isBefore`.
    public struct Unit: Decodable, Hashable, Sendable {
        public let word: String
        public let isBefore: Bool

        public func words(_ number: String) -> String {
            isBefore ? word + number : word == "%" ? number + word : "\(number) \(word)"
        }
    }

    /// How a change gets through: `typed` never on spoken words, `confirm` only after "Are you sure?", `disable`
    /// confirmed when turning the service off, `leaves` typed and confirmed when it widens what leaves the Mac,
    /// `developer` for the developer.
    public enum Rule: String, UnknownTolerant, Sendable {
        case typed, confirm, disable, leaves, developer
        case unknown
    }

    /// One sound a notification can play.
    public struct Sound: Decodable, Hashable, Sendable, Identifiable {
        public let id: String
        public let name: String
    }

    public var id: String { key }
    public let key: String
    public let label: String
    /// Every other name search finds it by: Life's own label and the older ones (`SettingNames`).
    private let otherNames: [String]
    public let caption: String?
    public let section: String
    public let choices: [Choice]?
    public let control: SettingControl
    public let editor: SettingEditor?
    public let needs: String?
    public let isUnavailable: Bool
    public let `default`: SettingValue
    public let value: SettingValue
    public let isChanged: Bool
    public let rules: [Rule]
    public let info: Info?
    /// Absent: the bare number.
    public let unit: Unit?
    /// Its default is read live (a provider Life picks): a reset of a set one asks "Are you sure?".
    public let hasLiveDefault: Bool
    /// Every sound a notification can play, on `phone.notificationSounds` alone.
    public let sounds: [Sound]?
    /// Only on a read of `todoList` or `appointmentsCalendar` alone, from a computer that checks it.
    public let destinationAccess: DestinationAccess?

    private enum Keys: String, CodingKey {
        case key, label, caption, section, choices, control, `default`, value, isChanged, rules, info, unit,
            hasLiveDefault, isUnavailable, needs, sounds, destinationAccess
    }

    /// A row of pills Life defines outside `read_settings` (`DefaultRow`): its default not set, no rules, no unit.
    init(
        key: String, label: String, caption: String?, section: String, choices: [Choice], value: SettingValue,
        info: Info
    ) {
        (self.key, self.label, self.caption, self.section, self.choices, self.control) =
            (key, label, caption, section, choices, .pills)
        otherNames = []
        needs = nil
        editor = nil
        sounds = nil
        destinationAccess = nil
        isUnavailable = false
        (self.default, self.value, isChanged, rules, self.info, unit, hasLiveDefault) =
            (.null, value, value != .null, [], info, nil, false)
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        needs = try c.decodeIfPresent(String.self, forKey: .needs)
        sounds = try c.decodeIfPresent([Sound].self, forKey: .sounds)
        destinationAccess = try c.decodeIfPresent(DestinationAccess.self, forKey: .destinationAccess)
        key = try c.decode(String.self, forKey: .key)
        let given = try c.decode(String.self, forKey: .label)
        let named = SettingNames.all[key]
        label = named?.name ?? given
        otherNames = [given] + (named?.also ?? [])
        caption = try c.decodeIfPresent(String.self, forKey: .caption)
        section = try c.decode(String.self, forKey: .section)
        let names = SettingNames.choices[key] ?? [:]
        choices = try c.decodeIfPresent([Choice].self, forKey: .choices)?.map {
            Choice(label: names[$0.label] ?? $0.label, value: $0.value, agent: $0.agent)
        }
        control = try c.decodeIfPresent(SettingControl.self, forKey: .control) ?? .unknown
        struct ControlEditor: Decodable { let editor: SettingEditor? }
        editor = try c.decodeIfPresent(ControlEditor.self, forKey: .control)?.editor
        // A key Life leaves out is null: not set.
        `default` = try c.decodeIfPresent(SettingValue.self, forKey: .default) ?? .null
        value = try c.decodeIfPresent(SettingValue.self, forKey: .value) ?? .null
        isChanged = try c.decode(Bool.self, forKey: .isChanged)
        rules = try c.decodeIfPresent([Rule].self, forKey: .rules) ?? []
        info = try c.decodeIfPresent(Info.self, forKey: .info)
        unit = try c.decodeIfPresent(Unit.self, forKey: .unit)
        hasLiveDefault = try c.decodeIfPresent(Bool.self, forKey: .hasLiveDefault) ?? false
        isUnavailable =
            try c.decodeIfPresent(Bool.self, forKey: .isUnavailable)
            ?? (value == .null && !isChanged && self.default != .null)
    }

    /// Whether changing it to `next` (`.null`: its reset) needs his "Are you sure?" first: any destructive change
    /// (`destructiveChange(to:)`, including `disable` shutdowns, structured resets, and list removals); `confirm`; or
    /// `leaves` when it widens what leaves the Mac (anything but off or a narrower list, a reset read as its default),
    /// or resets a set one whose default is live.
    public func needsConfirm(to next: SettingValue) -> Bool {
        if destructiveChange(to: next) != nil { return true }
        if rules.contains(.confirm) { return true }
        guard rules.contains(.leaves) else { return false }
        if next == .null, hasLiveDefault, value != .null { return true }
        switch next == .null ? self.default : next {
        case .null, .bool(false): return false
        case .list(let after): return after.contains { !value.items.contains($0) }
        case let after: return after != value
        }
    }

    /// The destructive change being confirmed; service shutdowns are named by Life's rule, never a key in the app.
    public enum DestructiveChange: Equatable, Sendable {
        case reset, remove(String), turnOff, removeCap
    }

    public func destructiveChange(to next: SettingValue) -> DestructiveChange? {
        let after = next == .null ? self.default : next
        guard after != value else { return nil }
        let hasValue = Self.words(value) != nil
        if rules.contains(.disable), case .number = value, after == .null { return .removeCap }
        if rules.contains(.disable), hasValue, value != .bool(false), value != .string("off"),
            after == .null || after == .bool(false) || after == .string("off")
        {
            return .turnOff
        }
        if next == .null, hasValue {
            switch control {
            case .page, .list, .multi, .text, .date: return .reset
            default: break
            }
        }
        if control == .page {
            let lost = Self.lostValues(from: value, to: next)
            if !lost.isEmpty { return Self.words(next) == nil ? .reset : .remove(lost.joined(separator: ", ")) }
        }
        if control == .list, case .list(let afterList) = next {
            let removed = value.items.filter { !afterList.contains($0) }
            if !removed.isEmpty {
                let items = removed.compactMap(words).joined(separator: ", ")
                return .remove(items.isEmpty ? label : items)
            }
        }
        if next == .string(""), hasValue, control == .text || control == .date { return .reset }
        return nil
    }

    /// Page editors change values in place; only missing keys and shorter collections lose information.
    private static func lostValues(from before: SettingValue, to after: SettingValue) -> [String] {
        switch (before, after) {
        case (.record(let old), .record(let new)):
            return old.keys.sorted().flatMap { key -> [String] in
                guard let next = new[key] else { return [key] }
                return lostValues(from: old[key] ?? .null, to: next).map { "\(key).\($0)" }
            }
        case (.list(let old), .list(let new)):
            // Match unchanged entries first so reordering never looks like removal of their optional fields.
            var remaining = new
            let changed = old.filter { item in
                guard let index = remaining.firstIndex(of: item) else { return true }
                remaining.remove(at: index)
                return false
            }
            let removed = changed.suffix(max(0, old.count - new.count)).compactMap(Self.words)
            return removed + zip(changed, remaining).flatMap { lostValues(from: $0, to: $1) }
        default: return []
        }
    }

    /// Whether Settings lists it: a Pendant's only with one, and never how the chat list groups chats or no-pendant,
    /// whose controls live on their own pages.
    public func isVisible(hasPendant: Bool) -> Bool {
        !RecordingPrivacy.keys.contains(key) && key != PhoneSettingValues.Key.messagingRows
            && key != PhoneSettingValues.Key.noPendant && (needs != "pendant" || hasPendant)
    }

    public func differs(_ shown: SettingValue) -> Bool { shown == value ? isChanged : shown != self.default }

    /// Named choices for a structured value replace its raw editor or inline catalog.
    public var menuChoices: [Choice]? {
        guard let choices, !choices.isEmpty else { return nil }
        guard
            control == .page
                || (control == .pills
                    && choices.contains(where: {
                        if case .record = $0.value { return true }
                        return false
                    }))
        else { return nil }
        return choices
    }

    /// A value in words: a choice's label, a number with its unit, on or off, a list's items. Nil when not set.
    public func words(_ value: SettingValue) -> String? {
        if let choice = choices?.first(where: { $0.value == value }) { return choice.label }
        if case .list(let items) = value, choices != nil, !items.isEmpty {
            return items.compactMap { words($0) }.joined(separator: ", ")
        }
        if case .number = value, let unit, let number = Self.words(value) { return unit.words(number) }
        // A sound is stored by its id, which says nothing to him.
        if let sounds, case .record(let kinds) = value {
            let names = Set(kinds.values.compactMap(\.text)).map { id in
                id == "default" ? "Default" : sounds.first { $0.id == id }?.name ?? "Unknown"
            }
            return names.isEmpty ? nil : Set(names).sorted().joined(separator: ", ")
        }
        return Self.words(value)
    }

    /// What leaving it empty means, in words.
    public var unsetWords: String { SettingNames.unset[key] ?? "Not set" }

    /// Its value on the root's line, or nil when it has no short form there.
    var short: String? {
        switch control {
        case .pills, .switch, .stepper, .number, .voice: words(value)
        case .list, .multi: value.items.isEmpty ? nil : unit?.words("\(value.items.count)")
        case .text, .date, .page, .unknown: nil
        }
    }

    public static func words(_ value: SettingValue) -> String? {
        switch value {
        case .null: nil
        case .bool(let b): b ? "On" : "Off"
        case .number(let n): n == n.rounded() ? "\(Int(n))" : "\(n)"
        case .string(let s): s.isEmpty ? nil : s
        case .list(let l): l.isEmpty ? nil : l.compactMap(words).joined(separator: ", ")
        case .record(let r):
            r.isEmpty
                ? nil
                : r.keys.sorted().compactMap { k in words(r[k] ?? .null).map { "\(k) \($0)" } }
                    .joined(separator: ", ")
        }
    }

    /// What a search finds it by: its names, old ones too, its caption and its "i".
    public var searchedNames: [String] { otherNames + [label, caption ?? "", info?.what ?? ""] }
}

/// Timestamped, sanitized AI accounts overview shared by `read_settings` (phone) and `life app` (Mac/Windows).
public struct AIAccountsOverview: Decodable, Sendable, Equatable {
    public enum Source: String, UnknownTolerant, Sendable {
        case custom
        case handOver = "hand_over"
        case inheritedAgents = "inherited_agents"
        case inheritedSetup = "inherited_setup"
        case memoryOnly = "memory_only"
        case unset
        case unknown
    }

    public enum SwitchStatus: String, UnknownTolerant, Sendable {
        case pending, failed, unknown
    }

    public struct Memory: Decodable, Sendable, Equatable {
        /// The memory's own login's reading, never one of `accounts`; nil when unknown.
        public struct Usage: Decodable, Sendable, Equatable {
            public let usedPercent: Double
            public let resetsAt: Date?
        }

        public let provider: String
        public let engine: String?
        public let status: String?
        public let isPausedReserve: Bool?
        public let usage: Usage?

        /// The provider's display name when Memory AI is set up; nil when deferred ("Not set up") or blank.
        public var configuredProvider: String? {
            let trimmed = provider.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty, trimmed.caseInsensitiveCompare("Not set up") != .orderedSame else { return nil }
            return trimmed
        }
    }

    public struct SwitchState: Decodable, Sendable, Equatable {
        public let status: SwitchStatus
        public let target: String
        public let reason: String
    }

    public struct AskLife: Decodable, Sendable, Equatable {
        public let effective: String
        public let configured: String
        public let source: Source
        public let hasNoAccount: Bool?
        /// The row of `accounts` it runs on.
        public let instanceId: String?
        public let status: String?
        public let `switch`: SwitchState?
        /// Its account is known not to run. Nil is no proof that it does: nothing may have been read.
        public let isUnready: Bool?
        /// Why it is off; nil while it is on, and from a computer that doesn't say.
        public let setup: Setup?

        public enum Setup: String, UnknownTolerant, Sendable {
            case needed, paused, unknown
        }
    }

    public struct Agents: Decodable, Sendable, Equatable {
        public let effective: String
        public let configured: String
        public let hasNoAccount: Bool?
        public let instanceId: String?
        public let status: String?
    }

    public let at: String
    public let choicesAt: String?
    public let memory: Memory
    public let askLife: AskLife
    public let agents: Agents
    public let backup: String?
    /// The backup's own account, a row of `accounts`; nil when none is chosen, or from a computer that names it alone.
    public let backupInstanceId: String?
    /// Each signed-in account's plan usage; nil before T3 is read.
    public let accounts: [AccountPlanUsage]?
    public let privacy: Activity?

    public struct Activity: Decodable, Sendable, Equatable {
        public struct Attempt: Decodable, Sendable, Equatable {
            public let at: Date
            public let recipient: String
            public let categories: [String]
            public let outcome: String

            public var materials: String {
                switch categories {
                case ["text"]: "Text"
                case ["image"]: "Pictures"
                case ["text", "image"], ["image", "text"]: "Text and pictures"
                default: "Unknown"
                }
            }
        }

        public let events: [Attempt]
        public let coverage: String
        public let since: Date?
    }
}

/// Whether an OpenRouter model's hosts promise zero data retention, as reported by the server.
public enum OpenRouterRetention: String, UnknownTolerant, Hashable, Sendable {
    case nothing
    case flagged
    case noPromise
    case unknown

    public var mayKeepCopy: Bool { self == .flagged || self == .noPromise }
    public var keepsNothing: Bool { self == .nothing }
}

/// One model in OpenRouter's live catalog, ready for the model picker.
public struct OpenRouterCatalogModel: Decodable, Sendable, Equatable, Identifiable {
    public let contextLength: Int
    public let hostCount: Int
    public let hosts: [String]
    public let id: String
    public let inputPerM: Double
    public let isRecommended: Bool
    public let maker: String
    public let name: String
    public let outputPerM: Double
    public let priceMultiple: Double?
    public let tier: String
    public let retention: OpenRouterRetention
    public let isAccepted: Bool

    private enum CodingKeys: String, CodingKey {
        case contextLength, hostCount, hosts, id, inputPerM, isRecommended, maker, name, outputPerM,
            priceMultiple, tier, retention, isAccepted
    }

    public init(
        id: String, name: String, maker: String, tier: String,
        priceMultiple: Double? = nil, inputPerM: Double = 0, outputPerM: Double = 0,
        contextLength: Int = 0, hostCount: Int = 0, hosts: [String] = [],
        isRecommended: Bool = false, retention: OpenRouterRetention = .unknown, isAccepted: Bool = false
    ) {
        self.id = id
        self.name = name
        self.maker = maker
        self.tier = tier
        self.priceMultiple = priceMultiple
        self.inputPerM = inputPerM
        self.outputPerM = outputPerM
        self.contextLength = contextLength
        self.hostCount = hostCount
        self.hosts = hosts
        self.isRecommended = isRecommended
        self.retention = retention
        self.isAccepted = isAccepted
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        contextLength = try c.decode(Int.self, forKey: .contextLength)
        hostCount = try c.decode(Int.self, forKey: .hostCount)
        hosts = try c.decode([String].self, forKey: .hosts)
        id = try c.decode(String.self, forKey: .id)
        inputPerM = try c.decode(Double.self, forKey: .inputPerM)
        isRecommended = try c.decode(Bool.self, forKey: .isRecommended)
        maker = try c.decode(String.self, forKey: .maker)
        name = try c.decode(String.self, forKey: .name)
        outputPerM = try c.decode(Double.self, forKey: .outputPerM)
        priceMultiple = try c.decodeIfPresent(Double.self, forKey: .priceMultiple)
        tier = try c.decode(String.self, forKey: .tier)
        retention = try c.decodeIfPresent(OpenRouterRetention.self, forKey: .retention) ?? .unknown
        isAccepted = try c.decodeIfPresent(Bool.self, forKey: .isAccepted) ?? false
    }
}

/// An OpenRouter model Life paused because its retention promise changed or could not be checked.
public struct OpenRouterPause: Decodable, Sendable, Equatable, Identifiable {
    public enum Use: String, UnknownTolerant, Hashable, Sendable {
        case memory, agents, unknown
    }

    public enum Reason: String, UnknownTolerant, Hashable, Sendable {
        case retention, unchecked, unknown
    }

    public var id: String { "\(use.rawValue):\(model)" }
    public let use: Use
    public let model: String
    public let name: String
    public let reason: Reason

    public init(use: Use, model: String, name: String, reason: Reason) {
        (self.use, self.model, self.name, self.reason) = (use, model, name, reason)
    }
}

/// Life's answer to `read_settings`: the sections in the screen's order, every setting, and the parts beside them
/// (`SettingsParts.swift`), each none when the read is narrowed to a section or key that leaves it out.
public struct SettingsView: Decodable, Sendable, Equatable, ParsedRead, NamesParties, VersionedRead {
    public let version: String?
    public let analyticsSince: Int64?
    public let diagnosticsSince: Int64?
    public let reportingUnanswered: Bool?
    public let aiOverview: AIAccountsOverview?
    public let openRouterModels: [OpenRouterCatalogModel]?
    public let openRouterPauses: [OpenRouterPause]?
    public let automation: Automation?
    public let yesterday: YesterdayNotifications?
    public let myConversationsNeeds: String?
    /// His areas and projects, which AI by project picks from; nil from a computer that sends no names.
    public let agentScopes: [AgentScopeName]?

    public struct Section: Decodable, Hashable, Sendable, Identifiable {
        public let id: String
        public let title: String
    }

    public struct PluginSummary: Decodable, Hashable, Sendable, Identifiable {
        public let id: String
        public let name: String
        public let description: String?
        public let appearance: IntegrationAppearance?
        public let capabilities: [String]?
        public let error: String?
        public let isEnabled: Bool
        public let isPendingApproval: Bool
        public let missingSecrets: [String]?
        public let needsApproval: Bool?
        public let reads: [String]?
        public let talksTo: [String]?

        public init(
            id: String, name: String, description: String? = nil, appearance: IntegrationAppearance? = nil,
            capabilities: [String]? = nil, error: String? = nil,
            isEnabled: Bool, isPendingApproval: Bool = false,
            missingSecrets: [String]? = nil, needsApproval: Bool? = nil,
            reads: [String]? = nil, talksTo: [String]? = nil
        ) {
            self.id = id
            self.name = name
            self.description = description
            self.appearance = appearance
            self.capabilities = capabilities
            self.error = error
            self.isEnabled = isEnabled
            self.isPendingApproval = isPendingApproval
            self.missingSecrets = missingSecrets
            self.needsApproval = needsApproval
            self.reads = reads
            self.talksTo = talksTo
        }
    }

    public let sections: [Section]
    public let settings: [Setting]
    public let plugins: [PluginSummary]
    /// The voices he can talk with live; empty from a read of other settings.
    public let liveVoice: [LiveVoiceProvider]
    public let macSteps: [MacStep]
    public let macStepWords: MacStepWords?
    /// Nil from a narrowed read.
    public let setupSteps: [ListedSetupStep]?
    public let pairedApps: [PairedApp]
    /// Where an assistant (Claude, ChatGPT, any MCP client) adds Life: the connector's `/mcp` on its web address. Nil
    /// while only his computer reaches it, or outside Devices and pairing.
    public let connectorAddress: URL?
    /// When the pairing code still waiting to be typed runs out; nil when there is none.
    public let openPairingExpiresAt: Date?
    /// The same of a code that too many wrong tries ended early.
    public let lockedPairingExpiresAt: Date?
    /// The same of the code last used, however long ago.
    public let usedPairingExpiresAt: Date?
    public let profile: ProfileSummary?
    /// What this computer looks like on the phone (`host/platform/computer-mac.ts`); nil outside Your Mac.
    public struct StorageEncryption: Decodable, Equatable, Sendable {
        public let state: String
        public let reason: String?
        public let mac: Bool?
        public let canEncrypt: Bool?
        /// Encrypted, but the Mac shows a password window after each restart until the phone approves once.
        public let asksAtRestart: Bool?
        /// Why this computer can never encrypt, in the words to show.
        public let cannotEncrypt: String?
        public let swappedAt: Int64?
        public let originalBytes: Int64?
        public let missingBytes: Int64?
        public let failed: Bool?
    }
    public let storageEncryption: StorageEncryption?
    public let hostComputer: HostComputer?

    /// `read_settings`' `hostComputer`.
    public struct HostComputer: Codable, Sendable, Equatable {
        public enum Shape: String, Codable, UnknownTolerant, Sendable { case laptop, mini, unknown }

        public let shape: Shape
        /// Nil when unknown; false on a Mac mini with no screen attached.
        public let hasScreen: Bool?

        public init(shape: Shape, hasScreen: Bool? = nil) {
            (self.shape, self.hasScreen) = (shape, hasScreen)
        }
    }

    /// What never sleep is doing on his computer now (Your Mac's live line); nil outside that section.
    public let hostPower: HostPower?

    /// `read_settings`' `hostPower` (`readHostPower`, `host/platform/never-sleep.ts`).
    public struct HostPower: Decodable, Sendable, Equatable {
        /// `on`, `off`, `battery`, `heat`, `pluggedIn`, `unplugged` or `stillHeld`.
        public let state: String
        public let isHeld: Bool
        public let isOnBattery: Bool?
        public let battery: Int?
        public let isPluggedInOnly: Bool?
        public let hasBattery: Bool?

        public var offersClosedLid: Bool { isPluggedInOnly == true && hasBattery == true }
    }

    /// Screen lock and still capability on his computer (macOS and Windows); nil outside Your Mac/computer.
    public let hostScreen: HostScreen?

    /// `read_settings`' `hostScreen` (`readDefaultHost`, `host/setup/settings-view.ts`).
    public struct HostScreen: Decodable, Sendable, Equatable {
        /// Nil: the computer couldn't read it. Only an explicit false is open.
        public let isLocked: Bool?
        /// Whether this host can take screen stills (`life-screen still`).
        public let givesStills: Bool

        public init(isLocked: Bool? = nil, givesStills: Bool = false) {
            (self.isLocked, self.givesStills) = (isLocked, givesStills)
        }
    }

    /// What unlock from iPhone holds on his Mac now; nil outside Your Mac or on Windows.
    public let hostUnlock: HostUnlock?

    /// `read_settings`' `hostUnlock` (`readUnlock`, `host/platform/unlock-mac.ts`).
    public struct HostUnlock: Decodable, Sendable, Equatable {
        /// Nil: the computer couldn't read it. Only an explicit false is open.
        public let isLocked: Bool?
    }

    /// Mac local speech model consent & download status; nil on Windows or when not applicable.
    public let speechModels: SpeechModelsState?

    /// `read_settings`' `speechModels` (`readVoiceRecognition`, `host/processes/voice-recognition.ts`).
    public struct SpeechModelsState: Decodable, Sendable, Equatable {
        public let state: String
        public let mode: String?
        public let downloadBytes: Int?
        public let requiredFreeGb: Int?
        public let line: String?
        public let percent: Int?
        public let reason: String?

        public init(
            state: String, mode: String? = nil, downloadBytes: Int? = nil, requiredFreeGb: Int? = nil,
            line: String? = nil, percent: Int? = nil, reason: String? = nil
        ) {
            self.state = state
            self.mode = mode
            self.downloadBytes = downloadBytes
            self.requiredFreeGb = requiredFreeGb
            self.line = line
            self.percent = percent
            self.reason = reason
        }
    }

    /// What Computer alerts draws; nil from a read without it.
    public let nightlyReport: NightlyReport?

    /// Reversible Hide in Life summary (`Settings → Privacy → Hidden`, V10); nil from older hosts or narrowed reads.
    public let hiddenInLife: HiddenInLife?

    /// Who and what has a notification sound of its own (Settings > Sounds); nil from a narrowed read.
    public let ownSounds: OwnSounds?

    /// The people, chats and messaging apps with their own sound: a sound's id, or `default`.
    public struct OwnSounds: Decodable, Sendable, Equatable {
        public struct Person: Decodable, Sendable, Equatable, Identifiable {
            public var id: String { ref }
            public let ref: String
            public let name: String
            public let partyKind: Party.Kind?
            public let picture: Party.Picture?
            public let sound: String
        }

        public struct Chat: Decodable, Sendable, Equatable, Identifiable {
            public var id: ChatRef { ref }
            public let ref: ChatRef
            public let name: String
            public let source: String
            public let isGroup: Bool
            public let partyKind: Party.Kind?
            public let picture: Party.Picture?
            public let sound: String
        }

        public let people: [Person]
        public let chats: [Chat]
        /// By messaging app (`whatsapp`).
        public let sources: [String: String]
    }

    /// People, chats and matters currently hidden in Life (never shown on the parent Settings or Privacy page).
    public struct HiddenInLife: Decodable, Sendable, Equatable {
        public struct Picture: Decodable, Sendable, Equatable {
            public let id: String
            public init(id: String) { self.id = id }
        }

        public struct Person: Decodable, Sendable, Equatable, Identifiable {
            public var id: String { ref }
            public let ref: String
            public let name: String
            public let partyKind: Party.Kind?
            public let picture: Picture?
            public let waitingCount: Int

            public init(
                ref: String, name: String, partyKind: Party.Kind? = nil, picture: Picture? = nil, waitingCount: Int = 0
            ) {
                (self.ref, self.name, self.partyKind, self.picture, self.waitingCount) =
                    (ref, name, partyKind, picture, waitingCount)
            }
        }

        public struct Chat: Decodable, Sendable, Equatable, Identifiable {
            public var id: String { ref }
            public let ref: String
            public let name: String
            public let source: String
            public let isGroup: Bool
            public let partyKind: Party.Kind?
            public let picture: Picture?
            public let waitingCount: Int

            public init(
                ref: String, name: String, source: String, isGroup: Bool = false, partyKind: Party.Kind? = nil,
                picture: Picture? = nil, waitingCount: Int = 0
            ) {
                (self.ref, self.name, self.source, self.isGroup, self.partyKind, self.picture, self.waitingCount) =
                    (ref, name, source, isGroup, partyKind, picture, waitingCount)
            }
        }

        public struct Matter: Decodable, Sendable, Equatable, Identifiable {
            public let id: String
            public let name: String
            public let waitingCount: Int

            public init(id: String, name: String, waitingCount: Int = 0) {
                (self.id, self.name, self.waitingCount) = (id, name, waitingCount)
            }
        }

        public let people: [Person]
        public let chats: [Chat]
        public let matters: [Matter]
        /// Matter IDs implicitly hidden because they are linked to a hidden person (separate from explicit `matters`).
        public let affectedMatters: [String]

        private enum CodingKeys: String, CodingKey {
            case people, chats, matters, affectedMatters
        }

        public init(
            people: [Person] = [], chats: [Chat] = [], matters: [Matter] = [], affectedMatters: [String] = []
        ) {
            (self.people, self.chats, self.matters, self.affectedMatters) = (people, chats, matters, affectedMatters)
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            people = try c.decodeIfPresent([Person].self, forKey: .people) ?? []
            chats = try c.decodeIfPresent([Chat].self, forKey: .chats) ?? []
            matters = try c.decodeIfPresent([Matter].self, forKey: .matters) ?? []
            affectedMatters = try c.decodeIfPresent([String].self, forKey: .affectedMatters) ?? []
        }

        public var isEmpty: Bool { people.isEmpty && chats.isEmpty && matters.isEmpty && affectedMatters.isEmpty }
        public var personRefs: Set<String> { Set(people.map(\.ref)) }
        public var chatRefs: Set<String> { Set(chats.map(\.ref)) }
        /// Explicitly hidden matter IDs (shown in Settings → Privacy → Hidden and on a matter's own Hide/Show control).
        public var matterIDs: Set<String> { Set(matters.map(\.id)) }
        /// Explicit hidden matters plus matters linked to hidden people (`affectedMatters`).
        public var allHiddenMatterIDs: Set<String> { Set(matters.map(\.id)).union(affectedMatters) }
        /// Cached picture IDs of hidden people and chats, for cache eviction.
        public var pictureIDs: Set<String> {
            Set(people.compactMap(\.picture?.id) + chats.compactMap(\.picture?.id))
        }

        /// Returns a copy guaranteed to include `target` (used as fallback during hide if a settings refresh fails).
        public func including(_ target: HiddenInLifeTarget) -> Self {
            switch target {
            case .person(let ref, let name):
                guard !personRefs.contains(ref) else { return self }
                return Self(
                    people: people + [Person(ref: ref, name: name)],
                    chats: chats, matters: matters, affectedMatters: affectedMatters)
            case .chat(let ref, let name):
                guard !chatRefs.contains(ref.description) else { return self }
                return Self(
                    people: people,
                    chats: chats + [Chat(ref: ref.description, name: name, source: ref.source)],
                    matters: matters, affectedMatters: affectedMatters)
            case .matter(let id, let name):
                guard !matterIDs.contains(id) else { return self }
                return Self(
                    people: people, chats: chats,
                    matters: matters + [Matter(id: id, name: name)],
                    affectedMatters: affectedMatters)
            }
        }

        /// Whether a ref (`person:...`, `chat:...`, `matter_...`) is hidden directly or via `affectedMatters`.
        public func hides(ref: String) -> Bool {
            guard !isEmpty else { return false }
            return personRefs.contains(ref) || allHiddenMatterIDs.contains(ref) || chatRefs.contains(ref)
        }

        /// Whether a matter ID is hidden explicitly or linked to a hidden person (`affectedMatters`).
        public func hides(matterID: String) -> Bool {
            allHiddenMatterIDs.contains(matterID)
        }

        /// Whether a card belongs to any hidden person, chat, or matter (including `affectedMatters`).
        public func hides(card: RequestForOwner) -> Bool {
            guard !isEmpty else { return false }
            let hiddenPeople = personRefs
            let hiddenChats = chatRefs
            let hiddenMatters = allHiddenMatterIDs
            if let matterID = card.matter?.id, hiddenMatters.contains(matterID) { return true }
            if let partyRef = card.matter?.onlyParty?.ref, hiddenPeople.contains(partyRef) { return true }
            if (card.onMatters ?? []).contains(where: { hiddenMatters.contains($0.id) }) { return true }
            if (card.ridesOn?.matterIds ?? []).contains(where: { hiddenMatters.contains($0) }) { return true }
            if let partyRef = card.networkIdentity?.party?.ref, hiddenPeople.contains(partyRef) { return true }
            if let mailRef = card.mailParty?.ref, hiddenPeople.contains(mailRef) { return true }
            if let chatRef = card.chatPage?.chatRef?.description, hiddenChats.contains(chatRef) { return true }
            if let personRef = card.chatPage?.person, hiddenPeople.contains(personRef) { return true }
            if let subject = card.subject, hides(ref: subject) { return true }
            if card.likelyPeople.contains(where: { hiddenPeople.contains($0.ref) }) { return true }
            if (card.suggestedPeople ?? []).contains(where: { hiddenPeople.contains($0.ref) }) { return true }
            if (card.voiceGuesses ?? []).contains(where: { hiddenPeople.contains($0.person.ref) }) { return true }
            return false
        }

        /// Whether a single chat is hidden: canonical `read_settings` wins once loaded, falling back to `loadedMark`
        /// only before settings load.
        public static func isChatHidden(_ canonical: Self?, ref: ChatRef, loadedMark: Bool) -> Bool {
            canonical.map { $0.chatRefs.contains(ref.description) } ?? loadedMark
        }

        /// Whether a person is hidden: canonical `read_settings` wins once loaded, falling back to `loadedMark` only
        /// before settings load.
        public static func isPersonHidden(_ canonical: Self?, ref: String, loadedMark: Bool) -> Bool {
            canonical.map { $0.personRefs.contains(ref) } ?? loadedMark
        }

        /// Whether a chat target is hidden (directly or via its 1:1 person): canonical `read_settings` overrides stale
        /// loaded flags after unhide while still using loaded chat metadata to identify the chat's person.
        public static func isChatTargetHidden(
            _ canonical: Self?,
            target: ChatPageTarget,
            loadedChat: ChatPageChat? = nil,
            heldRowPerson: String? = nil
        ) -> Bool {
            if let canonical {
                let hiddenPeople = canonical.personRefs
                let hiddenChats = canonical.chatRefs
                if let person = loadedChat?.person, hiddenPeople.contains(person) { return true }
                if let notify = loadedChat?.personNotify, hiddenPeople.contains(notify.person) { return true }
                if loadedChat?.merged?.contains(where: { hiddenChats.contains($0.ref.description) }) == true {
                    return true
                }
                switch target {
                case .chat(let ref):
                    if hiddenChats.contains(ref.description) { return true }
                    if let heldRowPerson, hiddenPeople.contains(heldRowPerson) { return true }
                    return false
                case .person(let ref):
                    return hiddenPeople.contains(ref)
                }
            }
            return loadedChat?.marks.hiddenInLife == true || loadedChat?.personNotify?.hiddenInLife == true
        }

        /// Whether a running or finished worker turn belongs to a hidden or person-linked matter.
        public func hides(work: AgentWork) -> Bool {
            work.matter.map(allHiddenMatterIDs.contains) == true
        }

        /// Running agent work visible on badges/widgets (never includes hidden or person-linked matters).
        public func visibleRunningWork(in work: AgentWorkNow) -> [AgentWork] {
            work.running.filter { !hides(work: $0) }
        }

        /// Whether a thread entry references a hidden matter (explicit or person-linked) or hidden subject ref.
        public func hides(entryMatter: String?, handedMatters: [String] = [], refs: [String] = []) -> Bool {
            guard !isEmpty else { return false }
            let hiddenMatters = allHiddenMatterIDs
            if let entryMatter, hiddenMatters.contains(entryMatter) { return true }
            if handedMatters.contains(where: { hiddenMatters.contains($0) }) { return true }
            if refs.contains(where: { hides(ref: $0) }) { return true }
            return false
        }

        /// Immutable metadata of a thread entry used to evaluate delivered/incoming notifications off-actor.
        public struct EntryLink: Sendable, Equatable {
            public let matter: String?
            public let handedMatters: [String]
            public let refs: [String]

            public init(matter: String? = nil, handedMatters: [String] = [], refs: [String] = []) {
                (self.matter, self.handedMatters, self.refs) = (matter, handedMatters, refs)
            }
        }

        /// Whether a notification belongs to any hidden subject (never relaxed by temporary reveal).
        public func hidesNotification(
            route: NotificationRoute?,
            userInfo: [AnyHashable: Any],
            cardsByRef: [String: RequestForOwner] = [:],
            cardsByPushId: [String: RequestForOwner] = [:],
            entriesById: [Int: EntryLink] = [:]
        ) -> Bool {
            guard !isEmpty else { return false }
            if let card = OwnerRequestNotification.card(in: userInfo), hides(card: card) {
                return true
            }
            if let chat = userInfo["chat"] as? String, chatRefs.contains(chat) { return true }
            if let chat = userInfo[ChatMessageNotification.chatRefKey] as? String, chatRefs.contains(chat) {
                return true
            }
            if let person = userInfo["person"] as? String, personRefs.contains(person) { return true }
            if let matter = userInfo["matter"] as? String, allHiddenMatterIDs.contains(matter) { return true }
            if case .chatMessage(_, let chatRef, _, _)? = route, let chatRef, chatRefs.contains(chatRef) {
                return true
            }
            if let payload = ChatMessageNotification.payload(in: userInfo) {
                if chatRefs.contains(payload.chatRef) { return true }
                if let person = payload.person, personRefs.contains(person) { return true }
            }
            if case .requestForOwner(let pushId, _, _, _, _)? = route {
                let ref = OwnerRequestNotification.shownRef(in: userInfo)
                if let existing = ref.flatMap({ cardsByRef[$0] }) ?? cardsByPushId[pushId], hides(card: existing) {
                    return true
                }
            }
            if case .thread(_, let entryId, _, _)? = route {
                let ids = [entryId, userInfo[ThreadNotification.holderKey] as? Int].compactMap(\.self)
                if ids.contains(where: { id in
                    entriesById[id].map {
                        hides(entryMatter: $0.matter, handedMatters: $0.handedMatters, refs: $0.refs)
                    }
                        == true
                }) {
                    return true
                }
            }
            return false
        }
    }

    private enum CodingKeys: String, CodingKey {
        case analyticsSince, diagnosticsSince
        case version, reportingUnanswered, aiOverview, openRouterModels, openRouterPauses, sections, settings, macSteps,
            macStepWords,
            pairedApps, connectorAddress, profile, storageEncryption, hostComputer, hostPower, hostScreen, hostUnlock,
            speechModels,
            automation, yesterday, setupSteps, agentScopes, myConversationsNeeds, openPairingExpiresAt,
            lockedPairingExpiresAt, usedPairingExpiresAt, hiddenInLife, ownSounds, nightlyReport, plugins, liveVoice
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        version = try c.decodeIfPresent(String.self, forKey: .version)
        analyticsSince = try c.decodeIfPresent(Int64.self, forKey: .analyticsSince)
        diagnosticsSince = try c.decodeIfPresent(Int64.self, forKey: .diagnosticsSince)
        reportingUnanswered = try c.decodeIfPresent(Bool.self, forKey: .reportingUnanswered)
        aiOverview = try c.decodeIfPresent(AIAccountsOverview.self, forKey: .aiOverview)
        openRouterModels = try c.decodeIfPresent([OpenRouterCatalogModel].self, forKey: .openRouterModels)
        openRouterPauses = try c.decodeIfPresent([OpenRouterPause].self, forKey: .openRouterPauses)
        automation = try c.decodeIfPresent(Automation.self, forKey: .automation)
        yesterday = try c.decodeIfPresent(YesterdayNotifications.self, forKey: .yesterday)
        myConversationsNeeds = try c.decodeIfPresent(String.self, forKey: .myConversationsNeeds)
        agentScopes = try c.decodeIfPresent([AgentScopeName].self, forKey: .agentScopes)
        hiddenInLife = try c.decodeIfPresent(HiddenInLife.self, forKey: .hiddenInLife)
        ownSounds = try c.decodeIfPresent(OwnSounds.self, forKey: .ownSounds)
        nightlyReport = try c.decodeIfPresent(NightlyReport.self, forKey: .nightlyReport)
        sections = try c.decode([Section].self, forKey: .sections)
        plugins = try c.decodeIfPresent([PluginSummary].self, forKey: .plugins) ?? []
        liveVoice = try c.decodeIfPresent([LiveVoiceProvider].self, forKey: .liveVoice) ?? []
        macSteps = try c.decodeIfPresent([MacStep].self, forKey: .macSteps) ?? []
        setupSteps = try c.decodeIfPresent([ListedSetupStep].self, forKey: .setupSteps)
        macStepWords = try c.decodeIfPresent(MacStepWords.self, forKey: .macStepWords)
        pairedApps = try c.decodeIfPresent([PairedApp].self, forKey: .pairedApps) ?? []
        connectorAddress = try c.decodeIfPresent(String.self, forKey: .connectorAddress).flatMap(URL.init(string:))
        openPairingExpiresAt = try c.decodeIfPresent(Date.self, forKey: .openPairingExpiresAt)
        lockedPairingExpiresAt = try c.decodeIfPresent(Date.self, forKey: .lockedPairingExpiresAt)
        usedPairingExpiresAt = try c.decodeIfPresent(Date.self, forKey: .usedPairingExpiresAt)
        profile = try c.decodeIfPresent(ProfileSummary.self, forKey: .profile)
        storageEncryption = try c.decodeIfPresent(StorageEncryption.self, forKey: .storageEncryption)
        hostComputer = try c.decodeIfPresent(HostComputer.self, forKey: .hostComputer)
        hostPower = try c.decodeIfPresent(HostPower.self, forKey: .hostPower)
        hostScreen = try c.decodeIfPresent(HostScreen.self, forKey: .hostScreen)
        hostUnlock = try c.decodeIfPresent(HostUnlock.self, forKey: .hostUnlock)
        speechModels = try c.decodeIfPresent(SpeechModelsState.self, forKey: .speechModels)
        // Android's own pendant sync never shows on the iPhone.
        settings = try c.decode([Setting].self, forKey: .settings).filter {
            $0.key != PhoneSettingValues.Key.androidSyncOn
        }
    }

    public var parties: [Party] { [] }

    public func settings(in section: String) -> [Setting] { settings.filter { $0.section == section } }
    public func setting(_ key: String) -> Setting? { settings.first { $0.key == key } }
    public func pluginSettings(for pluginID: String) -> [Setting] {
        let prefix = "plugin.\(pluginID)."
        return settings.filter { $0.key.hasPrefix(prefix) }
    }

    /// A step on the computer, by its id.
    public func macStep(_ id: String) -> MacStep? { macSteps.first { $0.id == id } }

    /// Accessibility at the computer, while it says that step is still to do: what his hands on its screen need.
    public var accessibilityStepToDo: MacStep? {
        macStep("permission:accessibility").flatMap { $0.status.needsHim || $0.status == .waiting ? $0 : nil }
    }

    /// Desktop setup has its own, temporary permission. A missing row is not a choice.
    public func reportingChoice(_ key: String) -> Bool? {
        guard let row = setting(key), !row.isUnavailable, case .bool(let value) = row.value else { return nil }
        return value
    }

    public var reportingChoices: [String: Bool]? {
        var choices: [String: Bool] = [:]
        for key in ["reporting.analytics", "reporting.diagnostics"] {
            guard let value = reportingChoice(key) else { return nil }
            choices[key] = value
        }
        return choices
    }

    public var canInviteReporting: Bool {
        reportingUnanswered == true && reportingChoices?.values.allSatisfy { !$0 } == true
    }

    /// A section's values line on the root (rows Life defines elsewhere `leading`, his defaults): its first changed
    /// settings, at most two, short: a choice's label, On or
    /// Off, a number with its unit, a list's count with its unit ("11 sources"); never typed words, a date or a page.
    public func summary(of section: String, leading: [Setting] = []) -> String {
        (leading + settings(in: section).filter { $0.isVisible(hasPendant: true) }).filter(\.isChanged).compactMap(
            \.short
        ).prefix(2).joined(separator: " · ")
    }
}

/// `change_setting`'s arguments: his tap, `confirmed` after "Are you sure?", `acceptsRetention` when accepting a model
/// that may keep a copy.
public struct SettingChangeRequest: Encodable, Sendable {
    /// Choosing instant feedback changes only phone detection, independent of sample retention.
    public static let enableHeyLife = SettingChangeRequest(key: "voice.heyLife", value: .bool(true), confirmed: false)

    public struct Change: Encodable, Sendable, Equatable {
        public let key: String
        public let value: SettingValue

        public init(key: String, value: SettingValue) { (self.key, self.value) = (key, value) }
    }

    public let changes: [Change]
    public let confirmed: Bool?
    public let initialReporting: Bool?
    public let acceptsRetention: String?

    public init(key: String, value: SettingValue, confirmed: Bool, acceptsRetention: String? = nil) {
        self.init(changes: [Change(key: key, value: value)], confirmed: confirmed, acceptsRetention: acceptsRetention)
    }

    public init(
        changes: [Change], confirmed: Bool = false, acceptsRetention: String? = nil, initialReporting: Bool = false
    ) {
        self.initialReporting = initialReporting ? true : nil
        self.changes = changes
        self.confirmed = confirmed ? true : nil
        self.acceptsRetention = acceptsRetention
    }
}

/// The settings the phone itself carries out (`phone.*`); nil when Life holds no value.
public struct PhoneSettingValues: Equatable, Sendable {
    public enum Appearance: String, Sendable { case auto, dark, light }

    public let appearance: Appearance?
    public let messagingRows: MessagingRows?
    public let pendantLight: Int?
    public let pendantBatteryWarning: Int?
    public let pendantStorageWarning: Int?
    public let hasNoPendant: Bool?
    /// Read from Life only (`phone.pendantLightOff`), never written up from the phone: it turns the light off over
    /// `pendantLight`.
    public let isPendantLightOff: Bool?
    /// Read from Life only (`phone.haptics`), kept by `PhoneHaptics`.
    public let isHapticsOn: Bool?

    public init(
        appearance: Appearance? = nil, messagingRows: MessagingRows? = nil,
        pendantLight: Int? = nil, pendantBatteryWarning: Int? = nil, pendantStorageWarning: Int? = nil,
        hasNoPendant: Bool? = nil, isPendantLightOff: Bool? = nil, isHapticsOn: Bool? = nil
    ) {
        (self.appearance, self.messagingRows) = (appearance, messagingRows)
        (self.pendantLight, self.hasNoPendant) = (pendantLight, hasNoPendant)
        (self.isPendantLightOff, self.isHapticsOn) = (isPendantLightOff, isHapticsOn)
        (self.pendantBatteryWarning, self.pendantStorageWarning) = (pendantBatteryWarning, pendantStorageWarning)
    }

    enum Key {
        static let appearance = "phone.appearance"
        static let messagingRows = "phone.messagingRows"
        static let pendantLight = "phone.pendantLight"
        static let pendantBatteryWarning = "phone.pendantBatteryWarning"
        static let pendantStorageWarning = "phone.pendantStorageWarning"
        static let noPendant = "phone.noPendant"
        static let androidSyncOn = "phone.androidSyncOn"
        static let siri = "phone.siri"
        static let notificationSounds = "phone.notificationSounds"
        static let composerScreenCapture = "phone.composerScreenCapture"
        static let pendantLightOff = "phone.pendantLightOff"
        static let haptics = "phone.haptics"
    }

    public static let keys = PhoneSettingValues().byKey.map(\.key)

    public func only(_ keys: Set<String>) -> PhoneSettingValues {
        func kept<T>(_ value: T?, _ key: String) -> T? { keys.contains(key) ? value : nil }
        return PhoneSettingValues(
            appearance: kept(appearance, Key.appearance),
            messagingRows: kept(messagingRows, Key.messagingRows), pendantLight: kept(pendantLight, Key.pendantLight),
            pendantBatteryWarning: kept(pendantBatteryWarning, Key.pendantBatteryWarning),
            pendantStorageWarning: kept(pendantStorageWarning, Key.pendantStorageWarning),
            hasNoPendant: kept(hasNoPendant, Key.noPendant))
    }

    fileprivate var byKey: [(key: String, value: SettingValue?)] {
        [
            (Key.appearance, appearance.map { .string($0.rawValue) }),
            (Key.messagingRows, messagingRows.map { .string($0.rawValue) }),
            (Key.pendantLight, pendantLight.map { .number(Double($0)) }),
            (Key.pendantBatteryWarning, pendantBatteryWarning.map { .number(Double($0)) }),
            (Key.pendantStorageWarning, pendantStorageWarning.map { .number(Double($0)) }),
            (Key.noPendant, hasNoPendant.map(SettingValue.bool)),
        ]
    }
}

extension SettingsView {
    public var phone: PhoneSettingValues {
        typealias Key = PhoneSettingValues.Key
        func value(_ key: String) -> SettingValue? { setting(key).map(\.value).flatMap { $0 == .null ? nil : $0 } }
        return PhoneSettingValues(
            appearance: value(Key.appearance)?.text.flatMap(PhoneSettingValues.Appearance.init),
            messagingRows: value(Key.messagingRows)?.text.flatMap(MessagingRows.init),
            pendantLight: value(Key.pendantLight)?.number,
            pendantBatteryWarning: value(Key.pendantBatteryWarning)?.number,
            pendantStorageWarning: value(Key.pendantStorageWarning)?.number,
            hasNoPendant: value(Key.noPendant)?.isOn, isPendantLightOff: value(Key.pendantLightOff)?.isOn,
            isHapticsOn: value(Key.haptics)?.isOn)
    }

    /// Whether Siri may ask Life and tell it things (`phone.siri`, off by default), as Life holds it now; a Life without it counts as off.
    public var isSiriOn: Bool { setting(PhoneSettingValues.Key.siri)?.value.isOn == true }

    /// Whether Ask Life's + menu offers Current screen (`phone.composerScreenCapture`, Developer tools, off by default).
    public var isComposerScreenCaptureOn: Bool {
        setting(PhoneSettingValues.Key.composerScreenCapture)?.value.isOn == true
    }

    /// The phone's own values Life doesn't hold, to write up (`onlyUnset`: only where Life still has its default).
    public func phoneChanges(to local: PhoneSettingValues, onlyUnset: Bool) -> [SettingChangeRequest.Change] {
        local.byKey.compactMap { key, value in
            guard let value, let setting = setting(key), setting.value != value, !(onlyUnset && setting.isChanged),
                setting.choices?.contains(where: { $0.value == value }) ?? true
            else { return nil }
            return SettingChangeRequest.Change(key: key, value: value)
        }
    }
}
