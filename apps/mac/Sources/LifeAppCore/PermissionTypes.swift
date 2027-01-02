import Foundation
import LifeAppWire

/// Every macOS permission row on the unified Permissions page ("Let's make you a power user", Variant C).
public enum PermissionID: String, CaseIterable, Identifiable, Sendable {
    case fullDiskAccess = "full_disk_access"
    case screenRecording = "screen_recording"
    case accessibility = "accessibility"
    case loginItems = "login_items"
    case contacts = "contacts"
    case calendars = "calendars"
    case reminders = "reminders"
    case photos = "photos"
    case messages = "automation"

    public var id: String { rawValue }

    /// The four System Settings tiles shown at the top level.
    public static let systemSettings: [PermissionID] = [
        .fullDiskAccess, .screenRecording, .accessibility, .loginItems,
    ]

    /// The five one-press Allow dialogs grouped under the expandable Quick permissions row.
    public static let quick: [PermissionID] = [
        .contacts, .calendars, .reminders, .photos, .messages,
    ]

    public var isQuick: Bool { Self.quick.contains(self) }

    /// Permissions that macOS activates only after Life quits and reopens.
    public var needsReopen: Bool {
        self == .fullDiskAccess || self == .screenRecording
    }

    /// The macOS service whose entry for Life can be cleared, so macOS asks again (`Setup.repairPermission`). Only those
    /// shown to come back afterwards: Full Disk Access has no question of its own to ask again with.
    public var clearableService: String? {
        switch self {
        case .screenRecording: "ScreenCapture"
        case .accessibility: "Accessibility"
        case .calendars: "Calendar"
        default: nil
        }
    }

    /// `tccutil`'s arguments to clear one app's entry for this permission alone; nil when it can't be cleared, or without
    /// the app's id: `tccutil` would then clear every app's.
    public func clearArguments(bundleID: String?) -> [String]? {
        guard let clearableService, let bundleID, !bundleID.isEmpty else { return nil }
        return ["reset", clearableService, bundleID]
    }

    /// macOS 27 renamed Accessibility to "Device Control and Data Access".
    public static func accessibilityTitle(macOSMajor: Int = ProcessInfo.processInfo.operatingSystemVersion.majorVersion)
        -> String
    {
        macOSMajor >= 27 ? "Device Control and Data Access" : "Accessibility"
    }

    public func title(macOSMajor: Int = ProcessInfo.processInfo.operatingSystemVersion.majorVersion) -> String {
        switch self {
        case .fullDiskAccess: "Full Disk Access"
        case .screenRecording: "Screen Recording"
        case .accessibility: Self.accessibilityTitle(macOSMajor: macOSMajor)
        case .loginItems: "Login Items"
        case .contacts: "Contacts"
        case .calendars: "Calendars"
        case .reminders: "Reminders"
        case .photos: "Photos"
        case .messages: "Messages"
        }
    }

    public var subtitle: String {
        switch self {
        case .fullDiskAccess: "App and website activity, calls and older WhatsApp chats"
        case .screenRecording: "See this Mac"
        case .accessibility: "Agents and your phone can click here"
        case .loginItems: "Life starts when your Mac does"
        case .contacts: "Names instead of numbers"
        case .calendars: "Your schedule, and events you approve"
        case .reminders: "The to-dos you already keep"
        case .photos: "Find a photo or a receipt by asking"
        case .messages: "React, reply, edit and unsend"
        }
    }

    public var deniedLine: String {
        switch self {
        case .fullDiskAccess: "Life can’t read protected Mac data yet"
        case .screenRecording: "Life can’t see this Mac yet"
        case .accessibility: "Agents and your phone can’t click yet"
        case .loginItems: "Switched off in System Settings"
        default: "You said no when your Mac asked"
        }
    }

    public var why: String {
        switch self {
        case .fullDiskAccess:
            "Turn on Life in Full Disk Access. Approve the change if asked, then choose Quit & Reopen. Life will check again when it opens."
        case .screenRecording: "Lets Life see this screen. It can’t click or type."
        case .accessibility: "Lets Life’s agents click and type on this Mac, and lets your phone control it."
        case .loginItems: "After a restart, Life is back before you are."
        case .contacts: "Matches names, numbers and emails, so Life knows who you’re talking to."
        case .calendars: "Reads your schedule, and adds the events you approve."
        case .reminders: "Reads your Apple Reminders, and adds or ticks off the ones you ask for."
        case .photos: "Finds photos, receipts and screenshots when you ask."
        case .messages: "Lets Life react, reply, edit and unsend in Messages, when you tap."
        }
    }

    public var benefits: [String] {
        switch self {
        case .fullDiskAccess:
            [
                "Find anything in Messages, Apple Notes and Apple Mail",
                "Remember app and website activity, calls and older WhatsApp chats",
                "Find a Life backup in your cloud folders",
            ]
        case .screenRecording:
            [
                "Remember the words on your screen",
                "See this Mac from your phone",
            ]
        case .accessibility:
            [
                "Agents use your apps for you",
                "Your phone clicks and types here",
                "Your password is typed at the lock screen when you unlock from your phone",
                "React and reply in Messages",
            ]
        case .loginItems:
            ["Opens Life when you log in"]
        default: []
        }
    }

