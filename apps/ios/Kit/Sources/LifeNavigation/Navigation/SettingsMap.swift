import Foundation
import LifeWire

/// One of Settings' seven areas: what the first screen draws, each with its page.
public enum SettingsArea: String, CaseIterable, Hashable, Sendable {
    case pendant, phone, computer, interruptions, automation, privacy
    case aiUsage = "ai-usage"

    public var title: String {
        switch self {
        case .pendant: "Pendant"
        case .phone: "Phone"
        case .computer: "Computer"
        case .interruptions: "Interruptions"
        case .automation: "Automation"
        case .aiUsage: "AI usage"
        case .privacy: "Privacy"
        }
    }

    /// `read_settings` sections this area still opens as today's pages, until its own page is drawn.
    public var sections: [String] {
        switch self {
        // Messaging networks and chat filters still open today's page.
        case .phone: ["messaging"]
        case .computer: ["host", "devicesAndPairing"]
        case .aiUsage: ["ai", "agents"]
        case .privacy: ["sources", "profile"]
        case .pendant, .interruptions, .automation: []
        }
    }

    /// Whether this area has its own page and More; the others list `sections`.
    public var isDrawn: Bool { sections.isEmpty || self == .phone }
}

/// Where a setting lives, from its key: the one map from Life's list to the phone's pages. A key the map doesn't name
/// goes to More of its section's area, so a new setting never needs an app release to be reachable.
public enum SettingsMap {
    public enum Home: Hashable, Sendable {
        /// On the area's own page, under its one choice.
        case page(SettingsArea)
        case more(SettingsArea)
        case developer
        /// On one of today's section pages, until its area is drawn.
        case section(String, SettingsArea)

        public var area: SettingsArea {
            switch self {
            case .page(let area), .more(let area), .section(_, let area): area
            case .developer: .computer
            }
        }
    }

    /// One row of More: a setting, or a few read as one.
    public struct Entry: Hashable, Sendable, Identifiable {
        public var id: String { keys.joined(separator: "+") }
        /// Nil: the setting's own name.
        public let title: String?
        public let keys: [String]

        static func one(_ key: String) -> Entry { Entry(title: nil, keys: [key]) }
        static func several(_ title: String, _ keys: [String]) -> Entry { Entry(title: title, keys: keys) }
    }

    public struct Group: Hashable, Sendable, Identifiable {
        public var id: String { title }
        public let title: String
        public let entries: [Entry]
    }

    static let interruptionLevel = "preferences.minInterruptImpact"
    public static let pendantAlerts = [
        "phone.pendantBatteryWarning", "phone.pendantStorageWarning", "openAppAfterMinutes",
    ]

    public static let light = "phone.pendantLight"
    public static let heyLife = "voice.heyLife"
    /// Where recordings are transcribed: the one choice of the Speech to text page.
    public static let transcriber = "voice.transcriber"
    /// The other settings of that page, in its order.
    public static let speechToText = ["phone.dictation", "voice.heyLifeTranscriber", "transcription"]
    public static let speakerNames = ["voice.speakers", "voiceNaming", "voiceGuessesShown"]
    public static let customWords = "vocabulary"
    public static let appearance = "phone.appearance"
    public static let haptics = "phone.haptics"
    public static let siri = "phone.siri"
    public static let promptSuggestions = "agentService.promptSuggestions"
    public static let chatGrouping = "phone.messagingRows"
    public static let notificationWording = "phone.notificationWording"

    private static let more: [SettingsArea: [Group]] = [
        .pendant: [
            Group(
                title: "",
                entries: [
                    .several("Speaker names", speakerNames), .one(customWords), .one("phone.androidSyncOn"),
                    .one("phone.noPendant"),
                ])
        ],
        .phone: [
            Group(title: "", entries: [.one(siri), .one(promptSuggestions)]),
            Group(title: "Messaging", entries: [.one(chatGrouping)]),
        ],
        .interruptions: [
            Group(
                title: "",
                entries: [
                    .several("Pendant alerts", pendantAlerts), .one("preferences.cardDeadlineMarginHours"),
                    .one("mail"), .one(notificationWording),
                ])
        ],
        .automation: [
            Group(title: "Part by part", entries: AutomationParts.keys.map(Entry.one)),
            Group(
                title: "Default apps",
                entries: [
                    .one("todoList"), .several("Calendars", ["appointmentsCalendar", "pastCalendar"]),
                    .one("preferences.calendarReminderMinutes"),
                    .several("Payment apps", ["payments.payWith", "payments.backend"]),
                ]),
        ],
    ]

    private static let developer: [Group] = [
        Group(
            title: "Agents and AI",
            entries: ["agentService.claudeLogin", "openrouter.speed", "agentService.backgroundCompaction"].map(
                Entry.one)
        ),
        Group(
            title: "Pendant and voice",
            entries: ["voice.heyLifeThreshold", "phone.pendantLightOff", "voice.ai", "voice.url"].map(Entry.one)),
        Group(
            title: "Files and screen",
            entries: [
                "agentService.agentsRepo", "reposFolder", "githubRepos", "agentReportSenders",
                "phone.composerScreenCapture",
            ].map(Entry.one)),
    ]

