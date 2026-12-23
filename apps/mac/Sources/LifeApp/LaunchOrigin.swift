import AppKit
import Foundation
import MacRecovery

/// Who opened Life. A person's launch opens its window; a machine's never does: his Mac updates several times a day.
enum LaunchOrigin: Equatable {
    /// Finder, the Dock, Spotlight, macOS's "Quit & Reopen", or a move to Applications he agreed to.
    case person
    /// Login, a release swapped in, Sparkle's relaunch or a recovery.
    case machine
    /// A `life-setup://` link, which opens its own page.
    case link

    private static let relaunchAfterUpdate = "relaunchAfterUpdateAt"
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
    static func markUpdate(in defaults: UserDefaults = .standard, now: Date = Date()) {
        defaults.set(now, forKey: relaunchAfterUpdate)
        // Life may end within the second.
        defaults.synchronize()
    }

    static func forgetUpdate(in defaults: UserDefaults = .standard) {
        defaults.removeObject(forKey: relaunchAfterUpdate)
    }

    /// The mark, read once.
    static func takeUpdate(in defaults: UserDefaults = .standard) -> Date? {
        defer { forgetUpdate(in: defaults) }
        return defaults.object(forKey: relaunchAfterUpdate) as? Date
    }
}
