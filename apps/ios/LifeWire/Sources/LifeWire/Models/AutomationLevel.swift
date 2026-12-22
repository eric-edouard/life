import Foundation

/// What Life may do without asking, as one choice over four settings. Choosing one changes nothing but those four.
public enum AutomationLevel: String, CaseIterable, Hashable, Sendable {
    case whenAsked, asksFirst, smallTasks

    /// The four settings a level is made of, in the order the page lists them.
    public static let parts = [
        "agentService", "agentService.requestedWorkSince", "messaging.agentReplies", "autoAdd",
    ]

    public var title: String {
        switch self {
        case .whenAsked: "Only when asked"
        case .asksFirst: "Asks first"
        case .smallTasks: "Does small tasks"
        }
    }

    /// Each part's switch at this level, in `parts`' order.
    fileprivate var switches: [Bool] {
        switch self {
        case .whenAsked: [true, true, false, false]
        case .asksFirst: [true, false, true, false]
        case .smallTasks: [true, false, true, true]
        }
    }
}

/// The four parts as Life holds them now, and what they add up to.
public struct Automation: Equatable, Sendable {
    public enum State: Equatable, Sendable {
        case level(AutomationLevel), custom
        /// A part Life could not read: never guessed.
        case unknown
    }

    /// One task shared between Life and him: `share` is Life's part of the bar.
    public struct Example: Equatable, Sendable, Identifiable {
        public var id: String { task }
        public let task: String
        public let life: String?
        public let you: String?
        public let share: Double
    }

    private let works: Bool?
    private let onlyWhenAsked: Bool?
    private let drafts: Bool?
    private let addsTodos: Bool?
    /// No to-do app: New to-dos can't be on, so no level counts or writes it.
    public let hasTodoApp: Bool

    public init(works: Bool?, onlyWhenAsked: Bool?, drafts: Bool?, addsTodos: Bool?, hasTodoApp: Bool = true) {
        (self.works, self.onlyWhenAsked, self.drafts) = (works, onlyWhenAsked, drafts)
        self.addsTodos = hasTodoApp ? addsTodos : false
        self.hasTodoApp = hasTodoApp
    }

    /// The parts as `level` would leave them: what shows while his choice is on its way.
    public init(_ level: AutomationLevel, hasTodoApp: Bool) {
        let on = level.switches
        self.init(works: on[0], onlyWhenAsked: on[1], drafts: on[2], addsTodos: on[3], hasTodoApp: hasTodoApp)
    }

    public var state: State {
        guard let works, let onlyWhenAsked, let drafts, let addsTodos else { return .unknown }
        let now = [works, onlyWhenAsked, drafts, addsTodos]
        let shown = hasTodoApp ? 4 : 3
        // With no to-do app "Does small tasks" is "Asks first": the first that fits is the one that is true.
        return AutomationLevel.allCases.first { $0.switches.prefix(shown) == now.prefix(shown) }.map(State.level)
            ?? .custom
    }

    public var title: String {
        switch state {
        case .level(let level): level.title
        case .custom: "Custom"
        case .unknown: "Unknown"
        }
    }

    /// The parts in one sentence, for Custom.
    public var sentence: String? {
        guard let works, let onlyWhenAsked, let drafts, let addsTodos else { return nil }
        let todos = addsTodos ? "adds to-dos" : "suggests to-dos"
        guard works else { return "Automatic work is off. \(drafts ? "Draft replies" : "No drafts"), \(todos)." }
        return
            "\(onlyWhenAsked ? "Works only when asked" : "Works by itself"), \(drafts ? "drafts replies" : "drafts no replies"), \(todos)."
    }

    /// Three made-up tasks and who does what of each: the picture under the choice, always labelled Example.
    public var examples: [Example] {
        guard let works, let onlyWhenAsked, let drafts, let addsTodos else { return [] }
        let starts = works && !onlyWhenAsked
        return [
            Example(
                task: "Answer Omar about Friday", life: drafts ? "Life writes it" : nil,
                you: drafts ? "You send" : "You write or ask", share: drafts ? 0.66 : 0),
            Example(
                task: "Buy milk", life: addsTodos ? "Life adds it" : starts ? "Life suggests it" : nil,
                you: addsTodos ? nil : starts ? "You approve" : "You add it", share: addsTodos ? 1 : starts ? 0.55 : 0),
            Example(
                task: "Taxi for the earlier train", life: starts ? "Life finds 3 options" : nil,
                you: starts ? "You pick" : works ? "You ask for it" : "You do it", share: starts ? 0.66 : 0),
        ]
    }
}

extension SettingsView {
    public var automation: Automation {
        func isOn(_ key: String) -> Bool? {
            guard let setting = setting(key), !setting.isUnavailable else { return nil }
            return setting.value.isOn
        }
        let list = setting("todoList")
        return Automation(
            works: isOn("agentService"), onlyWhenAsked: isOn("agentService.requestedWorkSince"),
            drafts: isOn("messaging.agentReplies"), addsTodos: isOn("autoAdd"),
            hasTodoApp: list.map { $0.value != .null && $0.value != .bool(false) } ?? true)
    }

    /// What choosing `level` writes: only the parts that differ. Empty when nothing does, or when a part is unknown.
    public func changes(to level: AutomationLevel) -> [SettingChangeRequest.Change] {
        let now = automation
        guard now.state != .unknown else { return [] }
        return zip(AutomationLevel.parts, level.switches).compactMap { key, isOn in
            guard key != "autoAdd" || now.hasTodoApp, setting(key)?.value.isOn != isOn else { return nil }
            return .init(key: key, value: .bool(isOn))
        }
    }

    /// The exact values `changes` replaces, for Undo.
    public func undoing(_ changes: [SettingChangeRequest.Change]) -> [SettingChangeRequest.Change] {
        changes.compactMap { change in setting(change.key).map { .init(key: change.key, value: $0.value) } }
    }

    /// "Changed: Draft replies on and New to-dos on."
    public func words(for changes: [SettingChangeRequest.Change]) -> String {
        let each = changes.map { "\(setting($0.key)?.label ?? $0.key) \($0.value.isOn ? "on" : "off")" }
        return "Changed: \(each.formatted(.list(type: .and).locale(.init(identifier: "en_GB"))))."
    }
}
