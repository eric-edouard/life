import Wire

/// Whether Life reaches where it puts his to-dos or appointments, as the computer just checked it: on a read of that one
/// setting alone.
public struct DestinationAccess: Decodable, Hashable, Sendable {
    public enum State: String, UnknownTolerant, Sendable {
        case off, unsupported, unknown, readable
        case noList = "no_list"
        case googleSignIn = "google_sign_in"
        case googleScope = "google_scope"
        case fullDiskAccess = "full_disk_access"
        case remindersMissing = "reminders_missing"
        case remindersDenied = "reminders_denied"
        case remindersRestricted = "reminders_restricted"
        case calendarReadOnly = "calendar_read_only"
        case calendarEditor = "calendar_editor"
    }

    public let state: State
    /// The computer's step that repairs it (`MacStep.id`).
    public let openStep: String?

    public init(_ state: State, openStep: String? = nil) { (self.state, self.openStep) = (state, openStep) }
}
