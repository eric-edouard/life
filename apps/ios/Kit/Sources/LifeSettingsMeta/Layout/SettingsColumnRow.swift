import Foundation
import LifeNavigation

/// One top-level row in the Mac Settings column, plus the single exhaustive mapping from any `SettingsPath`
/// to the column row that owns it.
public enum SettingsColumnRow: String, CaseIterable, Hashable, Sendable, Identifiable {
    case overview
    case pendant
    case phone
    case computer
    case interruptions
    case automation
    case aiUsage
    case preferences
    case plugins
    case privacy
    case security
    case vault
    case allSettings
    case changedByYou
    case developer

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .overview: "Overview"
        case .pendant: "Pendant"
        case .phone: "Phone"
        case .computer: "Computer"
        case .interruptions: "Interruptions"
        case .automation: "Automation"
        case .aiUsage: "AI usage"
        case .preferences: "Preferences"
        case .plugins: "Plugins"
        case .privacy: "Privacy"
        case .security: "Security"
        case .vault: "Your Vault"
        case .allSettings: "All settings"
        case .changedByYou: "Changed by you"
        case .developer: "Developer"
        }
    }

    public var area: SettingsArea? {
        switch self {
        case .pendant: .pendant
        case .phone: .phone
        case .computer: .computer
        case .interruptions: .interruptions
        case .automation: .automation
        case .aiUsage: .aiUsage
        case .privacy: .privacy
        case .security: .security
        case .overview, .preferences, .plugins, .vault, .allSettings, .changedByYou, .developer: nil
        }
    }

    /// The `SettingsPath` opened when clicking this row (`nil` for Overview).
    public var path: SettingsPath? {
        switch self {
        case .overview: nil
        case .pendant: .area(.pendant)
        case .phone: .area(.phone)
        case .computer: .area(.computer)
        case .interruptions: .area(.interruptions)
        case .automation: .area(.automation)
        case .aiUsage: .area(.aiUsage)
        case .preferences: .preferences
        case .plugins: .plugins
        case .privacy: .area(.privacy)
        case .security: .area(.security)
        case .vault: .vault
        case .allSettings: .all
        case .changedByYou: .defaults(nil)
        case .developer: .developer
        }
    }

    /// Rows shown in the Mac Settings column, grouped into visual sections.
    public static func macSections(
        showsDeveloper: Bool, showsPlugins: Bool = false, showsChangedByYou: Bool = false
    ) -> [[SettingsColumnRow]] {
        var mainAreas: [SettingsColumnRow] = [.interruptions, .automation, .aiUsage, .preferences]
        if showsPlugins { mainAreas.append(.plugins) }
        mainAreas.append(contentsOf: [.privacy, .security, .vault])
        var last: [SettingsColumnRow] = [.allSettings]
        if showsChangedByYou { last.append(.changedByYou) }
        if showsDeveloper { last.append(.developer) }
        return [
            [.overview],
            [.pendant, .phone, .computer],
            mainAreas,
            last,
        ]
    }

    public static func from(_ area: SettingsArea) -> SettingsColumnRow {
        switch area {
        case .pendant: .pendant
        case .phone: .phone
        case .computer: .computer
        case .interruptions: .interruptions
        case .automation: .automation
        case .aiUsage: .aiUsage
        case .privacy: .privacy
        case .security: .security
        }
    }

    /// Exhaustive mapping from any pushed `SettingsPath` to its owning column row (no `default`).
    public static func row(for path: SettingsPath) -> SettingsColumnRow {
        switch path {
        case .area(let area), .more(let area):
            from(area)
        case .defaults:
            .changedByYou
        case .ai:
            .aiUsage
        case .all:
            .allSettings
        case .developer:
            .developer
        case .section:
            .computer
        case .value(let key):
            if key == SettingsMap.notificationWording || key == SettingsMap.nightlyReport {
                .interruptions
            } else {
                .allSettings
            }
        case .phone(let page):
            switch page {
            case .connection, .pair, .phoneBackup: .computer
            case .permissions, .diagnostics: .phone
            }
        case .history:
            .automation
        case .preferences, .preference, .learnedSkill:
            .preferences
        case .plugins, .plugin:
            .plugins
        case .vault, .vaultPart:
            .vault
        case .codes:
            .security
        case .updates, .computerSleep, .rememberedScreen, .connectionAndSetup, .computerSetup, .connectionDetails:
            .computer
        case .ownerVoice, .ownerVoiceRecording, .ownerVoicePractice, .voiceRecognition, .lightGuide, .pendantLight,
            .pendantChange, .liveVoice, .liveVoiceVoices, .speechToText, .recordingPrivacy, .newVoices:
            .pendant
        case .textAndSpacing, .messagingNetworks, .messagingNetwork, .chatFilters, .chatFilter, .reconnectNetwork:
            .phone
        case .messageNotifications, .notificationSounds, .notificationSound:
            .interruptions
        case .profile, .privacy, .goalEdit, .addLanguage:
            .privacy
        case .agents, .agent:
            .automation
        #if DEBUG
            case .captureDump:
                .developer
        #endif
        }
    }

    /// Where a route lands on the Mac, whose area pages hold their named place and whose column holds the one
    /// "Changed by you".
    public static func macPath(_ path: SettingsPath) -> SettingsPath {
        switch path {
        case .more(let area): .area(area)
        case .connectionAndSetup: .area(.computer)
        case .defaults: .defaults(nil)
        default: path
        }
    }

    /// The Mac's Settings pages after `step` opens over `pages`. An area that now holds what `step` named is returned
    /// to when it is already there; "Changed by you" is a column row, so it stands alone.
    public static func macPages(_ pages: [SettingsPath], adding step: SettingsPath) -> [SettingsPath] {
        let target = macPath(step)
        if case .defaults = target { return [target] }
        if target != step, let index = pages.lastIndex(of: target) { return Array(pages[...index]) }
        return pages + [target]
    }

    /// Selected column row for the Settings pane's suffix of the tab stack (empty suffix = `.overview`).
    public static func selectedRow(for suffix: [SettingsPath]) -> SettingsColumnRow {
        guard let first = suffix.first else { return .overview }
        if suffix.last == .codes { return .security }
        if suffix.contains(where: {
            if case .vault = $0 { return true }
            if case .vaultPart = $0 { return true }
            return false
        }) {
            return .vault
        }
        return row(for: first)
    }

    /// Below 1100, the floating column button shows on Overview (0 pushed) and on an area page (1 pushed).
    /// Deeper pages (2+) swap that spot for Back.
    public static func showsFloatingColumnButton(isColumnFloating: Bool, pushedCount: Int) -> Bool {
        isColumnFloating && pushedCount <= 1
    }
}

