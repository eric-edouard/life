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
        case .pendant: ["pendant"]
        case .phone: ["general", "messaging", "appearance"]
        case .computer: ["host", "devicesAndPairing"]
        case .aiUsage: ["ai", "agents"]
        case .privacy: ["sources", "profile"]
        case .interruptions, .automation: []
        }
    }

    /// Whether this area has its own page and More; the others list `sections`.
    public var isDrawn: Bool { sections.isEmpty }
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

    private static let more: [SettingsArea: [Group]] = [
        .interruptions: [
            Group(
                title: "",
                entries: [
                    .several("Pendant alerts", pendantAlerts), .one("preferences.cardDeadlineMarginHours"),
                    .one("mail"), .one("phone.notificationWording"),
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
        var homes: [String: Home] = [interruptionLevel: .page(.interruptions)]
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
        case .more(.interruptions): return Place(path: [.area(.interruptions)])
        case .more(let area): return Place(path: [.area(area), .more(area)])
        case .developer: return Place(path: [.developer])
        case .section(let id, _): return Place(path: [.section(id)])
        }
    }
}

/// How much may interrupt him (`preferences.minInterruptImpact`), fewest first.
public enum InterruptionLevel: String, CaseIterable, Hashable, Sendable {
    case urgent = "high"
    case important = "medium"
    case everything = "low"

    public var title: String {
        switch self {
        case .urgent: "Urgent only"
        case .important: "Important"
        case .everything: "Everything"
        }
    }

    /// What it does, in one sentence. A card is in his Inbox at once at every level: this is only about the push.
    public var does: String {
        switch self {
        case .urgent: "Only what can’t wait. Anything else comes a few hours before its deadline."
        case .important: "What needs you, at a good moment."
        case .everything: "Also what would otherwise go quietly to your Inbox."
        }
    }

    public static func now(in view: SettingsView?) -> InterruptionLevel? {
        view?.setting(SettingsMap.interruptionLevel)?.value.text.flatMap(InterruptionLevel.init)
    }

    public static func setting(in view: SettingsView?) -> Setting? { view?.setting(SettingsMap.interruptionLevel) }
}

extension Instruction {
    /// Whether it changes when Life notifies him (Interruptions' Exceptions), rather than how it works (Instructions).
    public var isException: Bool {
        effect.map { ["alert", "batch", "interrupt", "later", "quiet"].contains($0) } ?? false
    }
}