    private static let homes: [String: Home] = {
        var homes: [String: Home] = [
            interruptionLevel: .page(.interruptions),
            // His default on card alerts, written as an instruction: about when Life notifies him.
            "instruction.loudness": .more(.interruptions),
        ]
        for key in [light, heyLife, transcriber] + speechToText { homes[key] = .page(.pendant) }
        for key in [appearance, haptics] { homes[key] = .page(.phone) }
        for (area, groups) in more {
            for key in groups.flatMap(\.entries).flatMap(\.keys) { homes[key] = .more(area) }
        }
        for key in developer.flatMap(\.entries).flatMap(\.keys) { homes[key] = .developer }
        return homes
    }()

    public static func home(of key: String, in section: String) -> Home {
        homes[key] ?? home(ofSection: section)
    }

    private static func home(ofSection section: String) -> Home {
        switch section {
        case "notifications": .more(.interruptions)
        case "todosAndCalendar", "payments": .more(.automation)
        case "pendant": .more(.pendant)
        case "general", "appearance": .more(.phone)
        case "developer": .developer
        default: .section(section, SettingsArea.allCases.first { $0.sections.contains(section) } ?? .computer)
        }
    }

    /// More's rows for `area`, or Developer's when nil: the ones it names, in its order, then every other setting that
    /// lives there. A setting Life doesn't send is left out.
    public static func groups(of area: SettingsArea?, in settings: [Setting]) -> [Group] {
        let known = Set(settings.map(\.key))
        let named = (area.map { more[$0] ?? [] } ?? developer).compactMap { group -> Group? in
            let entries = group.entries.compactMap { entry -> Entry? in
                let keys = entry.keys.filter(known.contains)
                return keys.isEmpty ? nil : Entry(title: entry.title, keys: keys)
            }
            return entries.isEmpty ? nil : Group(title: group.title, entries: entries)
        }
        let listed = Set(named.flatMap(\.entries).flatMap(\.keys))
        let rest = settings.filter {
            let home = home(of: $0.key, in: $0.section)
            return !listed.contains($0.key) && home == (area.map(Home.more) ?? .developer)
        }
        return rest.isEmpty ? named : named + [Group(title: "Other", entries: rest.map { .one($0.key) })]
    }

    /// Where a link or a search result opens: the pages under the first screen, and the setting to open over them.
    public struct Place: Equatable, Sendable {
        public let path: [SettingsPath]
        public var setting: String?
    }

    /// `raw` is a setting's key, an area or a section; nil when Life has none of that name.
    public static func place(of raw: String, in view: SettingsView) -> Place? {
        if let setting = view.setting(raw) {
            switch home(of: raw, in: setting.section) {
            case .page where raw == transcriber: return Place(path: [.area(.pendant), .speechToText])
            case .page where speechToText.contains(raw):
                return Place(path: [.area(.pendant), .speechToText], setting: raw)
            case .page(let area): return Place(path: [.area(area)])
            case .more(let area): return Place(path: [.area(area), .more(area)], setting: raw)
            case .developer: return Place(path: [.developer], setting: raw)
            case .section(let id, _): return Place(path: [.section(id)])
            }
        }
        if let area = SettingsArea(rawValue: raw), area.isDrawn || !view.sections.contains(where: { $0.id == raw }) {
            return Place(path: [.area(area)])
        }
        guard view.sections.contains(where: { $0.id == raw }) else { return nil }
        switch home(ofSection: raw) {
        case .page(let area): return Place(path: [.area(area)])
        case .more(let area) where [.interruptions, .pendant, .phone].contains(area):
            return Place(path: [.area(area)])
        case .more(let area): return Place(path: [.area(area), .more(area)])
        case .developer: return Place(path: [.developer])
        case .section(let id, _): return Place(path: [.section(id)])
        }
    }
}

/// When Life may interrupt him: one of `preferences.minInterruptImpact`'s choices, named and ordered by Life.
public struct InterruptionLevel: Hashable, Sendable {
    /// As Life stores it.
    public let value: String
    public let title: String

    public init(value: String, title: String) { (self.value, self.title) = (value, title) }

    /// How many of the three made-up notifications in the first screen's picture it lets through; nil when this app
    /// doesn't know the choice.
    public var openness: Int? { ["asked": 0, "high": 1, "medium": 2, "low": 3][value] }

    /// What it does, in one sentence. Only about the push: where a card shows never depends on it.
    public var does: String? {
        switch value {
        case "asked": "Only what you asked Life to tell you."
        case "high": "Only what can’t wait. Anything else comes a few hours before its deadline."
        case "medium": "What needs you, at a good moment."
        case "low": "Also what would otherwise wait quietly in Life."
        default: nil
        }
    }

    /// What it leaves out, said once under his exceptions.
    public var rest: String {
        value == "asked"
            ? "Everything else waits quietly in Life, even urgent things and deadlines. This is only about Life’s notifications. Other apps keep their own."
            : "Deadlines still reach you unless an exception says otherwise. This is only about Life’s notifications. Other apps keep their own."
    }

    public static func all(in view: SettingsView?) -> [InterruptionLevel] {
        (setting(in: view)?.choices ?? []).compactMap { choice in
            choice.value.text.map { InterruptionLevel(value: $0, title: choice.label) }
        }
    }

    public static func now(in view: SettingsView?) -> InterruptionLevel? {
        guard let value = setting(in: view)?.value.text else { return nil }
        return all(in: view).first { $0.value == value }
    }

    public static func setting(in view: SettingsView?) -> Setting? { view?.setting(SettingsMap.interruptionLevel) }
}

extension Instruction {
    /// Whether it changes when Life notifies him (Interruptions' Exceptions), rather than how it works (Instructions).
    public var isException: Bool {
        effect.map { ["alert", "batch", "interrupt", "later", "quiet"].contains($0) } ?? false
    }
}