/// Routes and setting keys that are phone-only on Mac (single source of truth for Mac search filtering and
/// `PhoneOnlyPage`).
public enum MacSettingsAvailability {
    public static let phoneOnlyPaths: Set<SettingsPath> = [
        .more(.pendant), .phone(.phoneBackup),
        .ownerVoice, .ownerVoiceRecording, .ownerVoicePractice, .recordingPrivacy, .newVoices, .pendantChange,
        .vaultPart(.cards), .vaultPart(.computerPassword),
    ]

    public static let phoneOnlySettingKeys: Set<String> = [
        SettingsMap.unlockFromPhone
    ]

    public static func isPathAvailable(_ path: SettingsPath) -> Bool {
        !phoneOnlyPaths.contains(path)
    }

    public static func isSettingAvailable(_ key: String) -> Bool {
        !phoneOnlySettingKeys.contains(key)
    }
}

/// Prevents one Escape keypress inside `WKWebView` or the search `TextField` from acting twice if both its handler
/// and SwiftUI's `.cancelAction` shortcut deliver it in the same keystroke window.
public struct SettingsEscapeDeduplicator: Sendable, Equatable {
    public enum Source: Sendable, Equatable { case webView, searchField, shortcut }

    /// Same-keypress dual delivery arrives within a single event dispatch (< 30 ms), whereas a fast real double Escape
    /// (where press 1 drops field focus and press 2 arrives as `.shortcut`) is ~80-150 ms apart.
    public static let dualDeliveryWindow: TimeInterval = 0.03
    private var lastSource: Source?
    private var lastTime: TimeInterval?

    public init() {}

    /// Returns `true` if this Escape event should run; `false` if it is a duplicate from the other source
    /// within `dualDeliveryWindow`.
    public mutating func shouldHandle(source: Source, at now: TimeInterval) -> Bool {
        if let prevSource = lastSource, let prevTime = lastTime,
            prevSource != source, now - prevTime < Self.dualDeliveryWindow
        {
            return false
        }
        lastSource = source
        lastTime = now
        return true
    }
}
