/// Where System Settings keeps what the Mac app may do. On Catalyst, iOS's settings links open the app's own
/// preferences instead. Apple documents none of these addresses, so the words beside each button name the place too.
public enum MacSettingsPane: Sendable {
    case privacy, microphone, photos, notifications

    public init(_ permission: PhonePermission) {
        switch permission {
        case .notifications: self = .notifications
        case .microphone: self = .microphone
        case .location, .bluetooth, .camera, .health, .focus, .alarms, .liveActivities: self = .privacy
        }
    }

    /// `app`: the bundle id whose notifications page opens, the whole list without one.
    public func url(app: String?) -> String {
        let privacy = "x-apple.systempreferences:com.apple.preference.security?Privacy"
        let notifications = "x-apple.systempreferences:com.apple.Notifications-Settings.extension"
        return switch self {
        case .privacy: privacy
        case .microphone: "\(privacy)_Microphone"
        case .photos: "\(privacy)_Photos"
        case .notifications: app.map { "\(notifications)?id=\($0)" } ?? notifications
        }
    }
}
