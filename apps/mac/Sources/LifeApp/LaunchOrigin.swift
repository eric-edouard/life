import AppKit
import Foundation
import MacRecovery

/// Who opened Life. A person's launch opens its window; a machine's never does: his Mac updates several times a day.
enum LaunchOrigin: Equatable {
    /// Finder, the Dock, Spotlight, macOS's "Quit & Reopen", or a move to Applications he agreed to.
    case person
    /// Login, a release swapped in, Sparkle's relaunch, a move to encrypted storage or a recovery.
    case machine
    /// A `life-setup://` link, which opens its own page.
    case link

    /// An update's mark: when it was left, and whether the app window was open.
    struct Update: Equatable {
        let at: Date
        let hadWindow: Bool
    }

    private static let relaunchAfterUpdate = "relaunchAfterUpdateAt"
    private static let reopenWindowAfterUpdate = "reopenWindowAfterUpdate"
    /// How long a marked update may take to come back; later, that install never happened.
    private static let updateLasts: TimeInterval = 600

    static func of(
        _ event: NSAppleEventDescriptor?, arguments: [String], updated: Date?, now: Date = Date()
    ) -> Self {
        if arguments.contains(LaunchArgument.byMachine) { return .machine }
        if let updated, now.timeIntervalSince(updated) < updateLasts { return .machine }
        guard let event, event.eventClass == kCoreEventClass, event.eventID == kAEOpenApplication else { return .link }
        let isLogin = event.paramDescriptor(forKeyword: keyAEPropData)?.enumCodeValue == keyAELaunchedAsLogInItem
        return isLogin ? .machine : .person
    }

    /// Sparkle installs and opens Life again: the next launch is the machine's.
    static func markUpdate(
        in defaults: UserDefaults = .standard, now: Date = Date(), hadWindow: Bool = false
    ) {
        defaults.set(now, forKey: relaunchAfterUpdate)
        defaults.set(hadWindow, forKey: reopenWindowAfterUpdate)
        // Life may end within the second.
        defaults.synchronize()
    }

    static func forgetUpdate(in defaults: UserDefaults = .standard) {
        defaults.removeObject(forKey: relaunchAfterUpdate)
        defaults.removeObject(forKey: reopenWindowAfterUpdate)
    }

    /// The mark, read once.
    static func takeUpdate(in defaults: UserDefaults = .standard, now: Date = Date()) -> Update? {
        defer { forgetUpdate(in: defaults) }
        guard let at = defaults.object(forKey: relaunchAfterUpdate) as? Date, now.timeIntervalSince(at) < updateLasts
        else { return nil }
        return Update(at: at, hadWindow: defaults.bool(forKey: reopenWindowAfterUpdate))
    }
}