    public var privacyNote: String? {
        switch self {
        case .fullDiskAccess: "Life reads only the sources you choose."
        case .screenRecording: "Nothing starts yet. You choose each one next."
        case .accessibility:
            "Your Mac’s own warning lists all this switch could allow. Life uses it for these. It covers Life and its own tools, never your other apps."
        case .loginItems: "Only this. Unlocking from your phone asks on its own page."
        default: nil
        }
    }

    public var settingsPaneURL: URL? {
        let raw: String? =
            switch self {
            case .fullDiskAccess: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"
            case .screenRecording: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
            case .accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
            case .loginItems: nil
            case .contacts: "x-apple.systempreferences:com.apple.preference.security?Privacy_Contacts"
            case .calendars: "x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars"
            case .reminders: "x-apple.systempreferences:com.apple.preference.security?Privacy_Reminders"
            case .photos: "x-apple.systempreferences:com.apple.preference.security?Privacy_Photos"
            case .messages: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation"
            }
        return raw.flatMap(URL.init(string:))
    }

    /// Maps `life-eventkit access status` JSON keys or URL `?row=` parameters to a permission row.
    public init?(wireName: String) {
        if let direct = PermissionID(rawValue: wireName) {
            self = direct
        } else if wireName == "messages" {
            self = .messages
        } else {
            return nil
        }
    }
}

/// Every state a permission row can hold in the unified Permissions page state machine.
public enum PermissionState: String, Equatable, Sendable {
    case checking
    case off
    case opening
    case waiting
    case restart
    /// Still refused after he saw to it: macOS may hold an old yes that no longer fits this Life, so it offers Fix it.
    case refused
    case reverified
    case on
    case denied
    case restricted
    case locked
    case optedOut = "opted_out"
    case fail

    public var isOn: Bool { self == .on || self == .reverified }

    /// Only `on`, `reverified`, and explicit `optedOut` allow the "You're a power user" all-clear.
    public var countsAsPowerUser: Bool { isOn || self == .optedOut }

    /// Polling runs ONLY while at least one row is `opening` or `waiting`.
    public var needsPolling: Bool { self == .opening || self == .waiting }

    /// Maps `life-eventkit access status` string values to row state.
    public static func fromEventKit(_ raw: String?) -> PermissionState {
        switch raw {
        case "done": .on
        case "missing": .off
        case "refused": .denied
        case "restricted": .restricted
        default: .fail
        }
    }
}

extension ComputerHandoff {
    /// The permission steps this handoff still asks for, in order: its list, else its one action.
    public var accessSteps: [Step] {
        guard case .access(let check, let status) = action else { return [] }
        if let steps, !steps.isEmpty { return steps }
        return [Step(check: check, status: status, text: detail ?? title)]
    }

    /// The first step not done by what this Mac says now: the list is up to a minute old. A permission that couldn't be
    /// read, and free space, keep the list's word. Nil when every step is done.
    public func nextAccessCheck(_ now: PermissionsSnapshot) -> String? {
        var live = now.states
        live[.screenRecording] = now.freshScreenRecording
        return accessSteps.first { step in
            guard let state = PermissionID(wireName: step.check).flatMap({ live[$0] }), state != .fail else {
                return step.status != "done"
            }
            return !state.isOn
        }?.check
    }
}

/// What the second Mac's Allow does for its screen. System Settings can show Life on while macOS refuses it: a yes given to
/// a Life signed otherwise. Only clearing that entry makes macOS ask again, once per launch; System Settings is the rest.
public enum ScreenAllowStep: Equatable, Sendable {
    case clearThenAsk
    case openSettings
    /// It works by now.
    case nothing

    /// `missing`: the permissions a new process just found missing, nil when unread, which never clears one.
    public init(missing: [String]?, hasAsked: Bool) {
        guard let missing else {
            self = .openSettings
            return
        }
        guard missing.contains(PermissionID.screenRecording.rawValue) else {
            self = .nothing
            return
        }
        self = hasAsked ? .openSettings : .clearThenAsk
    }
}

/// How the Permissions page was opened.
public enum PermissionsMode: Equatable, Sendable {
    case first
    case move
    case settings
}

/// Origin stored separately from `keptStep` while `returningFromSettings` is active across Quit & Reopen.
public enum PermissionReturnOrigin: String, Sendable {
    case firstRun
    case firstRunSources
    case explicitSourceFlow
    case explicit
    case move
    case settings
}

/// Live snapshot read from Life's own runtime (never SSH).
public struct PermissionsSnapshot: Equatable, Sendable {
    public var states: [PermissionID: PermissionState]
    public var isMacLocked: Bool
    public var mailNeverOpened: Bool
    /// Screen Recording as a new process reads it, `fail` when unread: the one in `states` is macOS's first answer to this
    /// process, kept until it quits.
    public var freshScreenRecording: PermissionState

    public init(
        states: [PermissionID: PermissionState] = [:],
        isMacLocked: Bool = false,
        mailNeverOpened: Bool = false,
        freshScreenRecording: PermissionState = .fail
    ) {
        self.freshScreenRecording = freshScreenRecording
        self.states = states
        self.isMacLocked = isMacLocked
        self.mailNeverOpened = mailNeverOpened
    }
}
