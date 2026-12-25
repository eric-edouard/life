import Foundation

/// The four settings an automation level is made of, as Life holds them now or as a level would set them: what the
/// picture under the choice is drawn from.
public struct AutomationParts: Equatable, Sendable {
    /// One task shared between Life and him: `share` is Life's part of the bar.
    public struct Example: Equatable, Sendable, Identifiable {
        public var id: String { task }
        public let task: String
        public let life: String?
        public let you: String?
        public let share: Double
    }

    /// The settings, in the order the page lists them.
    public static let keys = [
        "agentService", "agentService.requestedWorkSince", "messaging.agentReplies", "autoAdd",
    ]

    let works, onlyWhenAsked, drafts, addsTodos: Bool

    /// Whether Life starts small work on its own (not only when asked).
    public var startsByItself: Bool { works && !onlyWhenAsked }
    /// Whether Life adds new to-dos on its own without asking first.
    public var addsTodosByItself: Bool { works && addsTodos }

    /// Nil when a part is missing: a picture is never guessed. With no to-do app nothing can add to-dos.
    public init?(_ parts: [String: Bool], needsTodoApp: Bool) {
        let now = Self.keys.map { $0 == "autoAdd" && needsTodoApp ? false : parts[$0] }
        guard let works = now[0], let onlyWhenAsked = now[1], let drafts = now[2], let addsTodos = now[3] else {
            return nil
        }
        (self.works, self.onlyWhenAsked, self.drafts, self.addsTodos) = (works, onlyWhenAsked, drafts, addsTodos)
    }

    /// The parts in one sentence, for Custom.
    public var sentence: String {
        let todos = addsTodos ? "adds to-dos" : onlyWhenAsked ? "adds no to-dos" : "suggests to-dos"
        guard works else { return "Automatic work is off." }
        return
            "\(onlyWhenAsked ? "Works only when asked" : "Works by itself"), \(drafts ? "drafts replies" : "drafts no replies"), \(todos)."
    }

    /// Three made-up tasks and who does what of each: the picture under the choice, always labelled Example.
    public var examples: [Example] {
        // Off, nothing in Life drafts or adds, whatever the other switches say.
        let (starts, drafts, addsTodos) = (works && !onlyWhenAsked, works && self.drafts, works && self.addsTodos)
        return [
            Example(
                task: "Answer Robin about Friday", life: drafts ? "Life writes it" : nil,
                you: drafts ? "You send" : works ? "You write or ask" : "You write it", share: drafts ? 0.66 : 0),
            Example(
                task: "Buy milk", life: addsTodos ? "Life adds it" : starts ? "Life suggests it" : nil,
                you: addsTodos ? nil : starts ? "You approve" : "You add it", share: addsTodos ? 1 : starts ? 0.55 : 0),
            Example(
                task: "Taxi for the earlier train", life: starts ? "Life finds 3 options" : nil,
                you: starts ? "You pick" : works ? "You ask for it" : "You do it", share: starts ? 0.66 : 0),
        ]
    }

    /// "Changed: Draft replies on and New to-dos on.", nil when nothing moved.
    public func changed(to next: AutomationParts, named label: (String) -> String) -> String? {
        let moved = zip(Self.keys, zip(all, next.all)).filter { $1.0 != $1.1 }
            .map { "\(label($0)) \($1.1 ? "on" : "off")" }
        guard !moved.isEmpty else { return nil }
        return "Changed: \(moved.formatted(.list(type: .and).locale(.init(identifier: "en_GB"))))."
    }

    private var all: [Bool] { [works, onlyWhenAsked, drafts, addsTodos] }
}

extension SettingsView {
    /// The four parts as Life holds them now; nil when one could not be read.
    public var automationParts: AutomationParts? {
        let read = AutomationParts.keys.compactMap { key -> (String, Bool)? in
            guard let setting = setting(key), !setting.isUnavailable, case .bool(let isOn) = setting.value else {
                return nil
            }
            return (key, isOn)
        }
        return AutomationParts(Dictionary(read) { $1 }, needsTodoApp: automation?.needsTodoApp ?? false)
    }

    /// The parts as choosing `level` would leave them: what shows while his choice is on its way.
    public func automationParts(at level: Automation.Level) -> AutomationParts? {
        guard let automation, let choice = automation.levels.first(where: { $0.id == level }) else { return nil }
        return AutomationParts(choice.parts, needsTodoApp: automation.needsTodoApp)
    }
}
