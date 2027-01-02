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
