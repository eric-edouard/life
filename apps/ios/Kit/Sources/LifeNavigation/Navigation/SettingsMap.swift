import Foundation
import LifeWire

/// One of Settings' eight areas: what the first screen draws, each with its page.
public enum SettingsArea: String, CaseIterable, Hashable, Sendable {
    case pendant, phone, computer, interruptions, automation, privacy, security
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
        case .security: "Security"
        }
    }
}

/// Where a setting lives, from its key: the one map from Life's list to the phone's pages. A key the map doesn't name
/// goes to More of its section's area, so a new setting never needs an app release to be reachable.
public enum SettingsMap {
    public enum Home: Hashable, Sendable {
        /// On the area's own page, under its one choice.
        case page(SettingsArea)
        case more(SettingsArea)
        /// On one of Privacy's pages.
        case privacy(PrivacyPart)
        case developer
        /// On its own section's page, listed on Connection and setup: a section this app doesn't know.
        case section(String)

        public var area: SettingsArea {
            switch self {
            case .page(let area), .more(let area): area
            case .privacy: .privacy
            case .developer, .section: .computer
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

        public init(title: String, entries: [Entry]) { (self.title, self.entries) = (title, entries) }
    }

    static let interruptionLevel = "preferences.minInterruptImpact"
    public static let pendantAlerts = [
        "phone.pendantBatteryWarning", "phone.pendantStorageWarning", "openAppAfterMinutes",
    ]

    /// Whether See my computer may open.
    public static let screenOnPhone = "host.screenOnPhone"
    /// What the computer's screen permission serves.
    static let computerScreen = [screenOnPhone, remembersScreen]
    /// Remember the screen, and the apps it leaves out: on its own page.
    public static let remembersScreen = "screen.remembersWords"
    public static let excludedApps = "screen.excludedApps"
    /// Unlock from iPhone: turned on and finished in its own sheet, never by its switch alone.
    public static let unlockFromPhone = "host.unlockFromPhone"
    /// How far back Life reads: changed on its own bar, in a sheet over Data sources.
    public static let history = "backfillFrom"
    public static let light = "phone.pendantLight"
    public static let lightOff = "phone.pendantLightOff"
    public static let liveVoiceProvider = "liveVoice.provider"
    public static let pressInstruction = "voice.pressInstruction"
    public static let heyLife = "voice.heyLife"
    public static let heyLifeCheck = "voice.heyLifeCheck"
    /// Where recordings are transcribed: the one choice of the Speech to text page.
    public static let transcriber = "voice.transcriber"
    /// The other settings of that page, in its order.
    public static let speechToText = ["voice.heyLifeTranscriber", "transcription"]
    public static let speakerNames = ["voice.speakers", "voiceNaming", "voiceGuessesShown"]
    public static func isSpeakerName(_ key: String) -> Bool { speakerNames.contains(key) }
    public static let customWords = "vocabulary"
    public static let appearance = "phone.appearance"
    public static let haptics = "phone.haptics"
    public static let siri = "phone.siri"
    public static let promptSuggestions = "agentService.promptSuggestions"
    public static let notificationWording = "phone.notificationWording"
    /// What each kind of notification plays (`SoundPlace`).
    public static let notificationSounds = "phone.notificationSounds"
    /// Per-network incoming message notifications map (`Record<SourceName, boolean>`).
    public static let messageNotifications = "messaging.messageNotifications"
    /// Default incoming message notification level for group chats (`all` | `quiet` | `off`).
    public static let groupNotifications = "messaging.groupNotifications"
    /// The Google account the nightly report is emailed from and to: the page Computer alerts.
    public static let nightlyReport = "nightlyReportAccount"

    public static let agentAI = "agentService.defaultSelection"
    public static let askLifeAI = "agentService.roleSelections"
    public static let agentAccess = "agentAccess"
    public static let memoryAI = "engine"
    public static let memoryEffort = "memoryTier"
    public static let openRouterModel = "openrouter.model"
    public static let openRouterSpeed = "openrouter.speed"
    public static let spendingLimit = "budget.monthlyUsd"
    public static let accountDefaults = "agentService.instanceDefaults"
    public static let limits = [
        "subscriptionReservePercent", "preferences.workSpendingStopPercent", "preferences.importantWorkStopTimes",
        "preferences.pastMonthWakeDelayMinutes", "preferences.callsPastSpendingStop",
    ]

    /// The AI usage page a setting is changed on.
    public static func aiPage(of key: String) -> AIPage? {
        switch key {
        case memoryAI, memoryEffort, openRouterModel, openRouterSpeed: .memory
        case agentAI, askLifeAI, agentAccess: .agents
        case spendingLimit: .spendingLimit
        case accountDefaults: .models
        default: limits.contains(key) ? .limits : nil
        }
    }

    private static let more: [SettingsArea: [Group]] = [
        .aiUsage: [
            Group(title: "Agents", entries: [.one(accountDefaults), .one("agentService.scopes")]),
            Group(
                title: "Memory",
                entries: [.one("backfillEngine"), .one("portraitEngine"), .one("search.semanticModel")]),
        ],
        .pendant: [
            Group(
                title: "",
                entries: [
                    .several("Speaker names", speakerNames), .one(customWords), .one("phone.androidSyncOn"),
                    .one("phone.noPendant"),
                ])
        ],
        .phone: [Group(title: "", entries: [.one(siri), .one(promptSuggestions)])],
        .interruptions: [
            Group(
                title: "",
                entries: [
                    .several("Pendant alerts", pendantAlerts), .one("preferences.cardDeadlineMarginHours"),
                    .one(nightlyReport), .one(notificationWording),
                ])
        ],
        .automation: [
            Group(title: "Part by part", entries: AutomationParts.keys.map(Entry.one)),
            Group(
                title: "Default apps",
                entries: [
                    .one("todoList"), .several("Calendars", ["appointmentsCalendar", "pastCalendar"]),
                    .one("preferences.calendarReminderMinutes"),
                    .several("Payment apps", ["payments.payWith"]),
                ]),
        ],
        .computer: [
            Group(
                title: "",
                entries: [unlockFromPhone, screenOnPhone, "openAtLogin"].map(Entry.one))
        ],
    ]

    /// Computer's settings that sit on a page or a sheet of its own, with the pages under it.
    private static let computerPages: [String: [SettingsPath]] = [
        "host.neverSleep": [.area(.computer), .computerSleep],
        "agentService.keepAwake": [.area(.computer), .computerSleep],
        remembersScreen: [.area(.computer), .rememberedScreen],
        excludedApps: [.area(.computer), .rememberedScreen],
        "connector": [.area(.computer), .connectionAndSetup, .phone(.connection)],
        "connector.origin": [.area(.computer), .connectionAndSetup, .phone(.connection)],
        "backup": [.area(.computer)],
        "updateChecks": [.area(.computer)],
        "updateDownloads": [.area(.computer)],
        "agentService.autoUpdateProviders": [.area(.computer)],
    ]

    /// The step at the computer a switch does nothing without, by the switch's key. Never sleep, Backup, speech to text
    /// and Unlock from iPhone say theirs on their own page or sheet.
    public static func setupStep(of key: String) -> String? {
        computerScreen.contains(key) ? "computer_screen" : nil
    }

    private static let privacy: [PrivacyPart: [Group]] = [
        .sources: [
            Group(title: "", entries: [history, "describePhotos.from", "deviceNames"].map(Entry.one))
        ],
        .aboutYou: [
            Group(
                title: "Written by Life",
                entries: [
                    "memoryLanguage", "personal.aboutMe", "personal.personas", "personal.relationships",
                    "personal.histories",
                ].map(Entry.one))
        ],
    ]
    /// Privacy's settings drawn as a picture or a table of their page, never as a row.
    private static let privacyInPlace: [String: PrivacyPart] = {
        var parts: [String: PrivacyPart] = ["sources": .sources, HiddenSources.key: .sources]
        for key in DataRecipient.reportKeys { parts[key] = .diagnostics }
        for signal in ChatSignal.allCases { parts[signal.settingKey] = .receipts }
        return parts
    }()

    private static let developer: [Group] = [
        Group(
            title: "Agents and AI",
            entries: ["agentService.claudeLogin", "agentService.backgroundCompaction"].map(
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
            messageNotifications: .page(.interruptions),
            notificationSounds: .page(.interruptions),
            groupNotifications: .page(.interruptions),
            heyLifeCheck: .page(.security),
            // His default on card alerts, written as an instruction: about when Life notifies him.
            "instruction.loudness": .more(.interruptions),
        ]
        for key in computerPages.keys { homes[key] = .page(.computer) }
        for key in [light, heyLife, pressInstruction, transcriber] + speechToText + RecordingPrivacy.keys {
            homes[key] = .page(.pendant)
        }
        for key in [appearance, haptics] { homes[key] = .page(.phone) }
        for (area, groups) in more {
            for key in groups.flatMap(\.entries).flatMap(\.keys) { homes[key] = .more(area) }
        }
        for (part, groups) in privacy {
            for key in groups.flatMap(\.entries).flatMap(\.keys) { homes[key] = .privacy(part) }
        }
        for (key, part) in privacyInPlace { homes[key] = .privacy(part) }
        for key in [
            memoryAI, memoryEffort, openRouterModel, openRouterSpeed, agentAI, askLifeAI, agentAccess, spendingLimit,
        ]
            + limits
        {
            homes[key] = .page(.aiUsage)
        }
        for key in developer.flatMap(\.entries).flatMap(\.keys) { homes[key] = .developer }
        return homes
    }()

    public static func home(of key: String, in section: String) -> Home {
        homes[key] ?? (isLiveVoice(key) ? .page(.pendant) : home(ofSection: section))
    }

    private static func home(ofSection section: String) -> Home {
        switch section {
        case "notifications": .more(.interruptions)
        case "todosAndCalendar", "payments": .more(.automation)
        case "sources", "profile": .more(.privacy)
        case "host", "devicesAndPairing": .more(.computer)
        case "pendant": .more(.pendant)
        case "general", "appearance", "messaging": .more(.phone)
        case "ai", "agents": .more(.aiUsage)
        case "developer": .developer
        default: .section(section)
        }
    }

    /// The rows of `area`'s named place, or Developer's when nil: the ones it names, in its order, then every other
    /// setting that lives there. A setting Life doesn't send is left out.
    public static func groups(of area: SettingsArea?, in settings: [Setting]) -> [Group] {
        let named = sent(area.map { more[$0] ?? [] } ?? developer, in: settings)
        let listed = Set(named.flatMap(\.entries).flatMap(\.keys))
        let rest = settings.filter {
            let home = home(of: $0.key, in: $0.section)
            return !listed.contains($0.key) && home == (area.map(Home.more) ?? .developer)
        }
        return rest.isEmpty ? named : named + [Group(title: "Other", entries: rest.map { .one($0.key) })]
    }

    /// The sections this app has no area for, each a row of Connection and setup.
    public static func newSections(in view: SettingsView) -> [SettingsView.Section] {
        view.sections.filter { home(ofSection: $0.id) == .section($0.id) }
    }

    /// The settings listed on one of Privacy's pages.
    public static func groups(of part: PrivacyPart, in settings: [Setting]) -> [Group] {
        sent(privacy[part] ?? [], in: settings)
    }

    /// `groups` without the settings Life doesn't send.
    private static func sent(_ groups: [Group], in settings: [Setting]) -> [Group] {
        let known = Set(settings.map(\.key))
        return groups.compactMap { group in
            let entries = group.entries.compactMap { entry -> Entry? in
                let keys = entry.keys.filter(known.contains)
                return keys.isEmpty ? nil : Entry(title: entry.title, keys: keys)
            }
            return entries.isEmpty ? nil : Group(title: group.title, entries: entries)
        }
    }

    /// The plugin a setting belongs to, from its key (`plugin.<id>.<field>`).
    public static func pluginID(of key: String) -> String? {
        let parts = key.split(separator: ".", omittingEmptySubsequences: false)
        return parts.count == 3 && parts[0] == "plugin" ? String(parts[1]) : nil
    }

    /// Whether a setting is one of the two on the "Recording privacy" page.
    public static func isRecordingPrivacy(_ key: String) -> Bool { RecordingPrivacy.keys.contains(key) }

    /// Whether a setting is one of the "Live voice" page's.
    public static func isLiveVoice(_ key: String) -> Bool { key.hasPrefix("liveVoice.") }

    /// Whether a setting is changed on its page alone, never in a sheet of its own.
    public static func isInPlace(_ key: String) -> Bool {
        RecordingPrivacy.keys.contains(key) || isLiveVoice(key) || key == interruptionLevel
            || key == messageNotifications
            || key == groupNotifications || key == notificationSounds || key == heyLifeCheck
            || privacyInPlace[key] != nil
    }

    /// Where a link or a search result opens: the pages under the first screen, and the setting to open over them.
    public struct Place: Equatable, Sendable {
        public let path: [SettingsPath]
        public var setting: String?
    }

    /// What a link does with what is known of the settings now.
    public enum LinkEnd: Equatable, Sendable {
        case opens(Place)
        /// No read since he followed it: a failed one proves nothing.
        case waits
        /// Life answered since, and has nothing of that name.
        case isNowhere
    }

    /// - Parameter isFresh: Life answered a read of the settings since he followed the link.
    public static func linkEnd(of raw: String, in view: SettingsView?, isFresh: Bool) -> LinkEnd {
        if let place = place(of: raw, in: view) { return .opens(place) }
        return isFresh && view != nil ? .isNowhere : .waits
    }

    /// `raw` is a page's name (`SettingsLinks`), a setting's key or a section; nil when Life has none of that name. A
    /// page needs no read of the settings.
    public static func place(of raw: String, in view: SettingsView?) -> Place? {
        if let path = SettingsLinks.path(of: raw) { return Place(path: path) }
        guard let view else { return nil }
        if let setting = view.setting(raw) {
            switch home(of: raw, in: setting.section) {
            case .page where RecordingPrivacy.keys.contains(raw):
                return Place(path: [.area(.pendant), .recordingPrivacy])
            case .page where raw == messageNotifications || raw == groupNotifications:
                return Place(path: [.area(.interruptions), .messageNotifications])
            case .page where raw == notificationSounds:
                return Place(path: [.area(.interruptions), .notificationSounds])
            case .page where isLiveVoice(raw): return Place(path: [.area(.pendant), .liveVoice])
            case .page where raw == light: return Place(path: [.area(.pendant), .pendantLight])
            case .page where raw == transcriber: return Place(path: [.area(.pendant), .speechToText])
            case .page where speechToText.contains(raw):
                return Place(path: [.area(.pendant), .speechToText], setting: raw)
            case .page(.computer):
                // One that opens as a sheet over its area is opened there; the others are drawn on their page.
                let path = computerPages[raw] ?? [.area(.computer)]
                return Place(path: path, setting: path.count == 1 && !isInPlace(raw) ? raw : nil)
            case .page(.aiUsage):
                let page = aiPage(of: raw)
                // Opened over its page when the page only leads to it.
                let isOver = page == .limits || raw == memoryEffort || raw == agentAccess
                return Place(
                    path: [.area(.aiUsage)] + (page == .limits ? [.more(.aiUsage)] : [])
                        + (page.map { [.ai($0)] } ?? []),
                    setting: isOver ? raw : nil)
            case .page(let area): return Place(path: [.area(area)])
            case .more(.computer) where raw == unlockFromPhone:
                return Place(path: [.area(.computer)], setting: raw)
            case .more(.computer): return Place(path: [.area(.computer), .connectionAndSetup], setting: raw)
            case .more(let area): return Place(path: [.area(area), .more(area)], setting: raw)
            case .privacy(let part):
                return Place(path: [.area(.privacy), .privacy(part)], setting: isInPlace(raw) ? nil : raw)
            // Off is a level of the light: changed where the light is.
            case .developer where raw == lightOff: return Place(path: [.area(.pendant), .pendantLight])
            case .developer: return Place(path: [.developer], setting: raw)
            case .section(let id):
                // A plugin's setting opens over that plugin's page.
                if let plugin = pluginID(of: raw) { return Place(path: [.plugins, .plugin(plugin)], setting: raw) }
                return Place(path: [.section(id)])
            }
        }
        guard view.sections.contains(where: { $0.id == raw }) else { return nil }
        switch home(ofSection: raw) {
        case .page(let area): return Place(path: [.area(area)])
        case .more(.privacy):
            return Place(path: [.area(.privacy), .privacy(raw == "profile" ? .aboutYou : .sources)])
        case .more(.computer): return Place(path: computerPages[raw == "host" ? "backup" : "connector"] ?? [])
        case .more(let area) where [.interruptions, .pendant, .phone, .aiUsage].contains(area):
            return Place(path: raw == "messaging" ? [.area(area), .more(area), .messagingNetworks] : [.area(area)])
        case .more(let area): return Place(path: [.area(area), .more(area)])
        case .privacy(let part): return Place(path: [.area(.privacy), .privacy(part)])
        case .developer: return Place(path: [.developer])
        case .section(let id): return Place(path: [.section(id)])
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
    public var openness: Int? { ["asked": 0, "high": 1, "medium": 2][value] }

    /// What it leaves out, said once under his exceptions.
    public var rest: String {
        let only = "This is only about Life’s notifications. Other apps keep their own."
        // Nothing is promised for a choice this app doesn't know.
        guard openness != nil else { return only }
        return value == "asked"
            ? "Everything else waits quietly in Life, even urgent things and deadlines. \(only)"
            : "Deadlines still reach you unless an exception says otherwise. \(only)"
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
