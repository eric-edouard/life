import LifeWire

/// What a `DestinationAccess` says on its setting's page, and the one thing that repairs it. Each detail is short enough
/// for one line, so an answer landing moves nothing under it.
public struct DestinationAccessLine: Hashable, Sendable {
    public enum Fix: Hashable, Sendable {
        /// Google's sign-in, for this address alone.
        case signIn(String)
        /// A step at the computer, by `MacStep.id`.
        case atComputer(String)
    }

    public static let appointments = "appointmentsCalendar"

    /// What stands above the control. Life's caption for a chosen destination also carries the access of the read of every
    /// setting, which checks none: the access row answers that, and the setting's "i" says what the choice does.
    public static func lead(_ setting: Setting) -> String? {
        if [TodoApp.key, appointments].contains(setting.key), case .record = setting.value { return nil }
        return setting.caption
    }

    public let title: String
    public let detail: String
    public private(set) var isFlagged = false
    /// The computer saw that Life may add there; reading it never proves that.
    public private(set) var isWritable = false
    public private(set) var fix: Fix?

    /// Nil when nothing is chosen. `access` is nil while the computer is still asked.
    public init?(key: String, value: SettingValue, access: DestinationAccess?) {
        guard case .record(let parts) = value else { return nil }
        let isCalendar = key == Self.appointments
        guard let access else {
            (title, detail) = ("Access", "Checking")
            return
        }
        switch access.state {
        case .off: return nil
        case .unknown: (title, detail) = ("Access unknown", "Life couldn’t check it")
        case .readable: (title, detail) = ("Life can read it", "Adding isn’t checked")
        case .calendarEditor: (title, detail, isWritable) = ("Life can add to it", "Your calendar allows it", true)
        case .unsupported:
            (title, detail, isFlagged) = ("Not available", "This computer can’t use it", true)
        case .noList:
            (title, detail, isFlagged) =
                isCalendar
                ? ("Calendar not found", "Life can’t see it there", true)
                : ("No list found", "Life has nowhere to add", true)
        case .calendarReadOnly:
            (title, detail, isFlagged) = ("Life can’t add to it", "It can only read it", true)
        case .googleSignIn, .googleScope:
            let account = parts["account"]?.text ?? ""
            fix = account.isEmpty ? nil : .signIn(account)
            title =
                access.state == .googleSignIn
                ? "Signed out of Google" : isCalendar ? "Calendar isn’t allowed" : "Google Tasks isn’t allowed"
            (detail, isFlagged) = (fix == nil ? "Life can’t use this account" : "Sign in to allow it", true)
        case .fullDiskAccess, .remindersMissing, .remindersDenied:
            fix = access.openStep.map(Fix.atComputer)
            title = access.state == .fullDiskAccess ? "Full Disk Access is off" : "Reminders isn’t allowed"
            (detail, isFlagged) = (fix == nil ? "Life can’t use it yet" : "Allow it on your computer", true)
        case .remindersRestricted:
            (title, detail, isFlagged) = ("Reminders is restricted", "Your computer blocks it", true)
        }
    }
}
