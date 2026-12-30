import LifeTransport

extension AppGroup {
    /// The one set of notification sounds the app and its push extension share.
    nonisolated static let notificationSounds = NotificationSounds(directory: sounds, defaults: defaults)
}
